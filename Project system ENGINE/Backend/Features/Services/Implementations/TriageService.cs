// [Layer: Backend/Services/Implementations]
// Responsibility: Implements incident triage, verification, multi-unit allocation, deploy modification, and severity escalation using Universal Lambdas (=>).
// Zero emojis.

using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.DBInfrastructure;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.IncidentVision;
using Backend.Features.Services.Interfaces;
using ResQTrack.Backend.Features.Services.Standby;

namespace Backend.Features.Services.Implementations;

public class TriageService(
    IReportRepository reportRepo,
    IDutyUnitRepository unitRepo,
    IIncidentFixtureRepository fixtureRepo,
    IAuditLogRepository auditRepo,
    IUserRepository userRepo,
    IAlertRepository? alertRepo = null,
    IStandbyResponderAutoDispatchStrategy? standbyDispatchStrategy = null,
    ISettingsRepository? settingsRepo = null,
    AppDbContext? db = null,
    ITacticalRealtimePublisher? realtimePublisher = null) : ITriageService
{
    private const string LdrrmoNotDeployableError =
        "LDRRMO is a command authority and cannot be dispatched as a field responder. Allowed agencies: RHU (Medic), FIRE (BFP), PNP.";

    public async Task<List<IncidentFixtureResponse>> GetActiveFixturesAsync(CancellationToken ct = default) =>
        (await fixtureRepo.GetAllActiveAsync(ct)).Select(f => new IncidentFixtureResponse(
            f.Id, f.FixtureCode, f.Title, f.Category, f.Severity, f.Latitude, f.Longitude, f.AssignedUnitType, f.IsActive, f.Description
        )).ToList();

    public async Task<(bool Success, string? Error)> VerifyReportAsync(Guid reportId, Guid adminId, VerifyReportRequest request, CancellationToken ct = default)
    {
        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report == null) return (false, "Report not found.");

        if (ReportRepository.IsWarningRecord(report.ReferenceCode) ||
            (string.Equals(report.PointerIconType?.Trim(), "non-incident", StringComparison.OrdinalIgnoreCase) &&
             report.Status == ReportStatus.Rejected))
        {
            return (false, "Non-incident warning reports cannot be verified or reopened.");
        }

        ReportStatus previousStatus = report.Status;
        DateTime utcNow = DateTime.UtcNow;
        report.Status = request.Status;
        if (request.Status == ReportStatus.Verified)
        {
            report.VerifiedAt ??= utcNow;
            report.RequiresManualVerification = false;
        }
        if (adminId != Guid.Empty)
            report.VerifiedByAdminId = adminId;

        if (request.Severity.HasValue)
            report.Severity = request.Severity.Value;

        if (!string.IsNullOrWhiteSpace(request.AdminNote))
            report.Note = string.IsNullOrWhiteSpace(report.Note)
                ? request.AdminNote.Trim()
                : $"{report.Note} | Note: {request.AdminNote.Trim()}";

        if (previousStatus is ReportStatus.Closed or ReportStatus.Resolved &&
            request.Status is not (ReportStatus.Closed or ReportStatus.Resolved or ReportStatus.Rejected))
        {
            report.ClosedAt = null;
            report.ResolvedAt = null;
        }

        var unitsToRelease = new HashSet<Guid>();
        var updatedDispatches = new List<DispatchRequestRecord>();
        if (request.Status is ReportStatus.Responded or ReportStatus.Resolved or ReportStatus.Closed or ReportStatus.Rejected)
        {
            if (request.Status != ReportStatus.Rejected)
                report.ResolvedAt ??= utcNow;
            if (report.AllocatedUnitId.HasValue && report.AllocatedUnitId.Value != Guid.Empty)
                unitsToRelease.Add(report.AllocatedUnitId.Value);

            if (request.Status is ReportStatus.Resolved or ReportStatus.Closed or ReportStatus.Rejected)
            {
                report.ClosedAt ??= utcNow;
                report.ClosureApprovalMode ??= "ADMIN_TRIAGE";

                if (db is not null)
                {
                    List<DispatchRequestRecord> reportDispatches = await db.DispatchRequests
                        .Where(d => d.IncidentId == report.Id)
                        .ToListAsync(ct);

                    bool anyDispatchUpdated = false;
                    foreach (DispatchRequestRecord dispatch in reportDispatches)
                    {
                        if (!DispatchAllocationHelper.IsTerminalDispatchStatus(dispatch.Status))
                        {
                            dispatch.Status = request.Status == ReportStatus.Rejected ? "CANCELLED" : "CLOSED";
                            dispatch.UpdatedAtUtc = utcNow;
                            anyDispatchUpdated = true;
                            updatedDispatches.Add(dispatch);
                        }

                        if (dispatch.AllocatedUnitId.HasValue && dispatch.AllocatedUnitId.Value != Guid.Empty)
                            unitsToRelease.Add(dispatch.AllocatedUnitId.Value);
                    }

                    if (anyDispatchUpdated)
                        await db.SaveChangesAsync(ct);
                }
            }
        }

        await reportRepo.UpdateAsync(report, ct);

        var releasedUnits = new List<DutyUnit>();
        foreach (Guid unitId in unitsToRelease)
        {
            bool activeElsewhere = db is not null &&
                await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, unitId, report.Id, ct);
            if (!activeElsewhere)
            {
                DutyUnit? released = await ReleaseDutyUnitIfDispatchedAsync(unitId, ct);
                if (released is not null)
                    releasedUnits.Add(released);
            }
        }

        await ResetAlertReadStatesAsync(reportId, ct);

        await AppendAuditLogAsync(
            adminId,
            "REPORT_VERIFIED",
            $"ReportId: {reportId}, Status: {request.Status}, Severity: {report.Severity}, VerifierId: {adminId}, Note: {request.AdminNote}",
            ct);

        if (request.Status == ReportStatus.Verified && report.AllocatedUnitId == null)
        {
            await TryAutoDispatchVerifiedReportAsync(report, ct);
            report = await reportRepo.GetByIdAsync(reportId, ct) ?? report;
        }

        await PublishReportUpdatedAsync(report, ct: ct);
        await PublishTacticalChangesAsync(releasedUnits, updatedDispatches, ct);
        return (true, null);
    }

    private async Task TryAutoDispatchVerifiedReportAsync(Report report, CancellationToken ct)
    {
        if (standbyDispatchStrategy is null || settingsRepo is null)
            return;

        try
        {
            Settings? autoDispatchSetting = await settingsRepo.GetByKeyAsync("autoDispatchMode", ct);
            string modeValue = autoDispatchSetting?.Value?.Trim() ?? string.Empty;
            bool autoDispatchEnabled =
                string.Equals(modeValue, "true", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(modeValue, "automatic", StringComparison.OrdinalIgnoreCase);

            if (!autoDispatchEnabled)
                return;

            await DatabaseSeeder.EnsureDefaultFieldUnitsSeededAsync(db, ct);

            List<string> involvedAgencies = ReportService.ToInvolvedAgencies(report.VisibilityScope);

            await standbyDispatchStrategy.SelectAndDispatchOptimalUnitAsync(
                new StandbyAutoDispatchRequest(
                    IncidentId: 0,
                    IncidentLat: report.CurrentLatitude ?? report.Latitude,
                    IncidentLng: report.CurrentLongitude ?? report.Longitude,
                    IncidentType: report.Category.ToString(),
                    Severity: report.Severity.ToString(),
                    RequiredAgencyType: report.RecommendedAgencyUnit,
                    ApplyDispatch: true,
                    TargetReportId: report.Id,
                    RequestedAgencies: involvedAgencies.Count > 0 ? involvedAgencies : null),
                ct);
        }
        catch
        {
            // Standby auto-dispatch errors must never fail report verification.
        }
    }

    public Task<(bool Success, string? Error)> AllocateUnitAsync(Guid reportId, Guid adminId, Guid unitId, CancellationToken ct = default) =>
        AllocateUnitsCoreAsync(reportId, adminId, [unitId], append: false, singleUnitLegacyMode: true, unitResponderCounts: null, ct);

    public Task<(bool Success, string? Error)> AllocateUnitWithHeadcountAsync(Guid reportId, Guid adminId, Guid unitId, int? requestedResponderCount, CancellationToken ct = default) =>
        AllocateUnitsCoreAsync(
            reportId,
            adminId,
            [unitId],
            append: false,
            singleUnitLegacyMode: true,
            unitResponderCounts: requestedResponderCount.HasValue && unitId != Guid.Empty
                ? new Dictionary<Guid, int> { [unitId] = requestedResponderCount.Value }
                : null,
            ct);

    public Task<(bool Success, string? Error)> AllocateUnitsAsync(Guid reportId, Guid adminId, IReadOnlyList<Guid> unitIds, bool append = true, CancellationToken ct = default) =>
        AllocateUnitsCoreAsync(reportId, adminId, unitIds, append, singleUnitLegacyMode: false, unitResponderCounts: null, ct);

    public Task<(bool Success, string? Error)> AllocateUnitsWithHeadcountAsync(
        Guid reportId,
        Guid adminId,
        IReadOnlyList<Guid> unitIds,
        bool append = true,
        IReadOnlyDictionary<Guid, int>? unitResponderCounts = null,
        CancellationToken ct = default) =>
        AllocateUnitsCoreAsync(reportId, adminId, unitIds, append, singleUnitLegacyMode: false, unitResponderCounts, ct);

    private async Task<(bool Success, string? Error)> AllocateUnitsCoreAsync(
        Guid reportId,
        Guid adminId,
        IReadOnlyList<Guid> unitIds,
        bool append,
        bool singleUnitLegacyMode,
        IReadOnlyDictionary<Guid, int>? unitResponderCounts,
        CancellationToken ct)
    {
        if (unitIds is null || unitIds.Count == 0)
            return (false, "At least one duty unit ID is required.");

        List<Guid> distinctInputIds = unitIds.Where(id => id != Guid.Empty).Distinct().ToList();
        if (distinctInputIds.Count == 0)
            return (false, "At least one valid duty unit ID is required.");

        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report == null) return (false, "Report not found.");

        if (report.Status is ReportStatus.Resolved or ReportStatus.Closed or ReportStatus.Rejected)
            return (false, $"Cannot allocate a unit to a report that is already {report.Status}.");

        await DatabaseSeeder.EnsureDefaultFieldUnitsSeededAsync(db, ct);

        List<DutyUnit>? cachedUnits = null;
        var resolvedUnits = new List<DutyUnit>();
        var seenResolvedUnitIds = new HashSet<Guid>();
        var resolvedCountsByUnitId = new Dictionary<Guid, int>();
        foreach (Guid inputId in distinctInputIds)
        {
            var (unit, resolveError, isNotFound, updatedCache) = await TryResolveDeployableUnitAsync(inputId, cachedUnits, ct);
            cachedUnits = updatedCache;
            if (unit == null)
            {
                if (isNotFound) throw new KeyNotFoundException(resolveError ?? "Duty unit not found.");
                throw new InvalidOperationException(resolveError ?? "Duty unit is currently OffDuty.");
            }

            if (unitResponderCounts is not null)
            {
                if (unitResponderCounts.TryGetValue(unit.Id, out int countByUnitId) && countByUnitId > 0)
                {
                    resolvedCountsByUnitId[unit.Id] = Math.Clamp(countByUnitId, 1, 50);
                }
                else if (unitResponderCounts.TryGetValue(inputId, out int countByInputId) && countByInputId > 0)
                {
                    resolvedCountsByUnitId[unit.Id] = Math.Clamp(countByInputId, 1, 50);
                }
            }

            if (seenResolvedUnitIds.Add(unit.Id))
                resolvedUnits.Add(unit);
        }

        if (resolvedUnits.Count == 0)
            return (false, "No valid duty units were resolved.");

        bool effectiveAppend = !singleUnitLegacyMode && (append || resolvedUnits.Count > 1);
        Guid? previousUnitId = report.AllocatedUnitId;
        DateTime utcNow = DateTime.UtcNow;
        string adminName = await ResolveAdminDisplayNameAsync(adminId, ct);

        await using IDbContextTransaction? tx = db is not null && db.Database.IsRelational()
            ? await db.Database.BeginTransactionAsync(ct)
            : null;

        var changedUnits = new List<DutyUnit>();
        var changedDispatches = new List<DispatchRequestRecord>();

        foreach (DutyUnit unit in resolvedUnits)
        {
            await unitRepo.UpdateStatusAsync(unit.Id, DutyStatus.Dispatched, ct);
            unit.Status = DutyStatus.Dispatched;
            unit.UpdatedAt = utcNow;
            changedUnits.Add(unit);
        }

        List<DispatchRequestRecord> reportDispatches = db is not null
            ? await db.DispatchRequests.Where(d => d.IncidentId == report.Id).ToListAsync(ct)
            : [];

        if (!effectiveAppend)
        {
            DutyUnit primaryUnit = resolvedUnits[0];
            var unitsToRelease = new HashSet<Guid>();
            if (previousUnitId.HasValue && previousUnitId.Value != primaryUnit.Id)
            {
                unitsToRelease.Add(previousUnitId.Value);
            }

            if (db is not null)
            {
                foreach (DispatchRequestRecord existing in reportDispatches.Where(d =>
                    !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status) &&
                    (singleUnitLegacyMode
                        ? d.AllocatedUnitId != primaryUnit.Id
                        : (previousUnitId.HasValue && previousUnitId.Value != primaryUnit.Id && d.AllocatedUnitId == previousUnitId.Value))))
                {
                    existing.Status = "CANCELLED";
                    existing.RespondedByName = Truncate(adminName, 150);
                    existing.UpdatedAtUtc = utcNow;
                    changedDispatches.Add(existing);
                    if (existing.AllocatedUnitId is { } priorUnitId && priorUnitId != Guid.Empty && priorUnitId != primaryUnit.Id)
                        unitsToRelease.Add(priorUnitId);
                }
            }

            foreach (Guid releaseUnitId in unitsToRelease)
            {
                bool activeElsewhere = db is not null &&
                    await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, releaseUnitId, report.Id, ct);
                if (!activeElsewhere)
                {
                    DutyUnit? released = await ReleaseDutyUnitIfDispatchedAsync(releaseUnitId, ct);
                    if (released is not null)
                        changedUnits.Add(released);
                }
            }

            report.AllocatedUnitId = primaryUnit.Id;
            report.AllocatedUnitCode = primaryUnit.UnitCode;
            report.AllocatedUnit = null;
        }
        else if (!report.AllocatedUnitId.HasValue)
        {
            report.AllocatedUnitId = resolvedUnits[0].Id;
            report.AllocatedUnitCode = resolvedUnits[0].UnitCode;
            report.AllocatedUnit = null;
        }

        if (report.Status is not (ReportStatus.EnRoute or ReportStatus.OnScene))
            report.Status = ReportStatus.Allocated;
        report.VerifiedAt ??= utcNow;
        report.RequiresManualVerification = false;

        if (db is not null)
        {
            if (effectiveAppend &&
                previousUnitId.HasValue &&
                previousUnitId.Value != Guid.Empty &&
                resolvedUnits.All(u => u.Id != previousUnitId.Value) &&
                !reportDispatches.Any(d => d.AllocatedUnitId == previousUnitId.Value && !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status)))
            {
                DutyUnit? previousUnit = await unitRepo.GetByIdAsync(previousUnitId.Value, ct);
                if (previousUnit is not null)
                {
                    DispatchRequestRecord legacyAnchorRecord = CreateAdminOrderDispatchRecord(report, previousUnit, adminId, adminName, utcNow);
                    await db.DispatchRequests.AddAsync(legacyAnchorRecord, ct);
                    reportDispatches.Add(legacyAnchorRecord);
                    changedDispatches.Add(legacyAnchorRecord);
                }
            }

            foreach (DutyUnit unit in resolvedUnits)
            {
                int desiredCount = ResolveResponderCount(resolvedCountsByUnitId, unit.Id);
                DispatchRequestRecord? activeDispatch = reportDispatches.FirstOrDefault(d =>
                    d.AllocatedUnitId == unit.Id &&
                    !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status));

                if (activeDispatch is null)
                {
                    DispatchRequestRecord newRecord = CreateAdminOrderDispatchRecord(report, unit, adminId, adminName, utcNow, desiredCount);
                    await db.DispatchRequests.AddAsync(newRecord, ct);
                    reportDispatches.Add(newRecord);
                    changedDispatches.Add(newRecord);
                }
                else if (resolvedCountsByUnitId.TryGetValue(unit.Id, out int updatedCount) &&
                         activeDispatch.RequestedResponderCount != updatedCount)
                {
                    activeDispatch.RequestedResponderCount = updatedCount;
                    activeDispatch.UpdatedAtUtc = utcNow;
                    changedDispatches.Add(activeDispatch);
                }
            }

            await db.SaveChangesAsync(ct);
        }

        ResponderAgencyMask activeUnitsMask = ResponderAgencyMask.None;
        foreach (DutyUnit unit in resolvedUnits)
            activeUnitsMask |= MapUnitAgencyMask(unit.Agency);

        if (db is not null)
        {
            List<Guid> activeDispatchUnitIds = reportDispatches
                .Where(d => !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status) && d.AllocatedUnitId.HasValue && d.AllocatedUnitId.Value != Guid.Empty)
                .Select(d => d.AllocatedUnitId!.Value)
                .Distinct()
                .ToList();

            if (activeDispatchUnitIds.Count > 0)
            {
                List<ResponderUnitType> activeAgencies = await db.DutyUnits
                    .AsNoTracking()
                    .Where(u => activeDispatchUnitIds.Contains(u.Id))
                    .Select(u => u.Agency)
                    .ToListAsync(ct);

                foreach (ResponderUnitType agency in activeAgencies)
                    activeUnitsMask |= MapUnitAgencyMask(agency);
            }
        }
        else if (effectiveAppend && previousUnitId.HasValue && previousUnitId.Value != Guid.Empty)
        {
            DutyUnit? prevUnit = await unitRepo.GetByIdAsync(previousUnitId.Value, ct);
            if (prevUnit is not null)
                activeUnitsMask |= MapUnitAgencyMask(prevUnit.Agency);
        }

        if (effectiveAppend && report.VisibilityScope != ResponderVisibilityScope.UnassignedOrAdminOnly)
            activeUnitsMask |= (ResponderAgencyMask)(int)report.VisibilityScope & ResponderAgencyMask.All;

        if (singleUnitLegacyMode)
        {
            ResponderVisibilityScope effectiveCurrent = ReportRepository.ResolveEffectiveVisibilityScope(report);
            report.VisibilityScope = (ResponderVisibilityScope)(((int)effectiveCurrent | (int)activeUnitsMask) & (int)ResponderAgencyMask.All);
        }
        else
        {
            report.VisibilityScope = (ResponderVisibilityScope)(int)(activeUnitsMask & ResponderAgencyMask.All);
        }

        if (CountAgencies(activeUnitsMask) > 1)
        {
            string? formattedSummary = DispatchAllocationHelper.FormatAgencySummaryFromMask(activeUnitsMask);
            if (!string.IsNullOrWhiteSpace(formattedSummary))
                report.RecommendedAgencyUnit = Truncate(formattedSummary, 50);
        }
        else if (!string.IsNullOrWhiteSpace(report.RecommendedAgencyUnit) && report.RecommendedAgencyUnit.Length > 50)
        {
            report.RecommendedAgencyUnit = Truncate(report.RecommendedAgencyUnit, 50);
        }

        await reportRepo.UpdateAsync(report, ct);
        await ResetAlertReadStatesAsync(reportId, ct);

        int primaryCount = ResolveResponderCount(resolvedCountsByUnitId, resolvedUnits[0].Id);
        string auditAction = singleUnitLegacyMode || (!effectiveAppend && resolvedUnits.Count == 1)
            ? "UNIT_ALLOCATED"
            : "UNITS_ALLOCATED";
        string auditPayload = singleUnitLegacyMode
            ? $"ReportId: {reportId}, AllocatedTo: {resolvedUnits[0].UnitCode} ({resolvedUnits[0].Agency}, Responders: {primaryCount}), AdminId: {adminId}"
            : $"ReportId: {reportId}, Append: {effectiveAppend}, AllocatedUnits: {string.Join(", ", resolvedUnits.Select(u => $"{u.UnitCode} ({u.Agency}, Responders: {ResolveResponderCount(resolvedCountsByUnitId, u.Id)})"))}, AdminId: {adminId}";

        await AppendAuditLogAsync(adminId, auditAction, auditPayload, ct);

        if (tx is not null)
            await tx.CommitAsync(ct);

        await PublishReportUpdatedAsync(report, ct: ct);
        await PublishTacticalChangesAsync(changedUnits, changedDispatches, ct);

        return (true, null);
    }

    public async Task<(bool Success, bool NotFound, string? Error, ModifyDeployResponse? Result)> ModifyDeployAsync(
        Guid reportId,
        Guid adminId,
        ModifyDeployRequest request,
        CancellationToken ct = default)
    {
        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report is null)
            return (false, true, "Incident report not found.", null);

        if (report.Status is ReportStatus.Resolved or ReportStatus.Closed or ReportStatus.Rejected)
            return (false, false, "Closed or rejected incidents cannot modify deployment.", null);

        if (request is null)
            return (false, false, "Modify deploy request payload is required.", null);

        await using IDbContextTransaction? tx = db is not null && db.Database.IsRelational()
            ? await db.Database.BeginTransactionAsync(ct)
            : null;

        DateTime utcNow = DateTime.UtcNow;
        List<DispatchRequestRecord> allReportDispatches = db is not null
            ? await db.DispatchRequests
                .Where(d => d.IncidentId == report.Id)
                .OrderBy(d => d.CreatedAtUtc)
                .ToListAsync(ct)
            : [];

        List<DispatchRequestRecord> activeDispatches = allReportDispatches
            .Where(d => !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status))
            .ToList();

        var currentlyActiveUnitIds = new HashSet<Guid>();
        foreach (DispatchRequestRecord dispatch in activeDispatches)
        {
            if (dispatch.AllocatedUnitId.HasValue && dispatch.AllocatedUnitId.Value != Guid.Empty)
                currentlyActiveUnitIds.Add(dispatch.AllocatedUnitId.Value);
        }

        bool hasLegacyPrimaryWithoutRecord =
            report.AllocatedUnitId.HasValue &&
            report.AllocatedUnitId.Value != Guid.Empty &&
            !currentlyActiveUnitIds.Contains(report.AllocatedUnitId.Value) &&
            !allReportDispatches.Any(d => d.AllocatedUnitId == report.AllocatedUnitId.Value);

        if (hasLegacyPrimaryWithoutRecord)
            currentlyActiveUnitIds.Add(report.AllocatedUnitId!.Value);

        List<Guid> cancelledUnitIds;
        List<Guid> requestedAddIds;

        if (request.KeepUnitIds is not null)
        {
            var keepSet = request.KeepUnitIds.Where(id => id != Guid.Empty).ToHashSet();
            cancelledUnitIds = currentlyActiveUnitIds.Where(id => !keepSet.Contains(id)).ToList();
            requestedAddIds = request.KeepUnitIds
                .Where(id => id != Guid.Empty)
                .Concat(request.AddUnitIds ?? [])
                .Where(id => id != Guid.Empty && !currentlyActiveUnitIds.Contains(id))
                .Distinct()
                .ToList();
        }
        else
        {
            var cancelSet = (request.CancelUnitIds ?? []).Where(id => id != Guid.Empty).ToHashSet();
            cancelledUnitIds = currentlyActiveUnitIds.Where(id => cancelSet.Contains(id)).ToList();
            requestedAddIds = (request.AddUnitIds ?? [])
                .Where(id => id != Guid.Empty && !cancelSet.Contains(id) && !currentlyActiveUnitIds.Contains(id))
                .Distinct()
                .ToList();
        }

        if (requestedAddIds.Count > 0)
            await DatabaseSeeder.EnsureDefaultFieldUnitsSeededAsync(db, ct);

        List<DutyUnit>? cachedUnits = null;
        var unitsToAdd = new List<DutyUnit>();
        var seenAddedUnitIds = new HashSet<Guid>();
        foreach (Guid addId in requestedAddIds)
        {
            var (unit, resolveError, _, updatedCache) = await TryResolveDeployableUnitAsync(addId, cachedUnits, ct);
            cachedUnits = updatedCache;
            if (unit is null)
                return (false, false, resolveError ?? $"Duty unit {addId} not found.", null);

            if (!currentlyActiveUnitIds.Contains(unit.Id) && seenAddedUnitIds.Add(unit.Id))
                unitsToAdd.Add(unit);
        }

        List<Guid> addedUnitIds = unitsToAdd.Select(u => u.Id).ToList();
        string adminName = await ResolveAdminDisplayNameAsync(adminId, ct);
        var releasedToOnDutyUnitIds = new List<Guid>();
        var changedUnits = new List<DutyUnit>();
        var changedDispatches = new List<DispatchRequestRecord>();

        bool needsLegacyAnchorForCountUpdate = report.AllocatedUnitId.HasValue &&
            request.UnitResponderCounts is not null &&
            request.UnitResponderCounts.TryGetValue(report.AllocatedUnitId.Value, out int legacyRequestedCount) &&
            legacyRequestedCount > 0;

        if (db is not null &&
            hasLegacyPrimaryWithoutRecord &&
            report.AllocatedUnitId.HasValue &&
            !cancelledUnitIds.Contains(report.AllocatedUnitId.Value) &&
            (unitsToAdd.Count > 0 || needsLegacyAnchorForCountUpdate))
        {
            DutyUnit? legacyPrimaryUnit = await unitRepo.GetByIdAsync(report.AllocatedUnitId.Value, ct);
            if (legacyPrimaryUnit is not null)
            {
                int legacyCount = ResolveResponderCount(request.UnitResponderCounts, legacyPrimaryUnit.Id);
                DispatchRequestRecord legacyAnchorRecord = CreateAdminOrderDispatchRecord(report, legacyPrimaryUnit, adminId, adminName, utcNow, legacyCount);
                await db.DispatchRequests.AddAsync(legacyAnchorRecord, ct);
                allReportDispatches.Add(legacyAnchorRecord);
                changedDispatches.Add(legacyAnchorRecord);
            }
        }

        foreach (Guid cancelledId in cancelledUnitIds)
        {
            if (db is not null)
            {
                foreach (DispatchRequestRecord record in allReportDispatches.Where(d =>
                    d.AllocatedUnitId == cancelledId &&
                    !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status)))
                {
                    record.Status = "CANCELLED";
                    record.RespondedByName = Truncate(adminName, 150);
                    record.UpdatedAtUtc = utcNow;
                    changedDispatches.Add(record);
                }
            }

            bool activeElsewhere = db is not null &&
                await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, cancelledId, report.Id, ct);
            if (!activeElsewhere)
            {
                DutyUnit? released = await ReleaseDutyUnitIfDispatchedAsync(cancelledId, ct);
                if (released is not null)
                {
                    releasedToOnDutyUnitIds.Add(cancelledId);
                    changedUnits.Add(released);
                }
            }

            if (report.AllocatedUnitId == cancelledId)
            {
                report.AllocatedUnitId = null;
                report.AllocatedUnitCode = null;
                report.AllocatedUnit = null;
            }
        }

        foreach (DutyUnit addedUnit in unitsToAdd)
        {
            await unitRepo.UpdateStatusAsync(addedUnit.Id, DutyStatus.Dispatched, ct);
            addedUnit.Status = DutyStatus.Dispatched;
            addedUnit.UpdatedAt = utcNow;
            changedUnits.Add(addedUnit);
            if (db is not null)
            {
                bool alreadyActive = allReportDispatches.Any(d =>
                    d.AllocatedUnitId == addedUnit.Id &&
                    !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status));
                if (!alreadyActive)
                {
                    int addedCount = ResolveResponderCount(request.UnitResponderCounts, addedUnit.Id);
                    DispatchRequestRecord addedRecord = CreateAdminOrderDispatchRecord(report, addedUnit, adminId, adminName, utcNow, addedCount);
                    await db.DispatchRequests.AddAsync(addedRecord, ct);
                    allReportDispatches.Add(addedRecord);
                    changedDispatches.Add(addedRecord);
                }
            }
        }

        if (db is not null && request.UnitResponderCounts is { Count: > 0 })
        {
            foreach (DispatchRequestRecord activeDispatch in allReportDispatches.Where(d =>
                !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status) &&
                d.AllocatedUnitId.HasValue &&
                d.AllocatedUnitId.Value != Guid.Empty &&
                !cancelledUnitIds.Contains(d.AllocatedUnitId.Value)))
            {
                Guid activeUnitId = activeDispatch.AllocatedUnitId!.Value;
                if (request.UnitResponderCounts.TryGetValue(activeUnitId, out int rawCount) && rawCount > 0)
                {
                    int clampedCount = Math.Clamp(rawCount, 1, 50);
                    if (activeDispatch.RequestedResponderCount != clampedCount)
                    {
                        activeDispatch.RequestedResponderCount = clampedCount;
                        activeDispatch.UpdatedAtUtc = utcNow;
                        changedDispatches.Add(activeDispatch);
                    }
                }
            }
        }

        if (db is not null)
            await db.SaveChangesAsync(ct);

        List<DispatchedUnitSummaryDto> activeUnits = db is not null
            ? await DispatchAllocationHelper.LoadActiveDispatchedUnitsForReportAsync(db, report, ct)
            : await BuildFallbackActiveUnitsAsync(report, unitsToAdd, utcNow, request.UnitResponderCounts, ct);

        if (activeUnits.Count > 0)
        {
            if (!report.AllocatedUnitId.HasValue || activeUnits.All(u => u.UnitId != report.AllocatedUnitId.Value))
            {
                DispatchedUnitSummaryDto primary = activeUnits[0];
                report.AllocatedUnitId = primary.UnitId;
                report.AllocatedUnitCode = primary.UnitCode;
                report.AllocatedUnit = null;
                activeUnits[0] = primary with { IsPrimary = true };
            }

            if (report.Status is ReportStatus.Reported or ReportStatus.Verified)
            {
                report.Status = ReportStatus.Allocated;
                report.VerifiedAt ??= utcNow;
                report.RequiresManualVerification = false;
            }

            ResponderAgencyMask remainingMask = activeUnits.Aggregate(
                ResponderAgencyMask.None,
                (acc, u) => acc | MapUnitAgencyMask(u.Agency));
            report.VisibilityScope = (ResponderVisibilityScope)(int)(remainingMask & ResponderAgencyMask.All);
            string? formattedSummary = DispatchAllocationHelper.FormatAgencySummaryFromMask(remainingMask);
            if (!string.IsNullOrWhiteSpace(formattedSummary))
                report.RecommendedAgencyUnit = Truncate(formattedSummary, 50);
            else if (!string.IsNullOrWhiteSpace(report.RecommendedAgencyUnit) && report.RecommendedAgencyUnit.Length > 50)
                report.RecommendedAgencyUnit = Truncate(report.RecommendedAgencyUnit, 50);
        }
        else
        {
            report.AllocatedUnitId = null;
            report.AllocatedUnitCode = null;
            report.AllocatedUnit = null;
            report.Status = report.VerifiedAt.HasValue ? ReportStatus.Verified : ReportStatus.Reported;
            report.VisibilityScope = ResponderVisibilityScope.UnassignedOrAdminOnly;
            if (IsDispatchFormattedAgencyLabel(report.RecommendedAgencyUnit))
                report.RecommendedAgencyUnit = null;
        }

        await reportRepo.UpdateAsync(report, ct);
        await ResetAlertReadStatesAsync(reportId, ct);

        string sanitizedReason = InputSanitizer.Sanitize(request.Reason);
        string headcountSummary = activeUnits.Count > 0
            ? string.Join(", ", activeUnits.Select(u => $"{u.UnitCode}:{u.RequestedResponderCount}"))
            : "None";
        await AppendAuditLogAsync(
            adminId,
            "DEPLOY_MODIFIED",
            $"ReportId: {reportId}, Added: {addedUnitIds.Count}, Cancelled: {cancelledUnitIds.Count}, Released: {releasedToOnDutyUnitIds.Count}, Remaining: {activeUnits.Count}, Headcounts: [{headcountSummary}], Reason: {(string.IsNullOrWhiteSpace(sanitizedReason) ? "None" : sanitizedReason)}, AdminId: {adminId}",
            ct);

        if (tx is not null)
            await tx.CommitAsync(ct);

        ReportResponse reportResponse = ReportService.MapToResponse(report, dispatchedUnits: activeUnits);
        await PublishReportUpdatedAsync(report, activeUnits, ct);
        await PublishTacticalChangesAsync(changedUnits, changedDispatches, ct);
        string summaryMessage = activeUnits.Count == 0
            ? "All unit deployments cancelled for this incident."
            : $"Deployment updated ({activeUnits.Count} active unit(s), {addedUnitIds.Count} added, {cancelledUnitIds.Count} cancelled).";

        return (true, false, null, new ModifyDeployResponse(
            Success: true,
            Message: summaryMessage,
            Report: reportResponse,
            ActiveDispatchedUnits: activeUnits,
            AddedUnitIds: addedUnitIds,
            CancelledUnitIds: cancelledUnitIds,
            ReleasedToOnDutyUnitIds: releasedToOnDutyUnitIds));
    }

    public async Task<(bool Success, string? Error)> UpdateReportSeverityAsync(Guid reportId, Guid adminId, IncidentSeverity severity, CancellationToken ct = default)
    {
        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report == null) return (false, "Report not found.");

        if (report.Status is ReportStatus.Closed or ReportStatus.Resolved or ReportStatus.Rejected)
            throw new InvalidOperationException($"Cannot update severity of a report that is already {report.Status}.");

        report.Severity = severity;
        await reportRepo.UpdateAsync(report, ct);

        await AppendAuditLogAsync(
            adminId,
            "REPORT_SEVERITY_UPDATED",
            $"ReportId: {reportId}, Severity: {severity}, VerifierId: {adminId}",
            ct);

        await PublishReportUpdatedAsync(report, ct: ct);
        return (true, null);
    }

    private async Task PublishReportUpdatedAsync(
        Report report,
        List<DispatchedUnitSummaryDto>? preloadedUnits = null,
        CancellationToken ct = default)
    {
        if (realtimePublisher is null)
            return;

        List<DispatchedUnitSummaryDto> activeUnits = preloadedUnits ?? (db is not null
            ? await DispatchAllocationHelper.LoadActiveDispatchedUnitsForReportAsync(db, report, ct)
            : DispatchAllocationHelper.BuildActiveDispatchedUnitList(report, [], new Dictionary<Guid, DutyUnit>()));

        await realtimePublisher.PublishReportUpdatedAsync(
            ReportService.MapToResponse(report, dispatchedUnits: activeUnits),
            ct);
    }

    private async Task<DutyUnit?> ReleaseDutyUnitIfDispatchedAsync(Guid unitId, CancellationToken ct)
    {
        DutyUnit? unit = await unitRepo.GetByIdAsync(unitId, ct);
        if (unit is null || unit.Status != DutyStatus.Dispatched)
            return null;

        await unitRepo.UpdateStatusAsync(unitId, DutyStatus.OnDuty, ct);
        unit.Status = DutyStatus.OnDuty;
        unit.UpdatedAt = DateTime.UtcNow;
        return unit;
    }

    private async Task PublishTacticalChangesAsync(
        IEnumerable<DutyUnit> updatedUnits,
        IEnumerable<DispatchRequestRecord> updatedDispatches,
        CancellationToken ct)
    {
        if (realtimePublisher is null)
            return;

        foreach (DutyUnit unit in updatedUnits.GroupBy(u => u.Id).Select(g => g.Last()))
        {
            await realtimePublisher.PublishDutyUnitStatusChangedAsync(MapDutyUnitToResponse(unit), ct);
        }

        foreach (DispatchRequestRecord dispatch in updatedDispatches.GroupBy(d => d.Id).Select(g => g.Last()))
        {
            await realtimePublisher.PublishDispatchOrderChangedAsync(MapDispatchToResponse(dispatch), ct);
        }
    }

    private static DutyUnitResponse MapDutyUnitToResponse(DutyUnit unit) =>
        new(
            unit.Id,
            unit.UnitCode,
            unit.UnitName,
            unit.Agency,
            unit.CommanderName,
            unit.Status,
            unit.BaseLatitude,
            unit.BaseLongitude,
            unit.ContactHotline,
            unit.ActivePersonnelCount,
            unit.ShiftSchedule,
            unit.UpdatedAt);

    private static DispatchRequestResponse MapDispatchToResponse(DispatchRequestRecord d) =>
        new(
            d.Id,
            d.RequestCode,
            d.Direction,
            d.TargetUnit,
            d.OriginUnit,
            d.Title,
            d.Description,
            d.Severity,
            d.Status,
            d.LocationLabel,
            d.Latitude,
            d.Longitude,
            d.IpAddress,
            d.RequestedByUserId,
            d.RequestedByName,
            d.RespondedByName,
            d.CreatedAtUtc,
            d.UpdatedAtUtc,
            d.IncidentId,
            d.Category,
            d.EvidenceUrl,
            d.AllocatedUnitId,
            d.DeclineReason,
            d.DeclinedAtUtc,
            d.IsAutoDeclined,
            d.RequestedResponderCount > 0 ? d.RequestedResponderCount : 1);

    private async Task<(DutyUnit? Unit, string? Error, bool IsNotFound, List<DutyUnit>? CachedUnits)> TryResolveDeployableUnitAsync(
        Guid unitId,
        List<DutyUnit>? cachedUnits,
        CancellationToken ct)
    {
        var unit = await unitRepo.GetByIdAsync(unitId, ct);
        if (unit == null)
        {
            var user = await userRepo.GetByIdAsync(unitId, ct);
            if (user != null)
            {
                if (user.Unit == ResponderUnitType.LDRRMO)
                    return (null, LdrrmoNotDeployableError, false, cachedUnits);

                if (user.Unit != ResponderUnitType.None)
                {
                    cachedUnits ??= await unitRepo.GetAllAsync(ct);
                    unit = cachedUnits.FirstOrDefault(u => u.Agency == user.Unit && u.Agency != ResponderUnitType.LDRRMO);
                }
            }
        }

        if (unit == null)
            return (null, "Duty unit not found.", true, cachedUnits);

        if (unit.Agency == ResponderUnitType.LDRRMO)
            return (null, LdrrmoNotDeployableError, false, cachedUnits);

        if (unit.Status == DutyStatus.OffDuty)
            return (null, $"Duty unit {unit.UnitCode} is currently OffDuty.", false, cachedUnits);

        return (unit, null, false, cachedUnits);
    }

    private async Task ResetAlertReadStatesAsync(Guid reportId, CancellationToken ct)
    {
        if (alertRepo is not null)
        {
            await alertRepo.ResetReadStatesForReportAsync(reportId, ct);
            return;
        }

        if (db is null)
            return;

        List<AlertReadState> states = await db.AlertReadStates
            .Where(a => a.ReportId == reportId && a.IsRead)
            .ToListAsync(ct);

        if (states.Count == 0)
            return;

        foreach (AlertReadState state in states)
        {
            state.IsRead = false;
            state.ReadAt = null;
        }

        await db.SaveChangesAsync(ct);
    }

    private async Task<string> ResolveAdminDisplayNameAsync(Guid adminId, CancellationToken ct)
    {
        if (adminId == Guid.Empty)
            return "LDRRMO Command";

        User? admin = await userRepo.GetByIdAsync(adminId, ct);
        return string.IsNullOrWhiteSpace(admin?.FullName)
            ? "LDRRMO Command"
            : InputSanitizer.Sanitize(admin.FullName);
    }

    private async Task AppendAuditLogAsync(Guid adminId, string action, string payload, CancellationToken ct)
    {
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string newHash = AuditHelper.ComputeChainedHash(prevHash, now, adminId, action, payload);

        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = adminId == Guid.Empty ? null : adminId,
            Action = action,
            TargetEntity = nameof(Report),
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);
    }

    private async Task<List<DispatchedUnitSummaryDto>> BuildFallbackActiveUnitsAsync(
        Report report,
        IReadOnlyList<DutyUnit> addedUnits,
        DateTime utcNow,
        IReadOnlyDictionary<Guid, int>? unitResponderCounts,
        CancellationToken ct)
    {
        var result = new List<DispatchedUnitSummaryDto>();
        if (report.AllocatedUnitId.HasValue && report.AllocatedUnitId.Value != Guid.Empty)
        {
            DutyUnit? primary = await unitRepo.GetByIdAsync(report.AllocatedUnitId.Value, ct);
            if (primary is not null)
            {
                result.Add(new DispatchedUnitSummaryDto(
                    UnitId: primary.Id,
                    UnitCode: primary.UnitCode,
                    UnitName: primary.UnitName,
                    Agency: primary.Agency,
                    UnitStatus: DutyStatus.Dispatched,
                    DispatchRequestId: null,
                    DispatchRequestCode: null,
                    DispatchStatus: "TO BE DEPLOYED",
                    IsPrimary: true,
                    DispatchedAtUtc: report.VerifiedAt ?? utcNow,
                    RequestedResponderCount: ResolveResponderCount(unitResponderCounts, primary.Id)));
            }
        }

        foreach (DutyUnit added in addedUnits)
        {
            if (result.Any(u => u.UnitId == added.Id))
                continue;

            result.Add(new DispatchedUnitSummaryDto(
                UnitId: added.Id,
                UnitCode: added.UnitCode,
                UnitName: added.UnitName,
                Agency: added.Agency,
                UnitStatus: DutyStatus.Dispatched,
                DispatchRequestId: null,
                DispatchRequestCode: null,
                DispatchStatus: "TO BE DEPLOYED",
                IsPrimary: result.Count == 0,
                DispatchedAtUtc: utcNow,
                RequestedResponderCount: ResolveResponderCount(unitResponderCounts, added.Id)));
        }

        return result;
    }

    private static int ResolveResponderCount(IReadOnlyDictionary<Guid, int>? unitResponderCounts, Guid unitId) =>
        unitResponderCounts is not null &&
        unitResponderCounts.TryGetValue(unitId, out int count) &&
        count > 0
            ? Math.Clamp(count, 1, 50)
            : 1;

    private static DispatchRequestRecord CreateAdminOrderDispatchRecord(
        Report report,
        DutyUnit unit,
        Guid adminId,
        string adminName,
        DateTime utcNow,
        int requestedResponderCount = 1)
    {
        int clampedCount = Math.Clamp(requestedResponderCount, 1, 50);
        return new()
        {
            RequestCode = $"DSP-{utcNow:yyyyMMdd}-{Guid.NewGuid().ToString("N")[..6].ToUpperInvariant()}",
            Direction = "ADMIN_ORDER",
            TargetUnit = DispatchAllocationHelper.NormalizeCanonicalAgency(unit.Agency),
            OriginUnit = "LDRRMO",
            Title = Truncate(string.IsNullOrWhiteSpace(report.Title) ? "Emergency Dispatch Order" : report.Title, 200),
            Description = Truncate($"Command dispatched {unit.UnitCode} ({unit.UnitName}) - {clampedCount} responder(s).", 2000),
            Severity = Truncate(report.Severity.ToString(), 32),
            Status = "TO BE DEPLOYED",
            LocationLabel = Truncate(
                string.IsNullOrWhiteSpace(report.LocationLabel)
                    ? OpenLocationCodeHelper.FormatWithPlusCode(
                        report.CurrentLatitude ?? report.Latitude,
                        report.CurrentLongitude ?? report.Longitude,
                        "Katipunan, Zamboanga del Norte (7109)")
                    : report.LocationLabel,
                255),
            Latitude = report.CurrentLatitude ?? report.Latitude,
            Longitude = report.CurrentLongitude ?? report.Longitude,
            IpAddress = TruncateOptional(report.SubmittedIpAddress, 64),
            RequestedByUserId = adminId == Guid.Empty ? null : adminId,
            RequestedByName = Truncate(adminName, 150),
            IncidentId = report.Id,
            Category = TruncateOptional(report.Category.ToString(), 64),
            EvidenceUrl = !string.IsNullOrWhiteSpace(report.ImageCapturePath)
                ? $"/api/reports/{report.Id}/image"
                : null,
            AllocatedUnitId = unit.Id,
            RequestedResponderCount = clampedCount,
            CreatedAtUtc = utcNow,
            UpdatedAtUtc = utcNow
        };
    }

    private static ResponderAgencyMask MapUnitAgencyMask(ResponderUnitType agency)
    {
        ResponderAgencyMask mapped = DispatchAllocationHelper.MapUnitTypeToAgencyMask(agency);
        return mapped != ResponderAgencyMask.None
            ? mapped
            : (agency == ResponderUnitType.Security ? ResponderAgencyMask.Pnp : ResponderAgencyMask.None);
    }

    private static int CountAgencies(ResponderAgencyMask mask)
    {
        int count = 0;
        if (mask.HasFlag(ResponderAgencyMask.Medic)) count++;
        if (mask.HasFlag(ResponderAgencyMask.Fire)) count++;
        if (mask.HasFlag(ResponderAgencyMask.Pnp)) count++;
        return count;
    }

    private static bool IsDispatchFormattedAgencyLabel(string? raw) =>
        !string.IsNullOrWhiteSpace(raw) &&
        (raw.StartsWith("Joint Dispatch:", StringComparison.OrdinalIgnoreCase) ||
         string.Equals(raw, "Medic (RHU)", StringComparison.OrdinalIgnoreCase) ||
         string.Equals(raw, "Fire (BFP)", StringComparison.OrdinalIgnoreCase) ||
         string.Equals(raw, "PNP (Traffic)", StringComparison.OrdinalIgnoreCase) ||
         string.Equals(raw, "PNP / Traffic", StringComparison.OrdinalIgnoreCase));

    private static string Truncate(string value, int maxLength) =>
        value.Length > maxLength ? value[..maxLength] : value;

    private static string? TruncateOptional(string? value, int maxLength) =>
        string.IsNullOrWhiteSpace(value)
            ? null
            : (value.Length > maxLength ? value[..maxLength] : value);
}
