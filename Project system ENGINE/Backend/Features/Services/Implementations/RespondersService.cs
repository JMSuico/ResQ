// [Layer: Backend/Services/Implementations]
// Responsibility: Implements responder fleet operations, status updates, and blotter telemetry using Universal Lambdas (=>).
// Zero emojis.

using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.DBInfrastructure;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class RespondersService(
    IDutyUnitRepository unitRepo,
    IIncidentFixtureRepository fixtureRepo,
    IAuditLogRepository auditRepo,
    AppDbContext db,
    ITacticalRealtimePublisher? realtimePublisher = null) : IResponderOpsService
{
    public async Task<List<DutyUnitResponse>> GetRosterAsync(ResponderUnitType? agency, CancellationToken ct = default)
    {
        List<DutyUnit> units = await unitRepo.GetAllAsync(ct);
        if (units.Count == 0 && await DatabaseSeeder.EnsureDefaultFieldUnitsSeededAsync(db, ct))
            units = await unitRepo.GetAllAsync(ct);

        return units
            .Where(d =>
                d.Agency != ResponderUnitType.LDRRMO &&
                d.Agency != ResponderUnitType.None &&
                (agency == null || agency == ResponderUnitType.None || d.Agency == agency.Value))
            .Select(MapDutyUnitToResponse)
            .ToList();
    }

    public async Task<(bool Success, string? Error, DutyUnitResponse? Unit)> UpdateDutyStatusAsync(UpdateDutyStatusRequest request, Guid? userId = null, CancellationToken ct = default) =>
        await ResolveUnitForUpdateAsync(request, userId, ct) is { } unit
            ? await MutateDutyStatusAsync(unit, request.Status, userId, ct)
            : (false, "Target duty unit could not be located.", null);

    public async Task<(bool Success, string? Error)> UpdateUnitStatusAsync(Guid unitId, DutyStatus status, CancellationToken ct = default) =>
        await unitRepo.GetByIdAsync(unitId, ct) is { } unit
            ? await MutateUnitStatusOnlyAsync(unit, status, ct)
            : (false, "Unit not found.");

    public async Task<(bool Success, string? Error, BlotterResponse? Blotter)> FileBlotterAsync(CreateBlotterRequest request, Guid? userId = null, CancellationToken ct = default) =>
        await ExecuteBlotterSaveAsync(request, userId, ct);

    public async Task<ResponderUnitType> ResolveUserUnitAsync(Guid userId, CancellationToken ct = default) =>
        userId == Guid.Empty || db is null
            ? ResponderUnitType.None
            : await db.Users.AsNoTracking().Where(u => u.Id == userId).Select(u => u.Unit).FirstOrDefaultAsync(ct);

    public async Task<List<BlotterResponse>> GetBlotterEntriesAsync(Guid? reportId = null, CancellationToken ct = default) =>
        (await db.PoliceBlotterEntries
            .Where(b => reportId == null || b.ReportId == reportId)
            .OrderByDescending(b => b.CreatedAt)
            .ToListAsync(ct))
            .Select(MapToBlotterResponse)
            .ToList();

    public async Task<List<HydrantResponse>> GetHydrantsAsync(CancellationToken ct = default) =>
        (await fixtureRepo.GetAllActiveAsync(ct))
            .Where(f => f.AssignedUnitType == ResponderUnitType.FIRE || f.FixtureCode.StartsWith("HYD-", StringComparison.OrdinalIgnoreCase))
            .Select(MapToHydrantResponse)
            .ToList();

    public async Task<List<ColleagueResponderDto>> GetUnitColleaguesAsync(
        ResponderUnitType callerUnit,
        UserRole callerRole,
        string? query = null,
        ResponderUnitType? requestedAgency = null,
        CancellationToken ct = default)
    {
        if (callerRole == UserRole.Civilian)
            return [];

        ResponderUnitType? filterUnit;
        if (callerRole == UserRole.Responder)
        {
            if (callerUnit == ResponderUnitType.None)
                return [];
            filterUnit = callerUnit;
        }
        else if (callerRole == UserRole.LDRRMO_Admin)
        {
            ResponderUnitType effective = requestedAgency ?? callerUnit;
            filterUnit = effective == ResponderUnitType.None ? null : effective;
        }
        else
        {
            return [];
        }

        IQueryable<User> usersQuery = db.Users
            .AsNoTracking()
            .Where(u => u.Role == UserRole.Responder && !u.IsDeleted && u.Status == AccountStatus.Verified);

        if (filterUnit.HasValue)
            usersQuery = usersQuery.Where(u => u.Unit == filterUnit.Value);

        if (!string.IsNullOrWhiteSpace(query))
        {
            string q = query.Trim().ToLower();
            usersQuery = usersQuery.Where(u =>
                u.FullName.ToLower().Contains(q) ||
                u.DisplayName.ToLower().Contains(q) ||
                u.Email.ToLower().Contains(q) ||
                u.RankOrTitle.ToLower().Contains(q) ||
                u.EmployeeOrResidentId.ToLower().Contains(q));
        }

        List<User> matchedUsers = await usersQuery
            .OrderBy(u => u.FullName)
            .Take(100)
            .ToListAsync(ct);

        return matchedUsers
            .Select(u => new ColleagueResponderDto(
                u.Id,
                u.FullName,
                u.EffectiveDisplayName,
                u.Email,
                u.Unit,
                u.RankOrTitle,
                u.EmployeeOrResidentId))
            .ToList();
    }

    private async Task<DutyUnit?> ResolveUnitForUpdateAsync(UpdateDutyStatusRequest request, Guid? userId, CancellationToken ct)
    {
        if (request.UnitId.HasValue)
            return await unitRepo.GetByIdAsync(request.UnitId.Value, ct);

        if (!string.IsNullOrWhiteSpace(request.UnitCode))
        {
            await DatabaseSeeder.EnsureDefaultFieldUnitsSeededAsync(db, ct);
            return db is not null
                ? await db.DutyUnits.FirstOrDefaultAsync(u => u.UnitCode == request.UnitCode, ct)
                : null;
        }

        if (userId.HasValue)
            return await ResolveUnitByUserIdAsync(userId.Value, ct);

        await DatabaseSeeder.EnsureDefaultFieldUnitsSeededAsync(db, ct);
        return db is not null
            ? await db.DutyUnits.FirstOrDefaultAsync(ct)
            : null;
    }

    private async Task<DutyUnit?> ResolveUnitByUserIdAsync(Guid userId, CancellationToken ct)
    {
        if (db is null)
            return null;

        if (await db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct) is not { } user)
            return null;

        await DatabaseSeeder.EnsureDefaultFieldUnitsSeededAsync(db, ct);

        return await db.DutyUnits
            .Where(d => d.Agency == user.Unit)
            .OrderBy(d => d.Status == DutyStatus.OnDuty ? 0 : d.Status == DutyStatus.Standby ? 1 : 2)
            .ThenBy(d => d.UnitCode)
            .FirstOrDefaultAsync(ct);
    }

    private async Task<(bool Success, string? Error, DutyUnitResponse? Unit)> MutateDutyStatusAsync(DutyUnit unit, DutyStatus status, Guid? actorId, CancellationToken ct)
    {
        unit.Status = status;
        unit.UpdatedAt = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        await AppendAuditLogAsync(actorId, "DUTY_STATUS_UPDATED", nameof(DutyUnit), $"Unit: {unit.UnitCode}, Status: {status}", ct);
        DutyUnitResponse unitDto = MapDutyUnitToResponse(unit);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishDutyUnitStatusChangedAsync(unitDto, ct);
        }
        return (true, null, unitDto);
    }

    private async Task<(bool Success, string? Error)> MutateUnitStatusOnlyAsync(DutyUnit unit, DutyStatus status, CancellationToken ct)
    {
        unit.Status = status;
        unit.UpdatedAt = DateTime.UtcNow;
        await unitRepo.UpdateStatusAsync(unit.Id, status, ct);
        await AppendAuditLogAsync(null, "DUTY_STATUS_UPDATED", nameof(DutyUnit), $"Unit: {unit.UnitCode}, Status: {status}", ct);
        if (realtimePublisher is not null)
        {
            await realtimePublisher.PublishDutyUnitStatusChangedAsync(MapDutyUnitToResponse(unit), ct);
        }
        return (true, null);
    }

    private async Task<(bool Success, string? Error, BlotterResponse? Blotter)> ExecuteBlotterSaveAsync(CreateBlotterRequest request, Guid? userId, CancellationToken ct)
    {
        var blotterNum = $"BLOTTER-{DateTime.UtcNow:yyyy}-{Guid.NewGuid().ToString()[..6].ToUpperInvariant()}";
        var incidentTime = request.IncidentDateTime.HasValue
            ? (request.IncidentDateTime.Value.Kind switch
            {
                DateTimeKind.Utc => request.IncidentDateTime.Value,
                DateTimeKind.Local => request.IncidentDateTime.Value.ToUniversalTime(),
                _ => DateTime.SpecifyKind(request.IncidentDateTime.Value, DateTimeKind.Utc)
            })
            : DateTime.UtcNow;
        var seal = ComputeBlotterSeal(blotterNum, incidentTime, request.NarrativeStatement, request.InvestigatingOfficerBadge ?? string.Empty);

        var entry = new PoliceBlotterEntry
        {
            BlotterNumber = blotterNum,
            ReportId = request.ReportId,
            IncidentClassification = InputSanitizer.Sanitize(request.IncidentClassification),
            ComplainantName = InputSanitizer.Sanitize(request.ComplainantName),
            ComplainantContact = InputSanitizer.Sanitize(request.ComplainantContact ?? string.Empty),
            ComplainantAddress = InputSanitizer.Sanitize(request.ComplainantAddress ?? string.Empty),
            SuspectName = InputSanitizer.Sanitize(request.SuspectName ?? string.Empty),
            SuspectDescription = InputSanitizer.Sanitize(request.SuspectDescription ?? string.Empty),
            IsSuspectEscaping = request.IsSuspectEscaping,
            Witnesses = InputSanitizer.Sanitize(request.Witnesses ?? string.Empty),
            NarrativeStatement = InputSanitizer.Sanitize(request.NarrativeStatement),
            IncidentLocation = InputSanitizer.Sanitize(request.IncidentLocation),
            IncidentDateTime = incidentTime,
            InvestigatingOfficerName = InputSanitizer.Sanitize(request.InvestigatingOfficerName ?? "Desk Officer"),
            InvestigatingOfficerBadge = InputSanitizer.Sanitize(request.InvestigatingOfficerBadge ?? "PNP-OFFICER"),
            Station = InputSanitizer.Sanitize(request.Station ?? "Katipunan Municipal Police Station"),
            CryptographicSeal = seal,
            CreatedAt = DateTime.UtcNow
        };

        if (!entry.ReportId.HasValue || entry.IsSuspectEscaping)
        {
            string titlePrefix = entry.IsSuspectEscaping ? "[SUSPECT ESCAPING]" : "[POLICE BLOTTER]";
            string suspectLabel = string.IsNullOrWhiteSpace(entry.SuspectName) ? "Unidentified Suspect" : entry.SuspectName;
            double reportLat = OpenLocationCodeHelper.KatipunanReferenceLatitude;
            double reportLng = OpenLocationCodeHelper.KatipunanReferenceLongitude;
            if (entry.ReportId is { } sourceReportId && sourceReportId != Guid.Empty)
            {
                Report? sourceReport = await db.Reports
                    .AsNoTracking()
                    .FirstOrDefaultAsync(r => r.Id == sourceReportId, ct);
                if (sourceReport is not null)
                {
                    double candidateLat = sourceReport.CurrentLatitude ?? sourceReport.Latitude;
                    double candidateLng = sourceReport.CurrentLongitude ?? sourceReport.Longitude;
                    if (OpenLocationCodeHelper.IsValidWgs84Coordinate(candidateLat, candidateLng))
                    {
                        reportLat = candidateLat;
                        reportLng = candidateLng;
                    }
                }
            }

            var blotterReport = new Report
            {
                Id = Guid.NewGuid(),
                ReferenceCode = $"BLT-{DateTime.UtcNow:yyyyMMdd}-{Guid.NewGuid():N}"[..22].ToUpperInvariant(),
                ReporterId = userId ?? Guid.Empty,
                ReporterName = entry.InvestigatingOfficerName,
                ReporterRole = UserRole.Responder,
                Title = $"{titlePrefix} {entry.IncidentClassification} ({entry.BlotterNumber})",
                Note = $"Blotter: {entry.BlotterNumber} | Suspect: {suspectLabel} | Escaping: {(entry.IsSuspectEscaping ? "YES - ACTIVE PURSUIT" : "NO")} | {entry.NarrativeStatement}",
                Category = IncidentCategory.CrimeOrSecurity,
                Severity = entry.IsSuspectEscaping ? IncidentSeverity.Critical : IncidentSeverity.High,
                Status = ReportStatus.Verified,
                VisibilityScope = ResponderVisibilityScope.PnpOnly,
                Latitude = reportLat,
                Longitude = reportLng,
                LocationLabel = OpenLocationCodeHelper.FormatWithPlusCode(reportLat, reportLng, entry.IncidentLocation),
                RecommendedAgencyUnit = "PNP Police",
                CreatedAt = entry.CreatedAt,
                VerifiedAt = entry.CreatedAt
            };
            await db.Reports.AddAsync(blotterReport, ct);
            entry.ReportId ??= blotterReport.Id;
        }

        await db.PoliceBlotterEntries.AddAsync(entry, ct);
        await db.SaveChangesAsync(ct);
        await AppendAuditLogAsync(userId, "BLOTTER_ENTRY_FILED", nameof(PoliceBlotterEntry), $"Number: {entry.BlotterNumber}, Escaping: {entry.IsSuspectEscaping}, Seal: {entry.CryptographicSeal}", ct);
        return (true, null, MapToBlotterResponse(entry));
    }

    private async Task AppendAuditLogAsync(Guid? actorId, string action, string entity, string payload, CancellationToken ct)
    {
        var prevHash = await auditRepo.GetLatestHashAsync(ct);
        var now = DateTime.UtcNow;
        var newHash = AuditHelper.ComputeChainedHash(prevHash, now, actorId, action, payload);
        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = actorId,
            Action = action,
            TargetEntity = entity,
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);
    }

    private static string ComputeBlotterSeal(string blotterNum, DateTime dt, string narrative, string badge) =>
        Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes($"{blotterNum}|{dt:O}|{narrative}|{badge}")
        )).ToLowerInvariant();

    private static DutyUnitResponse MapDutyUnitToResponse(DutyUnit d) =>
        new(d.Id, d.UnitCode, d.UnitName, d.Agency, d.CommanderName, d.Status,
            d.BaseLatitude, d.BaseLongitude, d.ContactHotline, d.ActivePersonnelCount,
            d.ShiftSchedule, d.UpdatedAt);

    private static BlotterResponse MapToBlotterResponse(PoliceBlotterEntry b) =>
        new(b.Id, b.BlotterNumber, b.ReportId, b.IncidentClassification, b.ComplainantName,
            b.ComplainantContact, b.ComplainantAddress, b.SuspectName, b.SuspectDescription,
            b.Witnesses, b.NarrativeStatement, b.IncidentLocation, b.IncidentDateTime,
            b.InvestigatingOfficerName, b.InvestigatingOfficerBadge, b.Station,
            b.CryptographicSeal, b.CreatedAt, b.IsSuspectEscaping);

    private static HydrantResponse MapToHydrantResponse(IncidentFixture f) =>
        new(f.Id, f.FixtureCode, f.Title, f.Description, f.Latitude, f.Longitude,
            ParseFlowRate(f.Description), DetermineFlowClass(ParseFlowRate(f.Description)), f.IsActive);

    private static int ParseFlowRate(string description) =>
        System.Text.RegularExpressions.Regex.Match(description, @"(\d+)\s*GPM", System.Text.RegularExpressions.RegexOptions.IgnoreCase) is { Success: true } match
            && int.TryParse(match.Groups[1].Value, out var gpm)
                ? gpm
                : 1000;

    private static string DetermineFlowClass(int gpm) =>
        gpm >= 1500 ? "Class AA (>=1500 GPM)" :
        gpm >= 1000 ? "Class A (1000-1499 GPM)" :
        gpm >= 500 ? "Class B (500-999 GPM)" : "Class C (<500 GPM)";
}
