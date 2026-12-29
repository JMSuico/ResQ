// [Layer: Backend/Helpers/Infrastructure]
// Responsibility: Shared multi-unit dispatch synchronization helpers (terminal status checks, agency bitmask mapping,
// cross-incident unit occupancy checks, and ReportResponse/DispatchedUnitSummary mapping).
// Universal Lambda Expressions (=>). Zero emojis.

using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;

namespace Backend.Features.Helpers.Infrastructure;

public static class DispatchAllocationHelper
{
    public static bool IsTerminalDispatchStatus(string? status)
    {
        string upper = (status ?? string.Empty).Trim().ToUpperInvariant();
        return upper is "CANCELLED" or "CANCELED" or "DECLINED" or "CLOSED";
    }

    public static string NormalizeCanonicalAgency(ResponderUnitType agency) =>
        agency switch
        {
            ResponderUnitType.RHU => "RHU",
            ResponderUnitType.FIRE => "FIRE",
            ResponderUnitType.PNP => "PNP",
            ResponderUnitType.LDRRMO => "LDRRMO",
            _ => agency.ToString().ToUpperInvariant()
        };

    public static bool IsFieldResponderAgency(ResponderUnitType agency) =>
        agency is ResponderUnitType.RHU or ResponderUnitType.FIRE or ResponderUnitType.PNP;

    public static ResponderAgencyMask MapUnitTypeToAgencyMask(ResponderUnitType agency) =>
        agency switch
        {
            ResponderUnitType.RHU => ResponderAgencyMask.Medic,
            ResponderUnitType.FIRE => ResponderAgencyMask.Fire,
            ResponderUnitType.PNP => ResponderAgencyMask.Pnp,
            _ => ResponderAgencyMask.None
        };

    public static string? FormatAgencySummaryFromMask(ResponderAgencyMask mask)
    {
        ResponderAgencyMask clean = mask & ResponderAgencyMask.All;
        if (clean == ResponderAgencyMask.None) return null;

        List<string> shortTokens = [];
        if (clean.HasFlag(ResponderAgencyMask.Medic)) shortTokens.Add("RHU");
        if (clean.HasFlag(ResponderAgencyMask.Fire)) shortTokens.Add("FIRE");
        if (clean.HasFlag(ResponderAgencyMask.Pnp)) shortTokens.Add("PNP");

        if (shortTokens.Count == 1)
        {
            return shortTokens[0] switch
            {
                "RHU" => "Medic (RHU)",
                "FIRE" => "Fire (BFP)",
                "PNP" => "PNP (Traffic)",
                _ => shortTokens[0]
            };
        }

        return $"Joint Dispatch: {string.Join(" + ", shortTokens)}";
    }

    public static async Task<bool> IsUnitActiveElsewhereAsync(
        AppDbContext db,
        Guid unitId,
        Guid excludedReportId,
        CancellationToken ct = default)
    {
        if (unitId == Guid.Empty) return false;

        List<string> candidateStatuses = await db.DispatchRequests
            .AsNoTracking()
            .Where(d => d.AllocatedUnitId == unitId && d.IncidentId != excludedReportId)
            .Select(d => d.Status)
            .ToListAsync(ct);

        if (candidateStatuses.Any(s => !IsTerminalDispatchStatus(s)))
        {
            return true;
        }

        return await db.Reports
            .AsNoTracking()
            .AnyAsync(r =>
                r.Id != excludedReportId &&
                r.AllocatedUnitId == unitId &&
                r.Status != ReportStatus.Resolved &&
                r.Status != ReportStatus.Closed &&
                r.Status != ReportStatus.Rejected,
                ct);
    }

