// [Layer: Backend/Repositories/Implementations]
// Responsibility: Executes SQL-filtered, capped, and projected Mobile BFF queries plus push-device token persistence.
// Universal lambda expressions (=>). Zero emojis.

using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Repositories.Interfaces;

namespace Backend.Features.Repositories.Implementations;

public class MobileReadRepository(AppDbContext db) : IMobileReadRepository
{
    public static readonly IReadOnlyList<string> AllowedMobileSettingKeys =
    [
        "refreshIntervalSec",
        "broadcastRadius",
        "laplacianThreshold",
        "audioChimesEnabled",
        "highContrastHud",
        "EMERGENCY_BROADCAST_TICKER"
    ];

    private static readonly string[] ActiveDispatchStatuses =
    [
        "PENDING",
        "TO BE DEPLOYED",
        "EN_ROUTE",
        "ON_SCENE",
        "APPROVED",
        "DEPLOY",
        "ACCEPTED",
        "DISPATCHED",
        "RESPONDED"
    ];

    public Task<int> GetUnreadAlertCountAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        CancellationToken ct = default) =>
        BuildVisibleReportsQuery(userId, role, unit)
            .Where(r => !db.AlertReadStates.Any(s => s.UserId == userId && s.ReportId == r.Id && s.IsRead))
            .CountAsync(ct);

    public Task<List<MobileIncidentSummaryDto>> GetMobileIncidentsAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        int limit = 50,
        CancellationToken ct = default)
    {
        int cappedLimit = Math.Clamp(limit, 1, 50);
        return BuildVisibleReportsQuery(userId, role, unit)
            .OrderByDescending(r => r.CreatedAt)
            .Take(cappedLimit)
            .Select(r => new MobileIncidentSummaryDto(
                r.Id,
                r.ReferenceCode,
                r.ReporterId,
                r.ReporterName,
                r.Title,
                r.Note,
                r.Category,
                r.Severity,
                r.Status,
                r.Latitude,
                r.Longitude,
                r.CurrentLatitude,
                r.CurrentLongitude,
                r.LastBeaconAt,
                r.BeaconCount,
                r.LocationLabel,
                r.ImageCapturePath != null && r.ImageCapturePath != "" ? "/api/reports/" + r.Id + "/image" : null,
                r.AllocatedUnitCode,
                r.CreatedAt))
            .ToListAsync(ct);
    }

    public async Task<List<MobileDispatchSummaryDto>> GetActiveDispatchesForUnitAsync(
        ResponderUnitType unit,
        Guid? activeDutyUnitId,
        int limit = 50,
        CancellationToken ct = default)
    {
        if (unit == ResponderUnitType.None && !activeDutyUnitId.HasValue)
            return [];

        int cappedLimit = Math.Clamp(limit, 1, 50);
        var (tok0, tok1, tok2, tok3) = ResolveUnitTokenTuple(unit);
        bool hasTokens = !string.IsNullOrEmpty(tok0);
        Guid unitIdValue = activeDutyUnitId ?? Guid.Empty;
        bool hasUnitId = activeDutyUnitId.HasValue && activeDutyUnitId.Value != Guid.Empty;

        return await db.DispatchRequests
            .AsNoTracking()
            .Where(d =>
                d.Status != null &&
                ActiveDispatchStatuses.Contains(d.Status.ToUpper()) &&
                (
                    (hasUnitId && d.AllocatedUnitId == unitIdValue) ||
                    (hasTokens && d.TargetUnit != null && (
                        d.TargetUnit.ToUpper().StartsWith(tok0) ||
                        (tok1 != null && d.TargetUnit.ToUpper().StartsWith(tok1)) ||
                        (tok2 != null && d.TargetUnit.ToUpper().StartsWith(tok2)) ||
                        (tok3 != null && d.TargetUnit.ToUpper().StartsWith(tok3))
                    )) ||
                    (hasTokens && d.OriginUnit != null && (
                        d.OriginUnit.ToUpper().StartsWith(tok0) ||
                        (tok1 != null && d.OriginUnit.ToUpper().StartsWith(tok1)) ||
                        (tok2 != null && d.OriginUnit.ToUpper().StartsWith(tok2)) ||
                        (tok3 != null && d.OriginUnit.ToUpper().StartsWith(tok3))
                    ))
                ))
            .OrderByDescending(d => d.CreatedAtUtc)
            .Take(cappedLimit)
            .Select(d => new MobileDispatchSummaryDto(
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
                d.RequestedByName,
                d.RespondedByName,
                d.IncidentId,
                d.Category,
                d.AllocatedUnitId,
                d.CreatedAtUtc,
                d.UpdatedAtUtc))
            .ToListAsync(ct);
    }

    public async Task<Dictionary<string, string>> GetAllowlistedMobileSettingsAsync(
        CancellationToken ct = default)
    {
        var rows = await db.Settings
            .AsNoTracking()
            .Where(s => AllowedMobileSettingKeys.Contains(s.Key))
            .Select(s => new { s.Key, s.Value })
            .ToListAsync(ct);

        return rows
            .GroupBy(s => s.Key)
            .ToDictionary(g => g.Key, g => g.First().Value);
    }

    public async Task<UserDeviceToken> UpsertDeviceTokenAsync(
        Guid userId,
        string pushToken,
        string platform,
        string appVersion,
        CancellationToken ct = default)
    {
        DateTime now = DateTime.UtcNow;
        UserDeviceToken? existing = await db.UserDeviceTokens
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(t => t.PushToken == pushToken, ct);

        if (existing is not null)
        {
            existing.UserId = userId;
            existing.Platform = platform;
            existing.AppVersion = appVersion;
            existing.IsActive = true;
            existing.LastSeenAtUtc = now;
            await db.SaveChangesAsync(ct);
            return existing;
        }

        var deviceToken = new UserDeviceToken
        {
            Id = Guid.NewGuid(),
            UserId = userId,
            PushToken = pushToken,
            Platform = platform,
            AppVersion = appVersion,
            IsActive = true,
            RegisteredAtUtc = now,
            LastSeenAtUtc = now
        };

        await db.UserDeviceTokens.AddAsync(deviceToken, ct);
        await db.SaveChangesAsync(ct);
        return deviceToken;
    }

    public async Task<bool> DeactivateDeviceTokenAsync(
        Guid userId,
        string pushToken,
        CancellationToken ct = default)
    {
        UserDeviceToken? existing = await db.UserDeviceTokens
            .FirstOrDefaultAsync(t => t.UserId == userId && t.PushToken == pushToken, ct);

        if (existing is null)
            return false;

        existing.IsActive = false;
        existing.LastSeenAtUtc = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        return true;
    }

    private IQueryable<Report> BuildVisibleReportsQuery(
        Guid userId,
        UserRole role,
        ResponderUnitType unit)
    {
        IQueryable<Report> baseQuery = db.Reports
            .AsNoTracking()
            .Where(r => !r.ReferenceCode.StartsWith("WRN-"));

        if (role == UserRole.Civilian)
        {
            return baseQuery.Where(r =>
                r.ReporterId == userId ||
                r.ReferenceCode.StartsWith("BRD-") ||
                r.VisibilityScope == ResponderVisibilityScope.AllResponders);
        }

        if (unit == ResponderUnitType.None)
            return baseQuery.Where(_ => false);

        ResponderVisibilityScope[] matchingScopes = ResolveMatchingScopes(unit);
        var (tok0, tok1, tok2, tok3) = ResolveUnitTokenTuple(unit);
        bool hasTokens = !string.IsNullOrEmpty(tok0);

        return baseQuery.Where(r =>
            r.ReferenceCode.StartsWith("BRD-") ||
            matchingScopes.Contains(r.VisibilityScope) ||
            (r.AllocatedUnit != null && r.AllocatedUnit.Agency == unit) ||
            (hasTokens && r.AllocatedUnitCode != null && (
                r.AllocatedUnitCode.ToUpper().StartsWith(tok0) ||
                (tok1 != null && r.AllocatedUnitCode.ToUpper().StartsWith(tok1)) ||
                (tok2 != null && r.AllocatedUnitCode.ToUpper().StartsWith(tok2)) ||
                (tok3 != null && r.AllocatedUnitCode.ToUpper().StartsWith(tok3))
            )) ||
            (hasTokens && db.DispatchRequests.Any(d =>
                d.IncidentId == r.Id &&
                d.Status != null &&
                ActiveDispatchStatuses.Contains(d.Status.ToUpper()) &&
                d.TargetUnit != null && (
                    d.TargetUnit.ToUpper().StartsWith(tok0) ||
                    (tok1 != null && d.TargetUnit.ToUpper().StartsWith(tok1)) ||
                    (tok2 != null && d.TargetUnit.ToUpper().StartsWith(tok2)) ||
                    (tok3 != null && d.TargetUnit.ToUpper().StartsWith(tok3))
                ))));
    }

    private static ResponderVisibilityScope[] ResolveMatchingScopes(ResponderUnitType unit) =>
        unit switch
        {
            ResponderUnitType.RHU =>
            [
                ResponderVisibilityScope.MedicOnly,
                ResponderVisibilityScope.FireAndMedic,
                ResponderVisibilityScope.PnpAndMedic,
                ResponderVisibilityScope.AllResponders
            ],
            ResponderUnitType.FIRE =>
            [
                ResponderVisibilityScope.FireOnly,
                ResponderVisibilityScope.FireAndMedic,
                ResponderVisibilityScope.FireAndPnp,
                ResponderVisibilityScope.AllResponders
            ],
            ResponderUnitType.PNP or ResponderUnitType.Security =>
            [
                ResponderVisibilityScope.PnpOnly,
                ResponderVisibilityScope.PnpAndMedic,
                ResponderVisibilityScope.FireAndPnp,
                ResponderVisibilityScope.AllResponders
            ],
            _ => []
        };

    private static (string Tok0, string? Tok1, string? Tok2, string? Tok3) ResolveUnitTokenTuple(ResponderUnitType unit) =>
        unit switch
        {
            ResponderUnitType.RHU => ("RHU", "MEDIC", "EMS", "HEALTH"),
            ResponderUnitType.FIRE => ("FIRE", "BFP", null, null),
            ResponderUnitType.PNP or ResponderUnitType.Security => ("PNP", "POLICE", "SECURITY", null),
            _ => (string.Empty, null, null, null)
        };
}
