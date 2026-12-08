// [Layer: Backend/Repositories/Implementations]
// Responsibility: Implements EF Core data access for emergency incident reports using Universal Lambdas (=>).
// Zero emojis.

using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Interfaces;

namespace Backend.Features.Repositories.Implementations;

public partial class ReportRepository(AppDbContext db) : IReportRepository
{
    [GeneratedRegex(@"(?<![A-Z])(RHU|MEDIC|MEDICAL|EMS|AMB|AMBULANCE|HEALTH)(?![A-Z])", RegexOptions.CultureInvariant)]
    private static partial Regex MedicTokenRegex();

    [GeneratedRegex(@"(?<![A-Z])(FIRE|BFP)(?![A-Z])", RegexOptions.CultureInvariant)]
    private static partial Regex FireTokenRegex();

    [GeneratedRegex(@"(?<![A-Z])(PNP|POLICE|SECURITY|PATROL)(?![A-Z])", RegexOptions.CultureInvariant)]
    private static partial Regex PnpTokenRegex();

    public Task<Report?> GetByIdAsync(Guid id, CancellationToken ct = default) =>
        db.Reports.Include(r => r.AllocatedUnit).FirstOrDefaultAsync(r => r.Id == id, ct);

    public Task<List<Report>> GetAllAsync(CancellationToken ct = default) =>
        db.Reports.AsNoTracking().Include(r => r.AllocatedUnit).OrderByDescending(r => r.CreatedAt).Take(500).ToListAsync(ct);

    public Task<List<Report>> GetByReporterIdAsync(Guid reporterId, CancellationToken ct = default) =>
        db.Reports.AsNoTracking().Include(r => r.AllocatedUnit).Where(r => r.ReporterId == reporterId).OrderByDescending(r => r.CreatedAt).Take(500).ToListAsync(ct);

    public Task<List<Report>> GetByUnitAgencyAsync(ResponderUnitType agency, CancellationToken ct = default) =>
        GetVisibleToResponderAsync(agency, ct);

    public async Task<List<Report>> GetVisibleToResponderAsync(ResponderUnitType agency, CancellationToken ct = default)
    {
        if (agency == ResponderUnitType.None)
        {
            return [];
        }

        var dutyUnitRows = await db.DutyUnits
            .AsNoTracking()
            .Select(u => new { u.Id, u.Agency })
            .ToListAsync(ct);

        HashSet<Guid> agencyUnitIds = dutyUnitRows
            .Where(u => DoesDutyUnitMatchAgency(u.Agency, agency))
            .Select(u => u.Id)
            .ToHashSet();

        var dispatchRows = await db.DispatchRequests
            .AsNoTracking()
            .Where(d => d.IncidentId != null)
            .Select(d => new
            {
                d.IncidentId,
                d.TargetUnit,
                d.Status,
                d.AllocatedUnitId
            })
            .ToListAsync(ct);

        HashSet<Guid> dispatchedReportIdsForAgency = dispatchRows
            .Where(d =>
                d.IncidentId.HasValue &&
                d.IncidentId.Value != Guid.Empty &&
                !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status) &&
                (MatchesDispatchTargetUnit(d.TargetUnit, agency) ||
                 (d.AllocatedUnitId.HasValue && agencyUnitIds.Contains(d.AllocatedUnitId.Value))))
            .Select(d => d.IncidentId!.Value)
            .ToHashSet();

        List<Report> candidates = await db.Reports
            .AsNoTracking()
            .Include(r => r.AllocatedUnit)
            .OrderByDescending(r => r.CreatedAt)
            .Take(2000)
            .ToListAsync(ct);

