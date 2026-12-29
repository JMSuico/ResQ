// [Layer: Backend/Services/Implementations]
// Responsibility: Implements PostgreSQL/EF Core persistence and audit logging for inter-agency dispatch requests using Universal Lambdas (=>).
// Zero emojis.

using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class DispatchRequestService(
    AppDbContext db,
    IAuditLogRepository auditRepo,
    IUserRepository? userRepo = null,
    IReportRepository? reportRepo = null,
    IDutyUnitRepository? unitRepo = null,
    ITacticalRealtimePublisher? realtimePublisher = null,
    IDispatchDeclinePolicyStrategy? declinePolicy = null) : IDispatchRequestService
{
    private readonly IDispatchDeclinePolicyStrategy _declinePolicy = declinePolicy ?? new DispatchDeclinePolicyStrategy();
    private static readonly HashSet<string> AllowedStatuses = new(StringComparer.OrdinalIgnoreCase)
    {
        "PENDING",
        "APPROVED",
        "DECLINED",
        "CANCELLED",
        "CANCELED",
        "ACCEPTED",
        "DISPATCHED",
        "DEPLOY",
        "TO BE DEPLOYED",
        "RESPONDED",
        "CLOSED"
    };

    public async Task<List<DispatchRequestResponse>> GetAllAsync(CancellationToken ct = default) =>
        (await db.DispatchRequests
            .AsNoTracking()
            .OrderByDescending(d => d.CreatedAtUtc)
            .ToListAsync(ct))
            .Select(MapToResponse)
            .ToList();

    public async Task<List<DispatchRequestResponse>> GetVisibleForCallerAsync(
        UserRole callerRole,
        string? callerUnit,
        CancellationToken ct = default)
    {
        List<DispatchRequestResponse> all = await GetAllAsync(ct);
        if (callerRole != UserRole.Responder)
            return all;

        string normalizedCallerUnit = NormalizeDispatchUnit(callerUnit, null, null, string.Empty);
        if (string.IsNullOrEmpty(normalizedCallerUnit) || string.Equals(normalizedCallerUnit, "NONE", StringComparison.Ordinal))
            return [];

        Dictionary<Guid, ResponderUnitType>? unitAgencies = null;
        if (all.Any(d => d.AllocatedUnitId.HasValue && d.AllocatedUnitId.Value != Guid.Empty))
        {
            List<DutyUnit> units = unitRepo is not null
                ? await unitRepo.GetAllAsync(ct)
                : await db.DutyUnits.AsNoTracking().ToListAsync(ct);
            unitAgencies = units.ToDictionary(u => u.Id, u => u.Agency);
        }

        return all
            .Where(d => MatchesCallerAgency(d, normalizedCallerUnit, unitAgencies))
            .ToList();
    }

    private static bool MatchesCallerAgency(
        DispatchRequestResponse item,
        string normalizedCallerUnit,
        IReadOnlyDictionary<Guid, ResponderUnitType>? unitAgencies)
    {
        if (MatchesAgencyText(item.TargetUnit, normalizedCallerUnit) ||
            MatchesAgencyText(item.OriginUnit, normalizedCallerUnit))
        {
            return true;
        }

        if (item.AllocatedUnitId is { } unitId &&
            unitId != Guid.Empty &&
            unitAgencies is not null &&
            unitAgencies.TryGetValue(unitId, out ResponderUnitType agency) &&
            TryMapCanonicalUnit(agency.ToString(), out string agencyToken))
        {
            return string.Equals(agencyToken, normalizedCallerUnit, StringComparison.Ordinal);
        }

        return false;
    }

    private static bool MatchesAgencyText(string? rawUnit, string normalizedCallerUnit)
    {
        if (string.IsNullOrWhiteSpace(rawUnit) || string.IsNullOrEmpty(normalizedCallerUnit))
            return false;

        string sanitized = InputSanitizer.Sanitize(rawUnit);
        return TryMapCanonicalUnit(sanitized, out string mapped)
            ? string.Equals(mapped, normalizedCallerUnit, StringComparison.Ordinal)
            : string.Equals(sanitized.ToUpperInvariant(), normalizedCallerUnit, StringComparison.Ordinal);
    }

    public async Task<DispatchRequestResponse> CreateAsync(
        CreateDispatchRequest request,
        Guid? actorUserId,
        string? actorName,
        string? ipAddress,
        CancellationToken ct = default)
    {
        DateTime now = DateTime.UtcNow;
        Guid effectiveUserId = actorUserId.HasValue && actorUserId.Value != Guid.Empty ? actorUserId.Value : Guid.Empty;
        string resolvedRequesterName = await ResolveActorDisplayNameAsync(effectiveUserId, request.RequestedByName ?? actorName, ct);

        string requestCode = Truncate(
            InputSanitizer.Sanitize(!string.IsNullOrWhiteSpace(request.RequestCode)
                ? request.RequestCode
                : $"DSP-{now:yyyyMMdd}-{Guid.NewGuid().ToString("N")[..6].ToUpperInvariant()}"),
            50);

        if (await db.DispatchRequests.AnyAsync(d => d.RequestCode == requestCode, ct))
        {
            string suffix = $"-{Guid.NewGuid().ToString("N")[..4].ToUpperInvariant()}";
            requestCode = Truncate(requestCode, 50 - suffix.Length) + suffix;
        }

        string initialStatus = !string.IsNullOrWhiteSpace(request.Status)
            && AllowedStatuses.Contains(request.Status.Trim())
                ? request.Status.Trim().ToUpperInvariant()
                : "PENDING";

        Guid? effectiveAllocatedUnitId = request.AllocatedUnitId is { } rawUnitId && rawUnitId != Guid.Empty
            ? rawUnitId
            : null;
        if (effectiveAllocatedUnitId.HasValue)
        {
            DutyUnit? requestedUnit = await LoadDutyUnitByIdAsync(effectiveAllocatedUnitId.Value, ct);
            if (requestedUnit is not null)
            {
                if (requestedUnit.Status == DutyStatus.OffDuty)
                {
                    throw new ArgumentException(
                        "Selected duty unit is currently OffDuty and cannot be dispatched.",
                        nameof(request));
                }

                if (!IsDeployableFieldAgency(requestedUnit.Agency))
                {
                    effectiveAllocatedUnitId = null;
                }
            }
        }

        string direction = Truncate(InputSanitizer.Sanitize(string.IsNullOrWhiteSpace(request.Direction) ? "MEDIC_REQUEST" : request.Direction), 40);
        if (string.Equals(direction, "ADMIN_ORDER", StringComparison.OrdinalIgnoreCase) &&
            request.IncidentId is { } existingIncidentId &&
            existingIncidentId != Guid.Empty &&
            effectiveAllocatedUnitId is { } existingUnitId &&
            existingUnitId != Guid.Empty)
        {
            DispatchRequestRecord? existingRecord = (await db.DispatchRequests
                .Where(d => d.IncidentId == existingIncidentId && d.AllocatedUnitId == existingUnitId)
                .OrderBy(d => d.CreatedAtUtc)
                .ToListAsync(ct))
                .FirstOrDefault(d =>
                    string.Equals(d.Direction, "ADMIN_ORDER", StringComparison.OrdinalIgnoreCase) &&
                    !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status));

            if (existingRecord is not null)
            {
                await EnsureAdminOrderUnitDispatchedAndReportVisibleAsync(existingIncidentId, existingUnitId, existingRecord.TargetUnit, ct);
                return MapToResponse(existingRecord);
            }
        }

        string? category = TruncateOptional(InputSanitizer.Sanitize(request.Category), 64);
        string originUnit = NormalizeDispatchUnit(request.OriginUnit, null, direction, "RHU");
        string targetUnit = NormalizeDispatchUnit(
            request.TargetUnit,
            category,
            direction,
            string.Equals(originUnit, "LDRRMO", StringComparison.Ordinal) ? "RHU" : "LDRRMO");

        string sanitizedLocationLabel = InputSanitizer.Sanitize(request.LocationLabel);
        double resolvedLatitude;
        double resolvedLongitude;
        if (!OpenLocationCodeHelper.TryResolveCoordinates(
                request.Latitude,
                request.Longitude,
                sanitizedLocationLabel,
                out resolvedLatitude,
                out resolvedLongitude))
        {
            if (request.IncidentId is { } sourceIncidentId && sourceIncidentId != Guid.Empty && reportRepo is not null)
            {
                Report? linkedReport = await reportRepo.GetByIdAsync(sourceIncidentId, ct);
                if (linkedReport is not null &&
                    OpenLocationCodeHelper.IsValidWgs84Coordinate(
                        linkedReport.CurrentLatitude ?? linkedReport.Latitude,
                        linkedReport.CurrentLongitude ?? linkedReport.Longitude))
                {
                    resolvedLatitude = linkedReport.CurrentLatitude ?? linkedReport.Latitude;
                    resolvedLongitude = linkedReport.CurrentLongitude ?? linkedReport.Longitude;
                }
                else
                {
                    resolvedLatitude = OpenLocationCodeHelper.KatipunanReferenceLatitude;
                    resolvedLongitude = OpenLocationCodeHelper.KatipunanReferenceLongitude;
                }
            }
            else
            {
                resolvedLatitude = OpenLocationCodeHelper.KatipunanReferenceLatitude;
                resolvedLongitude = OpenLocationCodeHelper.KatipunanReferenceLongitude;
            }
        }

        string resolvedLocationLabel = OpenLocationCodeHelper.FormatWithPlusCode(
            resolvedLatitude,
            resolvedLongitude,
            string.IsNullOrWhiteSpace(sanitizedLocationLabel)
                ? "Katipunan, Zamboanga del Norte (7109)"
                : sanitizedLocationLabel);

        int responderCount = Math.Clamp(request.RequestedResponderCount, 1, 50);

        var record = new DispatchRequestRecord
        {
            RequestCode = requestCode,
            Direction = direction,
            TargetUnit = targetUnit,
            OriginUnit = originUnit,
            Title = Truncate(InputSanitizer.Sanitize(string.IsNullOrWhiteSpace(request.Title) ? "Inter-Agency Dispatch Request" : request.Title), 200),
            Description = Truncate(InputSanitizer.Sanitize(request.Description ?? string.Empty), 2000),
            Severity = Truncate(InputSanitizer.Sanitize(string.IsNullOrWhiteSpace(request.Severity) ? "High" : request.Severity), 32),
            Status = Truncate(initialStatus, 32),
            LocationLabel = Truncate(resolvedLocationLabel, 255),
            Latitude = resolvedLatitude,
            Longitude = resolvedLongitude,
            IpAddress = TruncateOptional(InputSanitizer.Sanitize(request.IpAddress ?? ipAddress), 64),
            RequestedByUserId = effectiveUserId == Guid.Empty ? null : effectiveUserId,
            RequestedByName = Truncate(resolvedRequesterName, 150),
            IncidentId = request.IncidentId,
            Category = category,
            EvidenceUrl = TruncateOptional(InputSanitizer.Sanitize(request.EvidenceUrl), 500),
            AllocatedUnitId = effectiveAllocatedUnitId,
            RequestedResponderCount = responderCount,
            CreatedAtUtc = now,
            UpdatedAtUtc = now
        };

        await db.DispatchRequests.AddAsync(record, ct);
        await db.SaveChangesAsync(ct);

        if (string.Equals(direction, "ADMIN_ORDER", StringComparison.OrdinalIgnoreCase) &&
            record.IncidentId is { } linkedIncidentId &&
            linkedIncidentId != Guid.Empty)
        {
            await EnsureAdminOrderUnitDispatchedAndReportVisibleAsync(linkedIncidentId, record.AllocatedUnitId, record.TargetUnit, ct);
        }

        await AppendAuditLogAsync(
            effectiveUserId == Guid.Empty ? null : effectiveUserId,
            "DISPATCH_REQUEST_CREATED",
            $"Code: {record.RequestCode}, Direction: {record.Direction}, Origin: {record.OriginUnit}, Target: {record.TargetUnit}, Responders: {responderCount}, Title: {record.Title}",
            ct);

        DispatchRequestResponse response = MapToResponse(record);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishDispatchOrderChangedAsync(response, ct);
        }

        return response;
    }

    public async Task<DispatchRequestResponse?> GetByIdOrCodeAsync(string idOrCode, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(idOrCode))
            return null;

        string trimmedKey = idOrCode.Trim();
        DispatchRequestRecord? record = Guid.TryParse(trimmedKey, out Guid parsedId)
            ? await db.DispatchRequests.AsNoTracking().FirstOrDefaultAsync(d => d.Id == parsedId || d.RequestCode == trimmedKey, ct)
            : await db.DispatchRequests.AsNoTracking().FirstOrDefaultAsync(d => d.RequestCode.ToUpper() == trimmedKey.ToUpperInvariant(), ct);

        return record is null ? null : MapToResponse(record);
    }

    public Task<(bool Success, string? Error, bool NotFound, DispatchRequestResponse? Record)> UpdateStatusAsync(
        string idOrCode,
        UpdateDispatchStatusRequest request,
        Guid? actorUserId,
        string? actorName,
        CancellationToken ct = default) =>
        UpdateStatusAsync(idOrCode, request, actorUserId, actorName, callerUnit: null, ct);

    public async Task<(bool Success, string? Error, bool NotFound, DispatchRequestResponse? Record)> UpdateStatusAsync(
        string idOrCode,
        UpdateDispatchStatusRequest request,
        Guid? actorUserId,
        string? actorName,
        string? callerUnit,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(idOrCode))
            return (false, "Dispatch request identifier is required.", false, null);

        string normalizedStatus = request.Status?.Trim().ToUpperInvariant() ?? string.Empty;
        if (!AllowedStatuses.Contains(normalizedStatus))
            return (false, "Invalid dispatch status. Expected APPROVED, DECLINED, ACCEPTED, or DISPATCHED.", false, null);

        string trimmedKey = idOrCode.Trim();
        DispatchRequestRecord? record = Guid.TryParse(trimmedKey, out Guid parsedId)
            ? await db.DispatchRequests.FirstOrDefaultAsync(d => d.Id == parsedId || d.RequestCode == trimmedKey, ct)
            : await db.DispatchRequests.FirstOrDefaultAsync(d => d.RequestCode.ToUpper() == trimmedKey.ToUpperInvariant(), ct);

        if (record is null)
            return (false, "Dispatch request not found.", true, null);

        if (DispatchAllocationHelper.IsTerminalDispatchStatus(record.Status))
        {
            throw new InvalidOperationException(
                $"Dispatch request '{record.RequestCode}' is already in terminal status '{record.Status}' and cannot be modified.");
        }

        if (record.IncidentId.HasValue &&
            normalizedStatus is "DEPLOY" or "ACCEPTED" or "APPROVED" or "DISPATCHED" or "TO BE DEPLOYED")
        {
            Report? linkedReport = reportRepo is not null
                ? await reportRepo.GetByIdAsync(record.IncidentId.Value, ct)
                : await db.Reports.AsNoTracking().FirstOrDefaultAsync(r => r.Id == record.IncidentId.Value, ct);

            if (linkedReport is not null &&
                linkedReport.Status is ReportStatus.Closed or ReportStatus.Resolved or ReportStatus.Rejected)
            {
                return (false, $"Cannot set dispatch request to '{normalizedStatus}' because the linked report is already {linkedReport.Status}.", false, null);
            }
        }

        Guid effectiveUserId = actorUserId.HasValue && actorUserId.Value != Guid.Empty ? actorUserId.Value : Guid.Empty;
        string responderName = await ResolveActorDisplayNameAsync(effectiveUserId, request.RespondedByName ?? actorName, ct);

        if (normalizedStatus == "DECLINED")
        {
            string? resolvedCallerUnit = !string.IsNullOrWhiteSpace(callerUnit)
                ? callerUnit
                : await ResolveActorUnitAsync(effectiveUserId, ct);
            string? rawReason = !string.IsNullOrWhiteSpace(request.DeclineReason)
                ? request.DeclineReason
                : request.Notes;
            DispatchAgencyApplicabilityResult applicability = _declinePolicy.EvaluateApplicability(
                resolvedCallerUnit,
                record.TargetUnit,
                record.Category);
            string sanitizedReason = _declinePolicy.ValidateAndSanitizeReason(
                rawReason,
                request.IsAutoDeclined,
                applicability);

            DateTime declinedAtUtc = DateTime.UtcNow;
            record.Status = Truncate(normalizedStatus, 32);
            record.RespondedByName = Truncate(responderName, 150);
            record.DeclineReason = Truncate(sanitizedReason, 500);
            record.DeclinedAtUtc = declinedAtUtc;
            record.IsAutoDeclined = request.IsAutoDeclined;
            record.UpdatedAtUtc = declinedAtUtc;
        }
        else
        {
            record.Status = Truncate(normalizedStatus, 32);
            record.RespondedByName = Truncate(responderName, 150);
            if (!string.IsNullOrWhiteSpace(request.Notes))
            {
                record.Description = Truncate(InputSanitizer.Sanitize(request.Notes), 2000);
            }
            record.UpdatedAtUtc = DateTime.UtcNow;
        }

        await db.SaveChangesAsync(ct);

        await SyncLinkedIncidentAndUnitAsync(record, normalizedStatus, ct);

        string auditPayload = JsonSerializer.Serialize(new
        {
            Code = record.RequestCode,
            Id = record.Id,
            Status = record.Status,
            RespondedBy = record.RespondedByName,
            DeclineReason = record.DeclineReason,
            DeclinedAtUtc = record.DeclinedAtUtc,
            IsAutoDeclined = record.IsAutoDeclined
        });

        await AppendAuditLogAsync(
            effectiveUserId == Guid.Empty ? null : effectiveUserId,
            "DISPATCH_REQUEST_STATUS_UPDATED",
            auditPayload,
            ct);

        DispatchRequestResponse response = MapToResponse(record);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishDispatchOrderChangedAsync(response, ct);
        }

        return (true, null, false, response);
    }

    private async Task<string?> ResolveActorUnitAsync(Guid actorUserId, CancellationToken ct)
    {
        if (actorUserId == Guid.Empty)
            return null;

        User? user = userRepo is not null
            ? await userRepo.GetByIdAsync(actorUserId, ct)
            : await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == actorUserId, ct);

        return user is not null && user.Unit != ResponderUnitType.None
            ? user.Unit.ToString()
            : null;
    }

    private async Task<string> ResolveActorDisplayNameAsync(Guid actorUserId, string? fallbackName, CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(fallbackName))
            return InputSanitizer.Sanitize(fallbackName);

        if (actorUserId != Guid.Empty && userRepo is not null)
        {
            var user = await userRepo.GetByIdAsync(actorUserId, ct);
            if (!string.IsNullOrWhiteSpace(user?.FullName))
                return user.FullName;
        }

        return "Operational Command";
    }

    private async Task AppendAuditLogAsync(Guid? actorUserId, string action, string payload, CancellationToken ct)
    {
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string newHash = AuditHelper.ComputeChainedHash(prevHash, now, actorUserId ?? Guid.Empty, action, payload);

        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = actorUserId,
            Action = action,
            TargetEntity = nameof(DispatchRequestRecord),
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);
    }

    private static DispatchRequestResponse MapToResponse(DispatchRequestRecord d) =>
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

    private async Task SyncLinkedIncidentAndUnitAsync(DispatchRequestRecord record, string normalizedStatus, CancellationToken ct)
    {
        if (!record.IncidentId.HasValue)
            return;

        Report? linkedReport = reportRepo is not null
            ? await reportRepo.GetByIdAsync(record.IncidentId.Value, ct)
            : await db.Reports.Include(r => r.AllocatedUnit).FirstOrDefaultAsync(r => r.Id == record.IncidentId.Value, ct);

        if (linkedReport is null)
            return;

        if (normalizedStatus is "DEPLOY" or "APPROVED" or "ACCEPTED" or "DISPATCHED")
        {
            bool changed = false;
            ResponderVisibilityScope baseVisibilityScope = ReportRepository.ResolveEffectiveVisibilityScope(linkedReport);

            if (linkedReport.Status is ReportStatus.Reported or ReportStatus.Verified)
            {
                linkedReport.Status = ReportStatus.Allocated;
                linkedReport.VerifiedAt ??= DateTime.UtcNow;
                linkedReport.RequiresManualVerification = false;
                changed = true;
            }

            DutyUnit? unit = await ResolveDispatchUnitAsync(record, linkedReport, ct);
            ResponderAgencyMask agencyMaskToMerge = ParseAgencyMaskFromTargetUnit(record.TargetUnit);

            if (unit is not null &&
                unit.Status != DutyStatus.OffDuty &&
                IsDeployableFieldAgency(unit.Agency))
            {
                if (!linkedReport.AllocatedUnitId.HasValue)
                {
                    linkedReport.AllocatedUnitId = unit.Id;
                    linkedReport.AllocatedUnitCode = unit.UnitCode;
                    changed = true;
                }

                if (!record.AllocatedUnitId.HasValue)
                {
                    record.AllocatedUnitId = unit.Id;
                    await db.SaveChangesAsync(ct);
                }

                await SetDutyUnitStatusAsync(unit.Id, DutyStatus.Dispatched, ct);

                ResponderUnitType effectiveAgency = unit.Agency == ResponderUnitType.Security ? ResponderUnitType.PNP : unit.Agency;
                agencyMaskToMerge |= DispatchAllocationHelper.MapUnitTypeToAgencyMask(effectiveAgency);
            }

            if (agencyMaskToMerge != ResponderAgencyMask.None)
            {
                ResponderVisibilityScope updatedScope = MergeAgencyMaskIntoVisibilityScope(baseVisibilityScope, agencyMaskToMerge);
                if (updatedScope != linkedReport.VisibilityScope)
                {
                    linkedReport.VisibilityScope = updatedScope;
                    changed = true;
                }
            }

            if (changed)
                await SaveLinkedReportAsync(linkedReport, ct);
        }
        else if (normalizedStatus == "RESPONDED")
        {
            if (linkedReport.Status is not (ReportStatus.Resolved or ReportStatus.Closed or ReportStatus.Rejected))
            {
                linkedReport.Status = ReportStatus.Responded;
                linkedReport.ResolvedAt = null;
                await SaveLinkedReportAsync(linkedReport, ct);
            }
        }
        else if (normalizedStatus == "CLOSED")
        {
            if (linkedReport.Status != ReportStatus.Rejected)
            {
                DateTime closedNow = DateTime.UtcNow;
                linkedReport.Status = ReportStatus.Closed;
                linkedReport.ResolvedAt ??= closedNow;
                linkedReport.ClosedAt ??= closedNow;
                linkedReport.ClosureApprovalMode ??= "DISPATCH_CLOSED";

                List<DispatchRequestRecord> reportDispatches = await db.DispatchRequests
                    .Where(d => d.IncidentId == linkedReport.Id)
                    .ToListAsync(ct);

                HashSet<Guid> unitsToRelease = [];
                if (record.AllocatedUnitId is { } recordUnitId && recordUnitId != Guid.Empty)
                    unitsToRelease.Add(recordUnitId);
                if (linkedReport.AllocatedUnitId is { } reportUnitId && reportUnitId != Guid.Empty)
                    unitsToRelease.Add(reportUnitId);

                bool dispatchesClosed = false;
                foreach (DispatchRequestRecord dispatch in reportDispatches)
                {
                    if (dispatch.AllocatedUnitId is { } dispatchUnitId && dispatchUnitId != Guid.Empty)
                        unitsToRelease.Add(dispatchUnitId);

                    if (!DispatchAllocationHelper.IsTerminalDispatchStatus(dispatch.Status))
                    {
                        dispatch.Status = "CLOSED";
                        dispatch.UpdatedAtUtc = closedNow;
                        dispatchesClosed = true;
                    }
                }

                if (dispatchesClosed)
                    await db.SaveChangesAsync(ct);

                await SaveLinkedReportAsync(linkedReport, ct);

                foreach (Guid unitId in unitsToRelease)
                {
                    if (!await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, unitId, linkedReport.Id, ct))
                    {
                        await ReleaseDutyUnitIfDispatchedAsync(unitId, ct);
                    }
                }
            }
        }
        else if (normalizedStatus is "DECLINED" or "CANCELLED" or "CANCELED")
        {
            Guid? declinedUnitId = ResolveDeclinedOrCancelledUnitId(record, linkedReport);

            List<DispatchRequestRecord> remainingActiveDispatches = (await db.DispatchRequests
                .Where(d => d.IncidentId == linkedReport.Id && d.Id != record.Id)
                .OrderBy(d => d.CreatedAtUtc)
                .ToListAsync(ct))
                .Where(d => !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status))
                .ToList();

            List<DispatchRequestRecord> remainingUnitDispatches = remainingActiveDispatches
                .Where(d => d.AllocatedUnitId.HasValue && d.AllocatedUnitId.Value != Guid.Empty)
                .ToList();

            bool reportChanged = false;
            HashSet<Guid> remainingUnitIds = remainingUnitDispatches
                .Select(d => d.AllocatedUnitId!.Value)
                .ToHashSet();

            Dictionary<Guid, DutyUnit> remainingUnitsById = remainingUnitIds.Count > 0
                ? await LoadDutyUnitsMapAsync(remainingUnitIds, ct)
                : new Dictionary<Guid, DutyUnit>();

            if (remainingUnitDispatches.Count >= 1)
            {
                if (linkedReport.AllocatedUnitId == declinedUnitId || !linkedReport.AllocatedUnitId.HasValue)
                {
                    DispatchRequestRecord nextDispatch = remainingUnitDispatches[0];
                    Guid nextUnitId = nextDispatch.AllocatedUnitId!.Value;
                    DutyUnit? nextUnit = remainingUnitsById.TryGetValue(nextUnitId, out DutyUnit? foundNext)
                        ? foundNext
                        : await LoadDutyUnitByIdAsync(nextUnitId, ct);

                    linkedReport.AllocatedUnitId = nextUnitId;
                    linkedReport.AllocatedUnitCode = nextUnit?.UnitCode ?? nextDispatch.TargetUnit;
                    reportChanged = true;
                }

                ResponderVisibilityScope recomputedScope = ComputeVisibilityScopeFromRemaining(
                    remainingUnitDispatches,
                    remainingUnitsById,
                    linkedReport,
                    declinedUnitId);

                if (recomputedScope != linkedReport.VisibilityScope)
                {
                    linkedReport.VisibilityScope = recomputedScope;
                    reportChanged = true;
                }
            }
            else if (declinedUnitId.HasValue && linkedReport.AllocatedUnitId == declinedUnitId.Value)
            {
                linkedReport.AllocatedUnitId = null;
                linkedReport.AllocatedUnitCode = null;
                linkedReport.AllocatedUnit = null;
                if (linkedReport.Status is ReportStatus.Allocated or ReportStatus.EnRoute or ReportStatus.OnScene or ReportStatus.InProgress or ReportStatus.Responded)
                {
                    linkedReport.Status = linkedReport.VerifiedAt.HasValue ? ReportStatus.Verified : ReportStatus.Reported;
                    linkedReport.ResolvedAt = null;
                }
                linkedReport.VisibilityScope = ResponderVisibilityScope.UnassignedOrAdminOnly;
                reportChanged = true;
            }
            else if (linkedReport.AllocatedUnitId.HasValue && linkedReport.AllocatedUnitId != declinedUnitId)
            {
                ResponderVisibilityScope recomputedScope = ComputeVisibilityScopeFromRemaining(
                    remainingUnitDispatches,
                    remainingUnitsById,
                    linkedReport,
                    declinedUnitId);

                if (recomputedScope != linkedReport.VisibilityScope)
                {
                    linkedReport.VisibilityScope = recomputedScope;
                    reportChanged = true;
                }
            }

            if (reportChanged)
                await SaveLinkedReportAsync(linkedReport, ct);

            if (declinedUnitId.HasValue &&
                !remainingUnitIds.Contains(declinedUnitId.Value) &&
                linkedReport.AllocatedUnitId != declinedUnitId.Value &&
                !await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, declinedUnitId.Value, linkedReport.Id, ct))
            {
                await ReleaseDutyUnitIfDispatchedAsync(declinedUnitId.Value, ct);
            }
        }
    }

    private async Task EnsureAdminOrderUnitDispatchedAndReportVisibleAsync(
        Guid incidentId,
        Guid? allocatedUnitId,
        string? targetUnit,
        CancellationToken ct)
    {
        DutyUnit? unit = allocatedUnitId is { } uid && uid != Guid.Empty
            ? await LoadDutyUnitByIdAsync(uid, ct)
            : null;

        ResponderAgencyMask agencyMaskToMerge = ParseAgencyMaskFromTargetUnit(targetUnit);

        if (unit is not null &&
            unit.Status != DutyStatus.OffDuty &&
            IsDeployableFieldAgency(unit.Agency))
        {
            if (unit.Status != DutyStatus.Dispatched)
                await SetDutyUnitStatusAsync(unit.Id, DutyStatus.Dispatched, ct);

            ResponderUnitType effectiveAgency = unit.Agency == ResponderUnitType.Security ? ResponderUnitType.PNP : unit.Agency;
            agencyMaskToMerge |= DispatchAllocationHelper.MapUnitTypeToAgencyMask(effectiveAgency);
        }

        if (agencyMaskToMerge == ResponderAgencyMask.None)
            return;

        Report? linkedReport = reportRepo is not null
            ? await reportRepo.GetByIdAsync(incidentId, ct)
            : await db.Reports.Include(r => r.AllocatedUnit).FirstOrDefaultAsync(r => r.Id == incidentId, ct);

        if (linkedReport is null)
            return;

        ResponderVisibilityScope baseScope = ReportRepository.ResolveEffectiveVisibilityScope(linkedReport);
        ResponderVisibilityScope updatedScope = MergeAgencyMaskIntoVisibilityScope(baseScope, agencyMaskToMerge);
        if (updatedScope != linkedReport.VisibilityScope)
        {
            linkedReport.VisibilityScope = updatedScope;
            await SaveLinkedReportAsync(linkedReport, ct);
        }
    }

    private async Task<DutyUnit?> ResolveDispatchUnitAsync(DispatchRequestRecord record, Report linkedReport, CancellationToken ct)
    {
        if (record.AllocatedUnitId.HasValue)
        {
            DutyUnit? allocated = await LoadDutyUnitByIdAsync(record.AllocatedUnitId.Value, ct);
            return allocated is not null && IsDeployableFieldAgency(allocated.Agency) ? allocated : null;
        }

        if (!linkedReport.AllocatedUnitId.HasValue)
            return await ResolvePreferredActiveUnitAsync(record.TargetUnit, ct);

        if (UnitMatchesTarget(linkedReport.AllocatedUnitCode, linkedReport.AllocatedUnit?.Agency, record.TargetUnit))
        {
            DutyUnit? reportUnit = await LoadDutyUnitByIdAsync(linkedReport.AllocatedUnitId.Value, ct);
            if (reportUnit is not null && IsDeployableFieldAgency(reportUnit.Agency))
                return reportUnit;
        }

        return await ResolvePreferredActiveUnitAsync(record.TargetUnit, ct);
    }

    private async Task<DutyUnit?> LoadDutyUnitByIdAsync(Guid unitId, CancellationToken ct) =>
        unitRepo is not null
            ? await unitRepo.GetByIdAsync(unitId, ct)
            : await db.DutyUnits.FirstOrDefaultAsync(u => u.Id == unitId, ct);

    private async Task<Dictionary<Guid, DutyUnit>> LoadDutyUnitsMapAsync(HashSet<Guid> unitIds, CancellationToken ct)
    {
        if (unitRepo is not null)
        {
            List<DutyUnit> allUnits = await unitRepo.GetAllAsync(ct);
            return allUnits
                .Where(u => unitIds.Contains(u.Id))
                .ToDictionary(u => u.Id);
        }

        return await db.DutyUnits
            .AsNoTracking()
            .Where(u => unitIds.Contains(u.Id))
            .ToDictionaryAsync(u => u.Id, ct);
    }

    private async Task ReleaseDutyUnitIfDispatchedAsync(Guid unitId, CancellationToken ct)
    {
        DutyUnit? unit = await LoadDutyUnitByIdAsync(unitId, ct);
        if (unit is not null && unit.Status == DutyStatus.Dispatched)
            await SetDutyUnitStatusAsync(unitId, DutyStatus.OnDuty, ct);
    }

    private static Guid? ResolveDeclinedOrCancelledUnitId(DispatchRequestRecord record, Report linkedReport)
    {
        if (record.AllocatedUnitId is { } recordUnitId && recordUnitId != Guid.Empty)
            return recordUnitId;

        if (linkedReport.AllocatedUnitId is { } reportUnitId &&
            reportUnitId != Guid.Empty &&
            UnitMatchesTarget(linkedReport.AllocatedUnitCode, linkedReport.AllocatedUnit?.Agency, record.TargetUnit))
        {
            return reportUnitId;
        }

        return null;
    }

    private static bool IsDeployableFieldAgency(ResponderUnitType agency) =>
        agency is ResponderUnitType.RHU or ResponderUnitType.FIRE or ResponderUnitType.PNP or ResponderUnitType.Security;

    private static ResponderVisibilityScope MergeAgencyMaskIntoVisibilityScope(
        ResponderVisibilityScope baseScope,
        ResponderAgencyMask agencyMask) =>
        (ResponderVisibilityScope)(((int)baseScope | (int)agencyMask) & (int)ResponderAgencyMask.All);

    private static ResponderAgencyMask ParseAgencyMaskFromTargetUnit(string? targetUnit)
    {
        if (string.IsNullOrWhiteSpace(targetUnit))
            return ResponderAgencyMask.None;

        ResponderAgencyMask mask = ReportRepository.ParseExplicitAgencyTokens(targetUnit);
        if (mask != ResponderAgencyMask.None)
            return mask;

        string upper = targetUnit.Trim().ToUpperInvariant();
        if (upper.Contains("RHU", StringComparison.Ordinal) ||
            upper.Contains("MEDIC", StringComparison.Ordinal) ||
            upper.Contains("EMS", StringComparison.Ordinal) ||
            upper.Contains("HEALTH", StringComparison.Ordinal))
        {
            mask |= ResponderAgencyMask.Medic;
        }
        if (upper.Contains("FIRE", StringComparison.Ordinal) ||
            upper.Contains("BFP", StringComparison.Ordinal))
        {
            mask |= ResponderAgencyMask.Fire;
        }
        if (upper.Contains("PNP", StringComparison.Ordinal) ||
            upper.Contains("POLICE", StringComparison.Ordinal) ||
            upper.Contains("SECURITY", StringComparison.Ordinal))
        {
            mask |= ResponderAgencyMask.Pnp;
        }

        return mask;
    }

    private static ResponderVisibilityScope ComputeVisibilityScopeFromRemaining(
        IReadOnlyList<DispatchRequestRecord> remainingUnitDispatches,
        IReadOnlyDictionary<Guid, DutyUnit> remainingUnitsById,
        Report linkedReport,
        Guid? excludedUnitId)
    {
        ResponderAgencyMask mask = ResponderAgencyMask.None;

        foreach (DispatchRequestRecord dispatch in remainingUnitDispatches)
        {
            if (dispatch.AllocatedUnitId is not { } unitId || unitId == Guid.Empty)
                continue;

            if (remainingUnitsById.TryGetValue(unitId, out DutyUnit? unit))
            {
                ResponderUnitType effectiveAgency = unit.Agency == ResponderUnitType.Security ? ResponderUnitType.PNP : unit.Agency;
                mask |= DispatchAllocationHelper.MapUnitTypeToAgencyMask(effectiveAgency);
            }
            else if (TryMapCanonicalUnit(dispatch.TargetUnit, out string canonical))
            {
                mask |= canonical switch
                {
                    "RHU" => ResponderAgencyMask.Medic,
                    "FIRE" => ResponderAgencyMask.Fire,
                    "PNP" => ResponderAgencyMask.Pnp,
                    _ => ResponderAgencyMask.None
                };
            }
        }

        if (linkedReport.AllocatedUnitId is { } primaryId &&
            primaryId != Guid.Empty &&
            primaryId != excludedUnitId)
        {
            if (remainingUnitsById.TryGetValue(primaryId, out DutyUnit? primaryUnit))
            {
                ResponderUnitType effectiveAgency = primaryUnit.Agency == ResponderUnitType.Security ? ResponderUnitType.PNP : primaryUnit.Agency;
                mask |= DispatchAllocationHelper.MapUnitTypeToAgencyMask(effectiveAgency);
            }
            else if (linkedReport.AllocatedUnit is not null)
            {
                ResponderUnitType effectiveAgency = linkedReport.AllocatedUnit.Agency == ResponderUnitType.Security
                    ? ResponderUnitType.PNP
                    : linkedReport.AllocatedUnit.Agency;
                mask |= DispatchAllocationHelper.MapUnitTypeToAgencyMask(effectiveAgency);
            }
            else if (!string.IsNullOrWhiteSpace(linkedReport.AllocatedUnitCode) &&
                     TryMapCanonicalUnit(linkedReport.AllocatedUnitCode, out string primaryCanonical))
            {
                mask |= primaryCanonical switch
                {
                    "RHU" => ResponderAgencyMask.Medic,
                    "FIRE" => ResponderAgencyMask.Fire,
                    "PNP" => ResponderAgencyMask.Pnp,
                    _ => ResponderAgencyMask.None
                };
            }
        }

        return (ResponderVisibilityScope)(int)(mask & ResponderAgencyMask.All);
    }

    private async Task<DutyUnit?> ResolvePreferredActiveUnitAsync(string targetUnit, CancellationToken ct)
    {
        List<DutyUnit> units = (unitRepo is not null
            ? await unitRepo.GetAllAsync(ct)
            : await db.DutyUnits.ToListAsync(ct))
            .Where(u => u.Agency != ResponderUnitType.LDRRMO && u.Agency != ResponderUnitType.None)
            .ToList();

        string canonical = NormalizeDispatchUnit(targetUnit, null, null, string.Empty);
        if (string.Equals(canonical, "LDRRMO", StringComparison.Ordinal))
            return null;

        IEnumerable<DutyUnit> candidates = canonical switch
        {
            "RHU" => units.Where(u => u.Agency == ResponderUnitType.RHU),
            "FIRE" => units.Where(u => u.Agency == ResponderUnitType.FIRE),
            "PNP" => units.Where(u => u.Agency is ResponderUnitType.PNP or ResponderUnitType.Security),
            _ => units
        };

        return candidates
            .Where(u => u.Status != DutyStatus.OffDuty)
            .OrderBy(u => u.Status == DutyStatus.OnDuty ? 0 : u.Status == DutyStatus.Standby ? 1 : 2)
            .ThenBy(u => u.UnitCode)
            .FirstOrDefault();
    }

    private async Task SaveLinkedReportAsync(Report report, CancellationToken ct)
    {
        if (reportRepo is not null)
        {
            await reportRepo.UpdateAsync(report, ct);
        }
        else
        {
            db.Reports.Update(report);
            await db.SaveChangesAsync(ct);
        }

        if (realtimePublisher is not null)
        {
            List<DispatchedUnitSummaryDto> activeUnits = await DispatchAllocationHelper.LoadActiveDispatchedUnitsForReportAsync(db, report, ct);
            await realtimePublisher.PublishReportUpdatedAsync(ReportService.MapToResponse(report, dispatchedUnits: activeUnits), ct);
        }
    }

    private async Task SetDutyUnitStatusAsync(Guid unitId, DutyStatus status, CancellationToken ct)
    {
        DutyUnit? updatedUnit = null;
        if (unitRepo is not null)
        {
            await unitRepo.UpdateStatusAsync(unitId, status, ct);
        }
        else
        {
            updatedUnit = await db.DutyUnits.FirstOrDefaultAsync(u => u.Id == unitId, ct);
            if (updatedUnit is not null)
            {
                updatedUnit.Status = status;
                updatedUnit.UpdatedAt = DateTime.UtcNow;
                await db.SaveChangesAsync(ct);
            }
        }

        if (realtimePublisher is not null)
        {
            updatedUnit ??= await LoadDutyUnitByIdAsync(unitId, ct);
            if (updatedUnit is not null)
            {
                await realtimePublisher.PublishDutyUnitStatusChangedAsync(
                    new DutyUnitResponse(
                        updatedUnit.Id,
                        updatedUnit.UnitCode,
                        updatedUnit.UnitName,
                        updatedUnit.Agency,
                        updatedUnit.CommanderName,
                        updatedUnit.Status,
                        updatedUnit.BaseLatitude,
                        updatedUnit.BaseLongitude,
                        updatedUnit.ContactHotline,
                        updatedUnit.ActivePersonnelCount,
                        updatedUnit.ShiftSchedule,
                        updatedUnit.UpdatedAt),
                    ct);
            }
        }
    }

    private static bool UnitMatchesTarget(string? allocatedUnitCode, ResponderUnitType? allocatedAgency, string targetUnit)
    {
        string normalizedTarget = NormalizeDispatchUnit(targetUnit, null, null, string.Empty);
        if (string.IsNullOrEmpty(normalizedTarget))
            return false;

        if (allocatedAgency.HasValue && TryMapCanonicalUnit(allocatedAgency.Value.ToString(), out string agencyCode))
            return string.Equals(agencyCode, normalizedTarget, StringComparison.Ordinal);

        return !string.IsNullOrWhiteSpace(allocatedUnitCode)
            && TryMapCanonicalUnit(allocatedUnitCode, out string codeUnit)
            && string.Equals(codeUnit, normalizedTarget, StringComparison.Ordinal);
    }

    private static string NormalizeDispatchUnit(string? rawUnit, string? categoryHint, string? directionHint, string fallbackUnit)
    {
        string sanitized = InputSanitizer.Sanitize(rawUnit);
        if (!string.IsNullOrWhiteSpace(sanitized) && !Guid.TryParse(sanitized, out _))
        {
            if (TryMapCanonicalUnit(sanitized, out string mapped))
                return mapped;

            return Truncate(sanitized.ToUpperInvariant(), 50);
        }

        if (!string.IsNullOrWhiteSpace(categoryHint) && TryMapCanonicalUnit(categoryHint, out string fromCategory))
            return fromCategory;

        if (!string.IsNullOrWhiteSpace(directionHint) && TryMapCanonicalUnit(directionHint, out string fromDirection))
            return fromDirection;

        return fallbackUnit;
    }

    private static bool TryMapCanonicalUnit(string value, out string canonical)
    {
        string upper = value.Trim().ToUpperInvariant();
        if (upper.Contains("RHU", StringComparison.Ordinal) ||
            upper.Contains("MEDIC", StringComparison.Ordinal) ||
            upper.Contains("EMS", StringComparison.Ordinal) ||
            upper.Contains("HEALTH", StringComparison.Ordinal))
        {
            canonical = "RHU";
            return true;
        }
        if (upper.Contains("FIRE", StringComparison.Ordinal) ||
            upper.Contains("BFP", StringComparison.Ordinal))
        {
            canonical = "FIRE";
            return true;
        }
        if (upper.Contains("PNP", StringComparison.Ordinal) ||
            upper.Contains("POLICE", StringComparison.Ordinal) ||
            upper.Contains("SECURITY", StringComparison.Ordinal) ||
            upper.Contains("CRIME", StringComparison.Ordinal) ||
            upper.Contains("VEHICULAR", StringComparison.Ordinal))
        {
            canonical = "PNP";
            return true;
        }
        if (upper.Contains("LDRRMO", StringComparison.Ordinal) ||
            upper.Contains("COMMAND", StringComparison.Ordinal))
        {
            canonical = "LDRRMO";
            return true;
        }
        canonical = string.Empty;
        return false;
    }

    private static string Truncate(string value, int maxLength) =>
        value.Length > maxLength ? value[..maxLength] : value;

    private static string? TruncateOptional(string? value, int maxLength) =>
        string.IsNullOrWhiteSpace(value)
            ? null
            : (value.Length > maxLength ? value[..maxLength] : value);
}