    public static async Task<List<DispatchedUnitSummaryDto>> LoadActiveDispatchedUnitsForReportAsync(
        AppDbContext db,
        Report report,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(report);

        List<DispatchRequestRecord> rawDispatches = await db.DispatchRequests
            .AsNoTracking()
            .Where(d => d.IncidentId == report.Id && d.AllocatedUnitId != null)
            .OrderBy(d => d.CreatedAtUtc)
            .ToListAsync(ct);

        List<DispatchRequestRecord> activeDispatches = rawDispatches
            .Where(d => !IsTerminalDispatchStatus(d.Status))
            .ToList();

        HashSet<Guid> unitIds = activeDispatches
            .Where(d => d.AllocatedUnitId.HasValue && d.AllocatedUnitId.Value != Guid.Empty)
            .Select(d => d.AllocatedUnitId!.Value)
            .ToHashSet();

        if (report.AllocatedUnitId.HasValue && report.AllocatedUnitId.Value != Guid.Empty)
        {
            unitIds.Add(report.AllocatedUnitId.Value);
        }

        Dictionary<Guid, DutyUnit> unitsById = unitIds.Count > 0
            ? await db.DutyUnits
                .AsNoTracking()
                .Where(u => unitIds.Contains(u.Id))
                .ToDictionaryAsync(u => u.Id, ct)
            : new Dictionary<Guid, DutyUnit>();

        return BuildActiveDispatchedUnitList(report, activeDispatches, unitsById);
    }

    public static List<DispatchedUnitSummaryDto> BuildActiveDispatchedUnitList(
        Report report,
        IReadOnlyList<DispatchRequestRecord> activeDispatches,
        IReadOnlyDictionary<Guid, DutyUnit> unitsById)
    {
        var result = new List<DispatchedUnitSummaryDto>();
        var seenUnitIds = new HashSet<Guid>();

        foreach (DispatchRequestRecord record in activeDispatches)
        {
            if (IsTerminalDispatchStatus(record.Status) || record.AllocatedUnitId is not { } uid || uid == Guid.Empty)
            {
                continue;
            }

            if (!seenUnitIds.Add(uid))
            {
                continue;
            }

            DutyUnit? unit = unitsById.TryGetValue(uid, out var found) ? found : null;
            bool isPrimary = report.AllocatedUnitId.HasValue && report.AllocatedUnitId.Value == uid;
            result.Add(new DispatchedUnitSummaryDto(
                UnitId: uid,
                UnitCode: unit?.UnitCode ?? (isPrimary ? report.AllocatedUnitCode ?? record.TargetUnit : record.TargetUnit),
                UnitName: unit?.UnitName ?? $"{record.TargetUnit} Unit",
                Agency: unit?.Agency ?? ParseAgencyFallback(record.TargetUnit),
                UnitStatus: unit?.Status ?? DutyStatus.Dispatched,
                DispatchRequestId: record.Id,
                DispatchRequestCode: record.RequestCode,
                DispatchStatus: record.Status,
                IsPrimary: isPrimary,
                DispatchedAtUtc: record.CreatedAtUtc,
                RequestedResponderCount: record.RequestedResponderCount > 0 ? record.RequestedResponderCount : 1));
        }

        bool isActiveReportStatus = report.Status is ReportStatus.Allocated
            or ReportStatus.EnRoute
            or ReportStatus.OnScene
            or ReportStatus.InProgress
            or ReportStatus.Responded;

        if (result.Count == 0 && isActiveReportStatus && report.AllocatedUnitId is { } primaryId && primaryId != Guid.Empty)
        {
            DutyUnit? unit = unitsById.TryGetValue(primaryId, out var found) ? found : report.AllocatedUnit;
            result.Add(new DispatchedUnitSummaryDto(
                UnitId: primaryId,
                UnitCode: unit?.UnitCode ?? report.AllocatedUnitCode ?? "UNIT",
                UnitName: unit?.UnitName ?? report.AllocatedUnitCode ?? "Assigned Responder Unit",
                Agency: unit?.Agency ?? ParseAgencyFallback(report.AllocatedUnitCode),
                UnitStatus: unit?.Status ?? DutyStatus.Dispatched,
                DispatchRequestId: null,
                DispatchRequestCode: null,
                DispatchStatus: report.Status.ToString().ToUpperInvariant(),
                IsPrimary: true,
                DispatchedAtUtc: report.VerifiedAt ?? report.CreatedAt));
        }

        return result;
    }

    private static ResponderUnitType ParseAgencyFallback(string? raw)
    {
        string upper = (raw ?? string.Empty).Trim().ToUpperInvariant();
        if (upper.Contains("FIRE") || upper.Contains("BFP")) return ResponderUnitType.FIRE;
        if (upper.Contains("PNP") || upper.Contains("POLICE")) return ResponderUnitType.PNP;
        if (upper.Contains("LDRRMO")) return ResponderUnitType.LDRRMO;
        return ResponderUnitType.RHU;
    }
}
