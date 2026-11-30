// [Layer: Backend/Services/Implementations]
// Responsibility: Implements PostgreSQL/EF Core persistence and audit logging for inter-agency dispatch requests using Universal Lambdas (=>).
// Zero emojis.

using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class DispatchRequestService(
    AppDbContext db,
    IAuditLogRepository auditRepo,
    IUserRepository? userRepo = null,
    IReportRepository? reportRepo = null,
    IDutyUnitRepository? unitRepo = null) : IDispatchRequestService
{
    private static readonly HashSet<string> AllowedStatuses = new(StringComparer.OrdinalIgnoreCase)
    {
        "PENDING",
        "APPROVED",
        "DECLINED",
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

        string direction = Truncate(InputSanitizer.Sanitize(string.IsNullOrWhiteSpace(request.Direction) ? "MEDIC_REQUEST" : request.Direction), 40);
        string? category = TruncateOptional(InputSanitizer.Sanitize(request.Category), 64);
        string originUnit = NormalizeDispatchUnit(request.OriginUnit, null, direction, "RHU");
        string targetUnit = NormalizeDispatchUnit(
            request.TargetUnit,
            category,
            direction,
            string.Equals(originUnit, "LDRRMO", StringComparison.Ordinal) ? "RHU" : "LDRRMO");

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
            LocationLabel = Truncate(InputSanitizer.Sanitize(request.LocationLabel ?? "Katipunan, Zamboanga del Norte (7109)"), 255),
            Latitude = request.Latitude,
            Longitude = request.Longitude,
            IpAddress = TruncateOptional(InputSanitizer.Sanitize(request.IpAddress ?? ipAddress), 64),
            RequestedByUserId = effectiveUserId == Guid.Empty ? null : effectiveUserId,
            RequestedByName = Truncate(resolvedRequesterName, 150),
            IncidentId = request.IncidentId,
            Category = category,
            EvidenceUrl = TruncateOptional(InputSanitizer.Sanitize(request.EvidenceUrl), 500),
            AllocatedUnitId = request.AllocatedUnitId,
            CreatedAtUtc = now,
            UpdatedAtUtc = now
        };

        await db.DispatchRequests.AddAsync(record, ct);
        await db.SaveChangesAsync(ct);

        await AppendAuditLogAsync(
            effectiveUserId == Guid.Empty ? null : effectiveUserId,
            "DISPATCH_REQUEST_CREATED",
            $"Code: {record.RequestCode}, Direction: {record.Direction}, Origin: {record.OriginUnit}, Target: {record.TargetUnit}, Title: {record.Title}",
            ct);

        return MapToResponse(record);
    }

    public async Task<(bool Success, string? Error, bool NotFound, DispatchRequestResponse? Record)> UpdateStatusAsync(
        string idOrCode,
        UpdateDispatchStatusRequest request,
        Guid? actorUserId,
        string? actorName,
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

        Guid effectiveUserId = actorUserId.HasValue && actorUserId.Value != Guid.Empty ? actorUserId.Value : Guid.Empty;
        string responderName = await ResolveActorDisplayNameAsync(effectiveUserId, request.RespondedByName ?? actorName, ct);

        record.Status = Truncate(normalizedStatus, 32);
        record.RespondedByName = Truncate(responderName, 150);
        if (!string.IsNullOrWhiteSpace(request.Notes))
        {
            record.Description = Truncate(InputSanitizer.Sanitize(request.Notes), 2000);
        }
        record.UpdatedAtUtc = DateTime.UtcNow;

        await db.SaveChangesAsync(ct);

        await SyncLinkedIncidentAndUnitAsync(record, normalizedStatus, ct);

        await AppendAuditLogAsync(
            effectiveUserId == Guid.Empty ? null : effectiveUserId,
            "DISPATCH_REQUEST_STATUS_UPDATED",
            $"Code: {record.RequestCode}, Id: {record.Id}, Status: {record.Status}, RespondedBy: {record.RespondedByName}",
            ct);

        return (true, null, false, MapToResponse(record));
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
            d.AllocatedUnitId);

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
            if (linkedReport.Status is ReportStatus.Reported or ReportStatus.Verified)
            {
                linkedReport.Status = ReportStatus.Allocated;
                linkedReport.VerifiedAt ??= DateTime.UtcNow;
                linkedReport.RequiresManualVerification = false;
                changed = true;
            }

            if (!linkedReport.AllocatedUnitId.HasValue)
            {
                DutyUnit? unit = record.AllocatedUnitId.HasValue
                    ? (unitRepo is not null
                        ? await unitRepo.GetByIdAsync(record.AllocatedUnitId.Value, ct)
                        : await db.DutyUnits.FirstOrDefaultAsync(u => u.Id == record.AllocatedUnitId.Value, ct))
                    : await ResolvePreferredActiveUnitAsync(record.TargetUnit, ct);

                if (unit is not null && unit.Status != DutyStatus.OffDuty)
                {
                    linkedReport.AllocatedUnitId = unit.Id;
                    linkedReport.AllocatedUnitCode = unit.UnitCode;
                    if (!record.AllocatedUnitId.HasValue)
                    {
                        record.AllocatedUnitId = unit.Id;
                        await db.SaveChangesAsync(ct);
                    }
                    await SetDutyUnitStatusAsync(unit.Id, DutyStatus.Dispatched, ct);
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
                await SaveLinkedReportAsync(linkedReport, ct);
                if (linkedReport.AllocatedUnitId.HasValue)
                {
                    await SetDutyUnitStatusAsync(linkedReport.AllocatedUnitId.Value, DutyStatus.OnDuty, ct);
                }
            }
        }
        else if (normalizedStatus == "DECLINED")
        {
            Guid? unitToRelease = null;
            if (record.AllocatedUnitId.HasValue)
            {
                if (linkedReport.AllocatedUnitId == record.AllocatedUnitId.Value)
                {
                    unitToRelease = linkedReport.AllocatedUnitId.Value;
                }
            }
            else if (linkedReport.AllocatedUnitId.HasValue &&
                     UnitMatchesTarget(linkedReport.AllocatedUnitCode, linkedReport.AllocatedUnit?.Agency, record.TargetUnit))
            {
                unitToRelease = linkedReport.AllocatedUnitId.Value;
            }

            if (unitToRelease.HasValue)
            {
                linkedReport.AllocatedUnitId = null;
                linkedReport.AllocatedUnitCode = null;
                if (linkedReport.Status == ReportStatus.Allocated)
                {
                    linkedReport.Status = linkedReport.VerifiedAt.HasValue ? ReportStatus.Verified : ReportStatus.Reported;
                }
                await SaveLinkedReportAsync(linkedReport, ct);
                await SetDutyUnitStatusAsync(unitToRelease.Value, DutyStatus.OnDuty, ct);
            }
        }
    }

    private async Task<DutyUnit?> ResolvePreferredActiveUnitAsync(string targetUnit, CancellationToken ct)
    {
        List<DutyUnit> units = unitRepo is not null
            ? await unitRepo.GetAllAsync(ct)
            : await db.DutyUnits.ToListAsync(ct);

        string canonical = NormalizeDispatchUnit(targetUnit, null, null, string.Empty);
        IEnumerable<DutyUnit> candidates = canonical switch
        {
            "RHU" => units.Where(u => u.Agency == ResponderUnitType.RHU),
            "FIRE" => units.Where(u => u.Agency == ResponderUnitType.FIRE),
            "PNP" => units.Where(u => u.Agency is ResponderUnitType.PNP or ResponderUnitType.Security),
            "LDRRMO" => units.Where(u => u.Agency == ResponderUnitType.LDRRMO),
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
            return;
        }

        db.Reports.Update(report);
        await db.SaveChangesAsync(ct);
    }

    private async Task SetDutyUnitStatusAsync(Guid unitId, DutyStatus status, CancellationToken ct)
    {
        if (unitRepo is not null)
        {
            await unitRepo.UpdateStatusAsync(unitId, status, ct);
            return;
        }

        DutyUnit? unit = await db.DutyUnits.FirstOrDefaultAsync(u => u.Id == unitId, ct);
        if (unit is not null)
        {
            unit.Status = status;
            unit.UpdatedAt = DateTime.UtcNow;
            await db.SaveChangesAsync(ct);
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
