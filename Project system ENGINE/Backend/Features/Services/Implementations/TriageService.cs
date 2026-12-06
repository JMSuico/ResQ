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
    AppDbContext? db = null) : ITriageService
{
    public async Task<List<IncidentFixtureResponse>> GetActiveFixturesAsync(CancellationToken ct = default) =>
        (await fixtureRepo.GetAllActiveAsync(ct)).Select(f => new IncidentFixtureResponse(
            f.Id, f.FixtureCode, f.Title, f.Category, f.Severity, f.Latitude, f.Longitude, f.AssignedUnitType, f.IsActive, f.Description
        )).ToList();

    public async Task<(bool Success, string? Error)> VerifyReportAsync(Guid reportId, Guid adminId, VerifyReportRequest request, CancellationToken ct = default)
    {
        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report == null) return (false, "Report not found.");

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

        var unitsToRelease = new HashSet<Guid>();
        if (request.Status is ReportStatus.Responded or ReportStatus.Resolved or ReportStatus.Closed)
        {
            report.ResolvedAt ??= utcNow;
            if (report.AllocatedUnitId.HasValue && report.AllocatedUnitId.Value != Guid.Empty)
                unitsToRelease.Add(report.AllocatedUnitId.Value);

            if (request.Status is ReportStatus.Resolved or ReportStatus.Closed)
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
                            dispatch.Status = "CLOSED";
                            dispatch.UpdatedAtUtc = utcNow;
                            anyDispatchUpdated = true;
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

        foreach (Guid unitId in unitsToRelease)
        {
            bool activeElsewhere = db is not null &&
                await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, unitId, report.Id, ct);
            if (!activeElsewhere)
                await unitRepo.UpdateStatusAsync(unitId, DutyStatus.OnDuty, ct);
        }

        if (alertRepo is not null)
            await alertRepo.ResetReadStatesForReportAsync(reportId, ct);

        await AppendAuditLogAsync(
            adminId,
            "REPORT_VERIFIED",
            $"ReportId: {reportId}, Status: {request.Status}, Severity: {report.Severity}, VerifierId: {adminId}, Note: {request.AdminNote}",
            ct);

        if (request.Status == ReportStatus.Verified && report.AllocatedUnitId == null)
        {
            await TryAutoDispatchVerifiedReportAsync(report, ct);
        }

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

            await standbyDispatchStrategy.SelectAndDispatchOptimalUnitAsync(
                new StandbyAutoDispatchRequest(
                    IncidentId: 0,
                    IncidentLat: report.CurrentLatitude ?? report.Latitude,
                    IncidentLng: report.CurrentLongitude ?? report.Longitude,
                    IncidentType: report.Category.ToString(),
                    Severity: report.Severity.ToString(),
                    RequiredAgencyType: report.RecommendedAgencyUnit,
                    ApplyDispatch: true,
                    TargetReportId: report.Id),
                ct);
        }
        catch
        {
            // Standby auto-dispatch errors must never fail report verification.
        }
    }

    public Task<(bool Success, string? Error)> AllocateUnitAsync(Guid reportId, Guid adminId, Guid unitId, CancellationToken ct = default) =>
        AllocateUnitsCoreAsync(reportId, adminId, [unitId], append: false, singleUnitLegacyMode: true, ct);

    public Task<(bool Success, string? Error)> AllocateUnitsAsync(Guid reportId, Guid adminId, IReadOnlyList<Guid> unitIds, bool append = true, CancellationToken ct = default) =>
        AllocateUnitsCoreAsync(reportId, adminId, unitIds, append, singleUnitLegacyMode: false, ct);

    private async Task<(bool Success, string? Error)> AllocateUnitsCoreAsync(
        Guid reportId,
        Guid adminId,
        IReadOnlyList<Guid> unitIds,
        bool append,
        bool singleUnitLegacyMode,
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

        List<DutyUnit>? cachedUnits = null;
        var resolvedUnits = new List<DutyUnit>();
        var seenResolvedUnitIds = new HashSet<Guid>();
        foreach (Guid inputId in distinctInputIds)
        {
            var (unit, resolveError, isNotFound) = await TryResolveDeployableUnitAsync(inputId, cachedUnits, ct);
            if (unit == null)
            {
                if (isNotFound) throw new KeyNotFoundException(resolveError ?? "Duty unit not found.");
                throw new InvalidOperationException(resolveError ?? "Duty unit is currently OffDuty.");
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

        foreach (DutyUnit unit in resolvedUnits)
        {
            await unitRepo.UpdateStatusAsync(unit.Id, DutyStatus.Dispatched, ct);
        }

        List<DispatchRequestRecord> reportDispatches = db is not null
            ? await db.DispatchRequests.Where(d => d.IncidentId == report.Id).ToListAsync(ct)
            : [];

        if (!effectiveAppend)
        {
            DutyUnit primaryUnit = resolvedUnits[0];
            if (previousUnitId.HasValue && previousUnitId.Value != primaryUnit.Id)
            {
                if (db is not null)
                {
                    foreach (DispatchRequestRecord existing in reportDispatches.Where(d =>
                        d.AllocatedUnitId == previousUnitId.Value &&
                        !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status)))
                    {
                        existing.Status = "CANCELLED";
                        existing.RespondedByName = Truncate(adminName, 150);
                        existing.UpdatedAtUtc = utcNow;
                    }
                }

                bool activeElsewhere = db is not null &&
                    await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, previousUnitId.Value, report.Id, ct);
                if (!activeElsewhere)
                    await unitRepo.UpdateStatusAsync(previousUnitId.Value, DutyStatus.OnDuty, ct);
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
                }
            }

            foreach (DutyUnit unit in resolvedUnits)
            {
                bool alreadyActive = reportDispatches.Any(d =>
                    d.AllocatedUnitId == unit.Id &&
                    !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status));

                if (!alreadyActive)
                {
                    DispatchRequestRecord newRecord = CreateAdminOrderDispatchRecord(report, unit, adminId, adminName, utcNow);
                    await db.DispatchRequests.AddAsync(newRecord, ct);
                    reportDispatches.Add(newRecord);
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
            report.RecommendedAgencyUnit = DispatchAllocationHelper.FormatAgencySummaryFromMask(activeUnitsMask) ?? report.RecommendedAgencyUnit;
        }

        await reportRepo.UpdateAsync(report, ct);
        if (alertRepo is not null)
            await alertRepo.ResetReadStatesForReportAsync(reportId, ct);

        string auditAction = singleUnitLegacyMode || (!effectiveAppend && resolvedUnits.Count == 1)
            ? "UNIT_ALLOCATED"
            : "UNITS_ALLOCATED";
        string auditPayload = singleUnitLegacyMode
            ? $"ReportId: {reportId}, AllocatedTo: {resolvedUnits[0].UnitCode} ({resolvedUnits[0].Agency}), AdminId: {adminId}"
            : $"ReportId: {reportId}, Append: {effectiveAppend}, AllocatedUnits: {string.Join(", ", resolvedUnits.Select(u => $"{u.UnitCode} ({u.Agency})"))}, AdminId: {adminId}";

        await AppendAuditLogAsync(adminId, auditAction, auditPayload, ct);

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

        List<DutyUnit>? cachedUnits = null;
        var unitsToAdd = new List<DutyUnit>();
        var seenAddedUnitIds = new HashSet<Guid>();
        foreach (Guid addId in requestedAddIds)
        {
            var (unit, resolveError, _) = await TryResolveDeployableUnitAsync(addId, cachedUnits, ct);
            if (unit is null)
                return (false, false, resolveError ?? $"Duty unit {addId} not found.", null);

            if (!currentlyActiveUnitIds.Contains(unit.Id) && seenAddedUnitIds.Add(unit.Id))
                unitsToAdd.Add(unit);
        }

        List<Guid> addedUnitIds = unitsToAdd.Select(u => u.Id).ToList();
        string adminName = await ResolveAdminDisplayNameAsync(adminId, ct);
        var releasedToOnDutyUnitIds = new List<Guid>();

        if (db is not null &&
            hasLegacyPrimaryWithoutRecord &&
            report.AllocatedUnitId.HasValue &&
            !cancelledUnitIds.Contains(report.AllocatedUnitId.Value) &&
            unitsToAdd.Count > 0)
        {
            DutyUnit? legacyPrimaryUnit = await unitRepo.GetByIdAsync(report.AllocatedUnitId.Value, ct);
            if (legacyPrimaryUnit is not null)
            {
                DispatchRequestRecord legacyAnchorRecord = CreateAdminOrderDispatchRecord(report, legacyPrimaryUnit, adminId, adminName, utcNow);
                await db.DispatchRequests.AddAsync(legacyAnchorRecord, ct);
                allReportDispatches.Add(legacyAnchorRecord);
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
                }
            }

            bool activeElsewhere = db is not null &&
                await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, cancelledId, report.Id, ct);
            if (!activeElsewhere)
            {
                await unitRepo.UpdateStatusAsync(cancelledId, DutyStatus.OnDuty, ct);
                releasedToOnDutyUnitIds.Add(cancelledId);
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
            if (db is not null)
            {
                bool alreadyActive = allReportDispatches.Any(d =>
                    d.AllocatedUnitId == addedUnit.Id &&
                    !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status));
                if (!alreadyActive)
                {
                    DispatchRequestRecord addedRecord = CreateAdminOrderDispatchRecord(report, addedUnit, adminId, adminName, utcNow);
                    await db.DispatchRequests.AddAsync(addedRecord, ct);
                    allReportDispatches.Add(addedRecord);
                }
            }
        }

        if (db is not null)
            await db.SaveChangesAsync(ct);

        List<DispatchedUnitSummaryDto> activeUnits = db is not null
            ? await DispatchAllocationHelper.LoadActiveDispatchedUnitsForReportAsync(db, report, ct)
            : await BuildFallbackActiveUnitsAsync(report, unitsToAdd, utcNow, ct);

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
            report.RecommendedAgencyUnit = DispatchAllocationHelper.FormatAgencySummaryFromMask(remainingMask) ?? report.RecommendedAgencyUnit;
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
        if (alertRepo is not null)
            await alertRepo.ResetReadStatesForReportAsync(reportId, ct);

        string sanitizedReason = InputSanitizer.Sanitize(request.Reason);
        await AppendAuditLogAsync(
            adminId,
            "DEPLOY_MODIFIED",
            $"ReportId: {reportId}, Added: {addedUnitIds.Count}, Cancelled: {cancelledUnitIds.Count}, Released: {releasedToOnDutyUnitIds.Count}, Remaining: {activeUnits.Count}, Reason: {(string.IsNullOrWhiteSpace(sanitizedReason) ? "None" : sanitizedReason)}, AdminId: {adminId}",
            ct);

        if (tx is not null)
            await tx.CommitAsync(ct);

        ReportResponse reportResponse = BuildReportResponse(report, activeUnits);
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

        report.Severity = severity;
        await reportRepo.UpdateAsync(report, ct);

        await AppendAuditLogAsync(
            adminId,
            "REPORT_SEVERITY_UPDATED",
            $"ReportId: {reportId}, Severity: {severity}, VerifierId: {adminId}",
            ct);

        return (true, null);
    }

    private async Task<(DutyUnit? Unit, string? Error, bool IsNotFound)> TryResolveDeployableUnitAsync(
        Guid unitId,
        List<DutyUnit>? cachedUnits,
        CancellationToken ct)
    {
        var unit = await unitRepo.GetByIdAsync(unitId, ct);
        if (unit == null)
        {
            var user = await userRepo.GetByIdAsync(unitId, ct);
            if (user != null && user.Unit != ResponderUnitType.None)
            {
                cachedUnits ??= await unitRepo.GetAllAsync(ct);
                unit = cachedUnits.FirstOrDefault(u => u.Agency == user.Unit);
            }
        }

        if (unit == null)
            return (null, "Duty unit not found.", true);

        if (unit.Status == DutyStatus.OffDuty)
            return (null, $"Duty unit {unit.UnitCode} is currently OffDuty.", false);

        return (unit, null, false);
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
                    DispatchedAtUtc: report.VerifiedAt ?? utcNow));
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
                DispatchedAtUtc: utcNow));
        }

        return result;
    }

    private static DispatchRequestRecord CreateAdminOrderDispatchRecord(
        Report report,
        DutyUnit unit,
        Guid adminId,
        string adminName,
        DateTime utcNow) =>
        new()
        {
            RequestCode = $"DSP-{utcNow:yyyyMMdd}-{Guid.NewGuid().ToString("N")[..6].ToUpperInvariant()}",
            Direction = "ADMIN_ORDER",
            TargetUnit = DispatchAllocationHelper.NormalizeCanonicalAgency(unit.Agency),
            OriginUnit = "LDRRMO",
            Title = Truncate(string.IsNullOrWhiteSpace(report.Title) ? "Emergency Dispatch Order" : report.Title, 200),
            Description = Truncate($"Command dispatched {unit.UnitCode} ({unit.UnitName}).", 2000),
            Severity = Truncate(report.Severity.ToString(), 32),
            Status = "TO BE DEPLOYED",
            LocationLabel = Truncate(
                string.IsNullOrWhiteSpace(report.LocationLabel)
                    ? "Katipunan, Zamboanga del Norte (7109)"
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
            CreatedAtUtc = utcNow,
            UpdatedAtUtc = utcNow
        };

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
         string.Equals(raw, "PNP / Traffic", StringComparison.OrdinalIgnoreCase));

    private static ReportResponse BuildReportResponse(Report report, List<DispatchedUnitSummaryDto> activeUnits)
    {
        var (aiAutoApproved, aiVerificationStatus) = ExtractAiApprovalMetadata(report);
        bool isNonIncidentReport =
            (!string.IsNullOrWhiteSpace(report.ClaudeIncidentCategory) &&
             ClaudeHaikuIncidentVisionStrategy.IsNonIncidentLabel(report.ClaudeIncidentCategory)) ||
            string.Equals(report.PointerIconType?.Trim(), "non-incident", StringComparison.OrdinalIgnoreCase);

        string resolvedIcon = isNonIncidentReport
            ? "non-incident"
            : (!string.IsNullOrWhiteSpace(report.ClaudeModelUsed) && !string.IsNullOrWhiteSpace(report.PointerIconType)
                ? ClaudeHaikuIncidentVisionStrategy.NormalizePointerIconType(
                    report.PointerIconType,
                    report.ClaudeIncidentCategory ?? (Enum.IsDefined(report.Category) ? report.Category : IncidentCategory.VehicularAccident).ToString())
                : ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
                    report.ClaudeIncidentCategory ?? (Enum.IsDefined(report.Category) ? report.Category : IncidentCategory.VehicularAccident).ToString(),
                    report.Title,
                    report.Note,
                    report.PointerIconType));

        return new(
            report.Id,
            report.ReferenceCode,
            report.ReporterId,
            report.ReporterName,
            report.ReporterRole,
            report.Title,
            report.Note,
            Enum.IsDefined(report.Category) ? report.Category : IncidentCategory.VehicularAccident,
            Enum.IsDefined(report.Severity) ? report.Severity : IncidentSeverity.Medium,
            Enum.IsDefined(report.Status) ? report.Status : ReportStatus.Reported,
            report.Latitude,
            report.Longitude,
            report.LocationLabel,
            !string.IsNullOrWhiteSpace(report.ImageCapturePath),
            !string.IsNullOrWhiteSpace(report.ImageCapturePath) ? $"/api/reports/{report.Id}/image" : null,
            report.AllocatedUnitId,
            report.AllocatedUnitCode,
            report.CreatedAt,
            report.VerifiedAt,
            report.ResolvedAt,
            report.GpsAccuracyMeters,
            report.IsHardwareGeolocated,
            report.IsBlurry,
            report.RequiresManualVerification,
            report.RecommendedAgencyUnit,
            report.CurrentLatitude ?? report.Latitude,
            report.CurrentLongitude ?? report.Longitude,
            report.LastBeaconAt,
            report.BeaconCount,
            report.SubmittedIpAddress,
            report.ReporterContactNumber,
            report.RoboflowModelId,
            report.RoboflowPrediction,
            report.RoboflowConfidence,
            report.RoboflowNeedsReview,
            report.ClaudeModelUsed,
            report.ClaudeIncidentCategory,
            report.ClaudeSituationSummary,
            report.ClaudeVisibleHazards,
            report.ClaudeUncertaintyNotes,
            resolvedIcon,
            aiAutoApproved,
            aiVerificationStatus,
            FeedbackRating: null,
            FeedbackComment: null,
            report.ClosedAt,
            report.ClosureSummary,
            report.ClosureApprovalMode,
            DeserializeTaggedColleagues(report.TaggedColleaguesJson),
            report.CaptureSource,
            report.VisibilityScope,
            ReportService.ToInvolvedAgencies(report.VisibilityScope),
            Enum.IsDefined(report.InvestigationStatus) ? report.InvestigationStatus : InvestigationStatus.Unspecified,
            report.InvestigationStatusUpdatedAt,
            activeUnits);
    }

    private static (bool AiAutoApproved, string AiVerificationStatus) ExtractAiApprovalMetadata(Report report)
    {
        if (!string.IsNullOrWhiteSpace(report.AiAnalysisJson))
        {
            try
            {
                using var doc = JsonDocument.Parse(report.AiAnalysisJson);
                JsonElement root = doc.RootElement;
                bool approved = root.TryGetProperty("autoApprovedByAi", out JsonElement appProp) &&
                                appProp.ValueKind is JsonValueKind.True or JsonValueKind.False &&
                                appProp.GetBoolean();
                string status = root.TryGetProperty("verificationStatus", out JsonElement statusProp) &&
                                statusProp.ValueKind == JsonValueKind.String &&
                                !string.IsNullOrWhiteSpace(statusProp.GetString())
                    ? statusProp.GetString()!
                    : (approved ? ClaudeIncidentAutoApprovalStrategy.StatusAutoApproved : "AWAITING_MANUAL_REVIEW");
                return (approved, status);
            }
            catch (JsonException)
            {
                // Ignore malformed historical JSON and fall back cleanly.
            }
        }

        return (false, "AWAITING_MANUAL_REVIEW");
    }

    private static List<TaggedColleagueDto>? DeserializeTaggedColleagues(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;

        try
        {
            return JsonSerializer.Deserialize<List<TaggedColleagueDto>>(json);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string Truncate(string value, int maxLength) =>
        value.Length > maxLength ? value[..maxLength] : value;

    private static string? TruncateOptional(string? value, int maxLength) =>
        string.IsNullOrWhiteSpace(value)
            ? null
            : (value.Length > maxLength ? value[..maxLength] : value);
}