        return candidates
            .Where(r =>
                !IsWarningRecord(r.ReferenceCode) &&
                (dispatchedReportIdsForAgency.Contains(r.Id) || IsVisibleToResponder(r, agency)))
            .Take(500)
            .ToList();
    }

    public async Task<List<Report>> GetVisibleToCivilianAsync(Guid reporterId, CancellationToken ct = default)
    {
        List<Report> candidates = await db.Reports
            .AsNoTracking()
            .Include(r => r.AllocatedUnit)
            .OrderByDescending(r => r.CreatedAt)
            .Take(2000)
            .ToListAsync(ct);

        return candidates
            .Where(r => IsVisibleToCivilian(r, reporterId))
            .Take(500)
            .ToList();
    }

    public async Task AddAsync(Report report, CancellationToken ct = default)
    {
        await db.Reports.AddAsync(report, ct);
        await db.SaveChangesAsync(ct);
    }

    public async Task UpdateAsync(Report report, CancellationToken ct = default)
    {
        db.Reports.Update(report);
        await db.SaveChangesAsync(ct);
    }

    internal static ResponderAgencyMask MapUnitTypeToMask(ResponderUnitType agency) =>
        agency switch
        {
            ResponderUnitType.RHU => ResponderAgencyMask.Medic,
            ResponderUnitType.FIRE => ResponderAgencyMask.Fire,
            ResponderUnitType.PNP or ResponderUnitType.Security => ResponderAgencyMask.Pnp,
            ResponderUnitType.LDRRMO => ResponderAgencyMask.All,
            _ => ResponderAgencyMask.None
        };

    internal static bool IsWarningRecord(string? referenceCode) =>
        !string.IsNullOrWhiteSpace(referenceCode) &&
        referenceCode.Trim().StartsWith("WRN-", StringComparison.OrdinalIgnoreCase);

    internal static bool DoesDutyUnitMatchAgency(ResponderUnitType unitAgency, ResponderUnitType callerAgency)
    {
        if (callerAgency == ResponderUnitType.None || unitAgency == ResponderUnitType.None)
        {
            return false;
        }

        if (callerAgency == ResponderUnitType.LDRRMO)
        {
            return true;
        }

        if (unitAgency == ResponderUnitType.LDRRMO)
        {
            return false;
        }

        return ((int)MapUnitTypeToMask(unitAgency) & (int)MapUnitTypeToMask(callerAgency)) != 0;
    }

    internal static bool MatchesDispatchTargetUnit(string? targetUnit, ResponderUnitType agency)
    {
        if (agency == ResponderUnitType.None || string.IsNullOrWhiteSpace(targetUnit))
        {
            return false;
        }

        ResponderAgencyMask callerMask = MapUnitTypeToMask(agency);
        ResponderAgencyMask targetMask = ParseExplicitAgencyTokens(targetUnit);
        if (targetMask != ResponderAgencyMask.None && ((int)targetMask & (int)callerMask) != 0)
        {
            return true;
        }

        return agency == ResponderUnitType.LDRRMO &&
               targetUnit.Trim().ToUpperInvariant().Contains("LDRRMO", StringComparison.Ordinal);
    }

    internal static bool IsNonIncidentLabel(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return false;
        string upper = raw.Trim().ToUpperInvariant();
        return upper.Contains("NON-INCIDENT", StringComparison.Ordinal) ||
               upper.Contains("NONINCIDENT", StringComparison.Ordinal);
    }

    internal static ResponderAgencyMask ParseExplicitAgencyTokens(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return ResponderAgencyMask.None;
        }

        string upper = raw.Trim().ToUpperInvariant();
        if (IsNonIncidentLabel(upper))
        {
            return ResponderAgencyMask.None;
        }

        ResponderAgencyMask mask = ResponderAgencyMask.None;
        if (MedicTokenRegex().IsMatch(upper))
        {
            mask |= ResponderAgencyMask.Medic;
        }
        if (FireTokenRegex().IsMatch(upper))
        {
            mask |= ResponderAgencyMask.Fire;
        }
        if (PnpTokenRegex().IsMatch(upper))
        {
            mask |= ResponderAgencyMask.Pnp;
        }

        if (mask == ResponderAgencyMask.None &&
            (upper.Contains("JOINT DISPATCH", StringComparison.Ordinal) ||
             string.Equals(upper, "ALL", StringComparison.Ordinal)))
        {
            mask = ResponderAgencyMask.All;
        }

        return mask;
    }

    internal static ResponderVisibilityScope ResolveEffectiveVisibilityScope(Report report) =>
        ResolveEffectiveVisibilityScope(
            report.VisibilityScope,
            report.AllocatedUnit?.Agency,
            report.AllocatedUnitCode,
            report.RecommendedAgencyUnit,
            report.Category,
            report.Title,
            report.Note,
            report.ReferenceCode);

    internal static ResponderVisibilityScope ResolveEffectiveVisibilityScope(
        ResponderVisibilityScope visibilityScope,
        ResponderUnitType? allocatedAgency,
        string? allocatedUnitCode,
        string? recommendedAgencyUnit,
        IncidentCategory category,
        string? title,
        string? note,
        string? referenceCode)
    {
        if (IsWarningRecord(referenceCode))
        {
            return ResponderVisibilityScope.UnassignedOrAdminOnly;
        }

        if (visibilityScope != ResponderVisibilityScope.UnassignedOrAdminOnly)
        {
            int mask = (int)visibilityScope & (int)ResponderAgencyMask.All;
            if (allocatedAgency is ResponderUnitType.RHU or ResponderUnitType.FIRE or ResponderUnitType.PNP or ResponderUnitType.Security)
            {
                mask |= (int)MapUnitTypeToMask(allocatedAgency.Value);
            }
            else if (!string.IsNullOrWhiteSpace(allocatedUnitCode))
            {
                mask |= (int)ParseExplicitAgencyTokens(allocatedUnitCode);
            }
            return (ResponderVisibilityScope)mask;
        }

        if (!string.IsNullOrWhiteSpace(referenceCode) &&
            referenceCode.StartsWith("BRD-", StringComparison.OrdinalIgnoreCase))
        {
            return ResponderVisibilityScope.AllResponders;
        }

        if (IsNonIncidentLabel(recommendedAgencyUnit))
        {
            return ResponderVisibilityScope.UnassignedOrAdminOnly;
        }

        ResponderAgencyMask allocMask = ResponderAgencyMask.None;
        if (allocatedAgency is ResponderUnitType.RHU or ResponderUnitType.FIRE or ResponderUnitType.PNP or ResponderUnitType.Security)
        {
            allocMask = MapUnitTypeToMask(allocatedAgency.Value);
        }
        else if (!string.IsNullOrWhiteSpace(allocatedUnitCode))
        {
            allocMask = ParseExplicitAgencyTokens(allocatedUnitCode);
        }

        if (allocMask != ResponderAgencyMask.None)
        {
            if (!string.IsNullOrWhiteSpace(recommendedAgencyUnit) &&
                recommendedAgencyUnit.Contains("JOINT DISPATCH", StringComparison.OrdinalIgnoreCase))
            {
                allocMask |= ParseExplicitAgencyTokens(recommendedAgencyUnit);
            }
            return (ResponderVisibilityScope)((int)allocMask & (int)ResponderAgencyMask.All);
        }

        if (allocatedAgency == ResponderUnitType.LDRRMO ||
            (!string.IsNullOrWhiteSpace(allocatedUnitCode) &&
             allocatedUnitCode.Contains("LDRRMO", StringComparison.OrdinalIgnoreCase)))
        {
            return ResponderVisibilityScope.UnassignedOrAdminOnly;
        }

        if (!string.IsNullOrWhiteSpace(recommendedAgencyUnit))
        {
            ResponderAgencyMask recMask = ParseExplicitAgencyTokens(recommendedAgencyUnit);
            if (recMask != ResponderAgencyMask.None)
            {
                return (ResponderVisibilityScope)((int)recMask & (int)ResponderAgencyMask.All);
            }
            if (recommendedAgencyUnit.Contains("LDRRMO", StringComparison.OrdinalIgnoreCase))
            {
                return ResponderVisibilityScope.UnassignedOrAdminOnly;
            }
        }

        string text = $"{title} {note}".ToLowerInvariant();
        if (category == IncidentCategory.StructuralFire ||
            text.Contains("fire", StringComparison.Ordinal) ||
            text.Contains("smoke", StringComparison.Ordinal) ||
            text.Contains("hazmat", StringComparison.Ordinal) ||
            text.Contains("explosion", StringComparison.Ordinal) ||
            text.Contains("gas", StringComparison.Ordinal))
        {
            return ResponderVisibilityScope.FireOnly;
        }

        if (category == IncidentCategory.MedicalEmergency ||
            text.Contains("medical", StringComparison.Ordinal) ||
            text.Contains("injury", StringComparison.Ordinal) ||
            text.Contains("unconscious", StringComparison.Ordinal) ||
            text.Contains("casualty", StringComparison.Ordinal) ||
            text.Contains("bleeding", StringComparison.Ordinal))
        {
            return ResponderVisibilityScope.MedicOnly;
        }

        if (category == IncidentCategory.VehicularAccident ||
            text.Contains("collision", StringComparison.Ordinal) ||
            text.Contains("crash", StringComparison.Ordinal) ||
            text.Contains("vehicle", StringComparison.Ordinal) ||
            text.Contains("motorcycle", StringComparison.Ordinal))
        {
            if (text.Contains("trapped", StringComparison.Ordinal) ||
                text.Contains("fatal", StringComparison.Ordinal) ||
                text.Contains("multiple", StringComparison.Ordinal))
            {
                return ResponderVisibilityScope.AllResponders;
            }
            return ResponderVisibilityScope.PnpAndMedic;
        }

        if (category == IncidentCategory.CrimeOrSecurity ||
            text.Contains("fight", StringComparison.Ordinal) ||
            text.Contains("assault", StringComparison.Ordinal) ||
            text.Contains("robbery", StringComparison.Ordinal))
        {
            return ResponderVisibilityScope.PnpOnly;
        }

        return ResponderVisibilityScope.UnassignedOrAdminOnly;
    }

    internal static bool IsVisibleToResponder(Report report, ResponderUnitType agency) =>
        IsVisibleToResponder(
            report.VisibilityScope,
            report.AllocatedUnit?.Agency,
            report.AllocatedUnitCode,
            report.RecommendedAgencyUnit,
            report.Category,
            report.Title,
            report.Note,
            report.ReferenceCode,
            agency);

    internal static bool IsVisibleToResponder(
        ResponderVisibilityScope visibilityScope,
        ResponderUnitType? allocatedAgency,
        string? allocatedUnitCode,
        string? recommendedAgencyUnit,
        IncidentCategory category,
        string? title,
        string? note,
        string? referenceCode,
        ResponderUnitType agency)
    {
        if (agency == ResponderUnitType.None || IsWarningRecord(referenceCode))
        {
            return false;
        }

        if (!string.IsNullOrWhiteSpace(referenceCode) &&
            referenceCode.StartsWith("BRD-", StringComparison.OrdinalIgnoreCase))
        {
            return agency is ResponderUnitType.RHU or ResponderUnitType.FIRE or ResponderUnitType.PNP or ResponderUnitType.Security or ResponderUnitType.LDRRMO;
        }

        ResponderVisibilityScope effectiveScope = ResolveEffectiveVisibilityScope(
            visibilityScope,
            allocatedAgency,
            allocatedUnitCode,
            recommendedAgencyUnit,
            category,
            title,
            note,
            referenceCode);

        ResponderAgencyMask callerMask = MapUnitTypeToMask(agency);
        if (((int)effectiveScope & (int)callerMask) != 0)
        {
            return true;
        }

        if (agency == ResponderUnitType.LDRRMO)
        {
            if (allocatedAgency == ResponderUnitType.LDRRMO)
            {
                return true;
            }
            if (!string.IsNullOrWhiteSpace(allocatedUnitCode) &&
                allocatedUnitCode.Contains("LDRRMO", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            if (!string.IsNullOrWhiteSpace(recommendedAgencyUnit) &&
                recommendedAgencyUnit.Contains("LDRRMO", StringComparison.OrdinalIgnoreCase) &&
                !IsNonIncidentLabel(recommendedAgencyUnit))
            {
                return true;
            }
        }

        return false;
    }

    internal static bool IsVisibleToCivilian(Report report, Guid reporterId) =>
        (reporterId != Guid.Empty && report.ReporterId == reporterId) ||
        (!IsWarningRecord(report.ReferenceCode) &&
         ResolveEffectiveVisibilityScope(report) == ResponderVisibilityScope.AllResponders);
}
