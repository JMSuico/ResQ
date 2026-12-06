// [Layer: Backend/Services/Implementations]
// Responsibility: Encapsulates alert notifications, system broadcasts, and read tracking using Universal Lambdas (=>).
// DO NOT expose raw repository or database references across service contracts. Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class AlertService(
    IAlertRepository alertRepo,
    IReportRepository reportRepo,
    IAuditLogRepository auditRepo,
    IUserRepository userRepo,
    IWebHostEnvironment? env = null) : IAlertService
{
    public async Task<List<AlertResponse>> GetAlertsAsync(Guid userId, CancellationToken ct = default) =>
        await LoadAlertsInternalAsync(userId, ct);

    public async Task<object> CreateBroadcastAsync(Guid adminId, CreateAlertBroadcastRequest request, CancellationToken ct = default) =>
        await ExecuteBroadcastInternalAsync(adminId, request, ct);

    public async Task MarkReadAsync(Guid userId, string reportId, CancellationToken ct = default) =>
        await ExecuteMarkReadInternalAsync(userId, reportId, ct);

    public async Task<int> MarkAllReadAsync(Guid userId, CancellationToken ct = default)
    {
        if (userId == Guid.Empty)
        {
            return 0;
        }

        User? activeUser = await userRepo.GetByIdAsync(userId, ct);
        List<Report> visibleReports = (await LoadCandidateReportsForUserAsync(activeUser, ct))
            .Where(r => IsReportVisibleInRoleAlerts(r, activeUser))
            .ToList();
        return await alertRepo.MarkAllAsReadAsync(userId, visibleReports.Select(r => r.Id), ct);
    }

    private async Task<List<AlertResponse>> LoadAlertsInternalAsync(Guid userId, CancellationToken ct)
    {
        User? activeUser = userId != Guid.Empty ? await userRepo.GetByIdAsync(userId, ct) : null;
        List<Report> reports = await LoadCandidateReportsForUserAsync(activeUser, ct);
        List<AlertReadState> readStates = userId != Guid.Empty
            ? await alertRepo.GetUserAlertsAsync(userId, ct)
            : [];
        HashSet<Guid> readReportIds = readStates.Where(s => s.IsRead).Select(s => s.ReportId).ToHashSet();

        return reports
            .Where(r => IsReportVisibleInRoleAlerts(r, activeUser))
            .Select(r => (Report: r, LatestTimestamp: ResolveLatestMilestoneTimestamp(r)))
            .OrderByDescending(x => x.LatestTimestamp)
            .Take(25)
            .Select(x =>
            {
                Report r = x.Report;
                var (audience, targetUnit) = ResolveAlertTargetScope(r, activeUser);
                ReportStatus safeStatus = Enum.IsDefined(r.Status) ? r.Status : ReportStatus.Reported;
                return new AlertResponse(
                    r.Id,
                    r.ReferenceCode,
                    r.Title,
                    Enum.IsDefined(r.Category) ? r.Category : IncidentCategory.VehicularAccident,
                    Enum.IsDefined(r.Severity) ? r.Severity : IncidentSeverity.Medium,
                    safeStatus,
                    x.LatestTimestamp,
                    readReportIds.Contains(r.Id),
                    !string.IsNullOrWhiteSpace(r.ImageCapturePath),
                    !string.IsNullOrWhiteSpace(r.ImageCapturePath) ? $"/api/reports/{r.Id}/image" : null,
                    audience,
                    targetUnit,
                    r.ReporterId,
                    safeStatus.ToString()
                );
            })
            .ToList();
    }

    private Task<List<Report>> LoadCandidateReportsForUserAsync(User? activeUser, CancellationToken ct) =>
        activeUser?.Role switch
        {
            UserRole.Responder => reportRepo.GetVisibleToResponderAsync(activeUser.Unit, ct),
            UserRole.Civilian => reportRepo.GetVisibleToCivilianAsync(activeUser.Id, ct),
            _ => reportRepo.GetAllAsync(ct)
        };

    private static DateTime ResolveLatestMilestoneTimestamp(Report r) =>
        new DateTime?[] { r.CreatedAt, r.VerifiedAt, r.ResolvedAt, r.ClosedAt }
            .Where(d => d.HasValue)
            .Select(d => d!.Value)
            .DefaultIfEmpty(r.CreatedAt)
            .Max();

    private static bool IsMunicipalBroadcast(Report report) =>
        report.ReferenceCode.StartsWith("BRD-", StringComparison.OrdinalIgnoreCase);

    private static string NormalizeResponderUnit(ResponderUnitType? unit) =>
        unit switch
        {
            ResponderUnitType.RHU => "RHU",
            ResponderUnitType.FIRE => "FIRE",
            ResponderUnitType.PNP or ResponderUnitType.Security => "PNP",
            ResponderUnitType.LDRRMO => "LDRRMO",
            _ => string.Empty
        };

    private static bool MatchesResponderUnit(Report report, ResponderUnitType unit) =>
        unit != ResponderUnitType.None &&
        (IsMunicipalBroadcast(report)
            ? unit is ResponderUnitType.RHU or ResponderUnitType.FIRE or ResponderUnitType.PNP or ResponderUnitType.Security or ResponderUnitType.LDRRMO
            : ReportRepository.IsVisibleToResponder(report, unit));

    private static bool IsReportVisibleInRoleAlerts(Report report, User? activeUser)
    {
        if (activeUser is null)
        {
            return IsMunicipalBroadcast(report);
        }

        return activeUser.Role switch
        {
            UserRole.LDRRMO_Admin => true,
            UserRole.Responder => MatchesResponderUnit(report, activeUser.Unit),
            UserRole.Civilian => report.ReporterId == activeUser.Id
                || IsMunicipalBroadcast(report)
                || ReportRepository.ResolveEffectiveVisibilityScope(report) == ResponderVisibilityScope.AllResponders,
            _ => false
        };
    }

    private static (string Audience, string TargetUnit) ResolveAlertTargetScope(Report report, User? activeUser)
    {
        if (activeUser is null)
        {
            return ("CIVILIAN", "CIVILIAN");
        }

        return activeUser.Role switch
        {
            UserRole.LDRRMO_Admin => ("ADMIN", "LDRRMO"),
            UserRole.Responder => NormalizeResponderUnit(activeUser.Unit) is var unit && !string.IsNullOrEmpty(unit)
                ? ($"RESPONDER_{unit}", unit)
                : ("RESPONDER", string.Empty),
            UserRole.Civilian => ("CIVILIAN", "CIVILIAN"),
            _ => ("CIVILIAN", "CIVILIAN")
        };
    }

    private async Task<object> ExecuteBroadcastInternalAsync(Guid adminId, CreateAlertBroadcastRequest request, CancellationToken ct)
    {
        var adminUser = adminId != Guid.Empty ? await userRepo.GetByIdAsync(adminId, ct) : null;
        if (adminUser == null)
        {
            adminUser = (await userRepo.SearchUsersAsync(null, UserRole.LDRRMO_Admin, null, null, 1, 1, ct)).FirstOrDefault()
                        ?? (await userRepo.GetAllAsync(ct)).FirstOrDefault();
            if (adminUser == null)
            {
                throw new InvalidOperationException("No persisted user account is available to author municipal broadcasts.");
            }
            adminId = adminUser.Id;
        }

        var reportId = Guid.NewGuid();
        string reportsDir = Path.Combine(env?.ContentRootPath ?? Directory.GetCurrentDirectory(), "server-data", "uploads", "reports");
        string? imagePath = !string.IsNullOrWhiteSpace(request.ImageDataUrl)
            ? await CaptureStorageHelper.SaveCaptureDataUrlAsync(request.ImageDataUrl, reportsDir, "BROADCAST", ct)
            : null;
        var sev = Enum.TryParse<IncidentSeverity>(request.Severity, true, out var parsedSev) ? parsedSev : IncidentSeverity.High;
        var report = new Report
        {
            Id = reportId,
            ReferenceCode = $"BRD-{DateTime.UtcNow:yyyyMMdd}-{Guid.NewGuid().ToString()[..4].ToUpperInvariant()}",
            ReporterId = adminId,
            ReporterName = adminUser?.FullName ?? "LDRRMO Command Center",
            ReporterRole = UserRole.LDRRMO_Admin,
            Title = InputSanitizer.Sanitize(request.Title.Trim()),
            Note = InputSanitizer.Sanitize((request.Message + (!string.IsNullOrWhiteSpace(request.ExternalLink) ? $" (External: {request.ExternalLink})" : "")).Trim()),
            Category = IncidentCategory.CrimeOrSecurity,
            Severity = sev,
            Status = ReportStatus.Verified,
            Latitude = 8.5147,
            Longitude = 123.2842,
            LocationLabel = "Katipunan Municipal Command Broadcast (7109)",
            ImageCapturePath = imagePath,
            VisibilityScope = ResponderVisibilityScope.AllResponders,
            CreatedAt = DateTime.UtcNow,
            VerifiedAt = DateTime.UtcNow
        };

        await reportRepo.AddAsync(report, ct);

        if (adminId != Guid.Empty)
        {
            await alertRepo.MarkAsReadAsync(adminId, reportId, ct);
        }

        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string action = "ALERT_BROADCAST_DISPATCHED";
        string payload = $"AlertId: {reportId}, Code: {report.ReferenceCode}, Title: {report.Title}, Severity: {report.Severity}";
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

        return new { message = "Broadcast successfully dispatched to all operational units and civilians.", alertId = reportId.ToString() };
    }

    private async Task ExecuteMarkReadInternalAsync(Guid userId, string reportId, CancellationToken ct)
    {
        if (Guid.TryParse(reportId, out var parsedGuid) && userId != Guid.Empty)
        {
            await alertRepo.MarkAsReadAsync(userId, parsedGuid, ct);
        }
    }
}
