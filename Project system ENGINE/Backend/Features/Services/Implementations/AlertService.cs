// [Layer: Backend/Services/Implementations]
// Responsibility: Encapsulates alert notifications, system broadcasts, and read tracking using Universal Lambdas (=>).
// DO NOT expose raw repository or database references across service contracts. Zero emojis.

using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.IncidentVision;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class AlertService(
    IAlertRepository alertRepo,
    IReportRepository reportRepo,
    IAuditLogRepository auditRepo,
    IUserRepository userRepo,
    IWebHostEnvironment? env = null,
    AppDbContext? db = null,
    ITacticalRealtimePublisher? realtimePublisher = null) : IAlertService
{
    private const string DefaultNonIncidentWarningMessage =
        "Warning: Non-incident, selfie, groupie, or joke images are not permitted for emergency dispatch.";

    public async Task<List<AlertResponse>> GetAlertsAsync(Guid userId, CancellationToken ct = default) =>
        await LoadAlertsInternalAsync(userId, ct);

    public async Task<object> CreateBroadcastAsync(Guid adminId, CreateAlertBroadcastRequest request, CancellationToken ct = default) =>
        await ExecuteBroadcastInternalAsync(adminId, request, ct);

    public Task MarkReadAsync(Guid userId, string reportId, CancellationToken ct = default) =>
        ExecuteMarkReadInternalAsync(userId, reportId, ct);

    public Task<bool> TryMarkReadAsync(Guid userId, string reportId, CancellationToken ct = default) =>
        ExecuteMarkReadInternalAsync(userId, reportId, ct);

    public async Task<(bool Success, bool Forbidden, bool NotFound, string? Error, Guid? AlertId)> SendNonIncidentWarningAsync(
        Guid callerId,
        UserRole callerRole,
        CivilianNonIncidentWarningRequest request,
        CancellationToken ct = default) =>
        await ExecuteNonIncidentWarningInternalAsync(callerId, callerRole, request, ct);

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
                bool isNonIncidentWarning =
                    r.ReferenceCode.StartsWith("WRN-", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(r.PointerIconType?.Trim(), "non-incident", StringComparison.OrdinalIgnoreCase) ||
                    safeStatus == ReportStatus.Rejected;
                string? alertMessage = isNonIncidentWarning
                    ? (string.IsNullOrWhiteSpace(r.ClosureSummary)
                        ? DefaultNonIncidentWarningMessage
                        : r.ClosureSummary)
                    : (IsMunicipalBroadcast(r) && !string.IsNullOrWhiteSpace(r.Note)
                        ? InputSanitizer.Sanitize(r.Note).Trim()
                        : null);
                string? aiVerificationStatus = ExtractAlertAiVerificationStatus(r, isNonIncidentWarning);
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
                    safeStatus.ToString(),
                    Message: alertMessage,
                    AiVerificationStatus: aiVerificationStatus,
                    IsNonIncidentWarning: isNonIncidentWarning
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
                || IsMunicipalBroadcast(report),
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

        if (realtimePublisher is not null)
        {
            var alertDto = new AlertResponse(
                ReportId: report.Id,
                ReferenceCode: report.ReferenceCode,
                Title: report.Title,
                Category: report.Category,
                Severity: report.Severity,
                Status: report.Status,
                Timestamp: report.VerifiedAt ?? report.CreatedAt,
                IsRead: false,
                HasImage: !string.IsNullOrWhiteSpace(report.ImageCapturePath),
                ImageUrl: !string.IsNullOrWhiteSpace(report.ImageCapturePath) ? $"/api/reports/{report.Id}/image" : null,
                TargetAudience: "ALL",
                TargetUnit: "ALL",
                ReporterId: report.ReporterId,
                MilestoneStatus: report.Status.ToString(),
                Message: report.Note,
                AiVerificationStatus: null,
                IsNonIncidentWarning: false
            );
            await realtimePublisher.PublishAlertBroadcastAsync(alertDto, ct);
        }

        return new { message = "Broadcast successfully dispatched to all operational units and civilians.", alertId = reportId.ToString() };
    }

    private async Task<bool> ExecuteMarkReadInternalAsync(Guid userId, string reportId, CancellationToken ct)
    {
        if (userId == Guid.Empty || !Guid.TryParse(reportId, out Guid parsedGuid) || parsedGuid == Guid.Empty)
        {
            return false;
        }

        Report? report = await reportRepo.GetByIdAsync(parsedGuid, ct);
        if (report is null)
        {
            return false;
        }

        await alertRepo.MarkAsReadAsync(userId, parsedGuid, ct);
        return true;
    }

    private async Task<(bool Success, bool Forbidden, bool NotFound, string? Error, Guid? AlertId)> ExecuteNonIncidentWarningInternalAsync(
        Guid callerId,
        UserRole callerRole,
        CivilianNonIncidentWarningRequest? request,
        CancellationToken ct)
    {
        request ??= new CivilianNonIncidentWarningRequest();
        string sanitizedWarning = BuildSanitizedNonIncidentWarningMessage(request.Reason, request.ImageSummary);
        DateTime now = DateTime.UtcNow;

        if (request.ReportId.HasValue && request.ReportId.Value != Guid.Empty)
        {
            if (callerRole != UserRole.LDRRMO_Admin)
            {
                return (false, true, false, "Only LDRRMO Administrators may issue a non-incident warning for an existing report.", null);
            }

            Report? report = await reportRepo.GetByIdAsync(request.ReportId.Value, ct);
            if (report is null)
            {
                return (false, false, true, "Report not found.", null);
            }

            if (report.Status is ReportStatus.Closed or ReportStatus.Resolved)
            {
                throw new InvalidOperationException($"Cannot issue a non-incident warning for a report that is already {report.Status}.");
            }

            await ReleaseDispatchesAndUnitsForRejectedReportAsync(report, now, ct);

            report.Status = ReportStatus.Rejected;
            report.ClosedAt = now;
            report.PointerIconType = "non-incident";
            report.VisibilityScope = ResponderVisibilityScope.UnassignedOrAdminOnly;
            report.ClosureSummary = sanitizedWarning;
            report.RecommendedAgencyUnit = "LDRRMO Triage (Non-Incident)";
            report.ClaudeIncidentCategory = "NonIncident";
            report.RequiresManualVerification = false;
            report.AllocatedUnitId = null;
            report.AllocatedUnitCode = null;
            report.AllocatedUnit = null;

            await reportRepo.UpdateAsync(report, ct);
            await alertRepo.ResetReadStatesForReportAsync(report.Id, ct);

            await AppendAuditLogAsync(
                callerId,
                "CIVILIAN_NON_INCIDENT_WARNING_SENT",
                $"ReportId: {report.Id}, Code: {report.ReferenceCode}, ReporterId: {report.ReporterId}, Reason: {Truncate(sanitizedWarning, 300)}",
                ct);

            if (realtimePublisher is not null)
            {
                await realtimePublisher.PublishAlertBroadcastAsync(
                    new AlertResponse(
                        ReportId: report.Id,
                        ReferenceCode: report.ReferenceCode,
                        Title: report.Title,
                        Category: Enum.IsDefined(report.Category) ? report.Category : IncidentCategory.VehicularAccident,
                        Severity: Enum.IsDefined(report.Severity) ? report.Severity : IncidentSeverity.Medium,
                        Status: report.Status,
                        Timestamp: now,
                        IsRead: false,
                        HasImage: !string.IsNullOrWhiteSpace(report.ImageCapturePath),
                        ImageUrl: !string.IsNullOrWhiteSpace(report.ImageCapturePath) ? $"/api/reports/{report.Id}/image" : null,
                        TargetAudience: "CIVILIAN",
                        TargetUnit: "CIVILIAN",
                        ReporterId: report.ReporterId,
                        MilestoneStatus: report.Status.ToString(),
                        Message: sanitizedWarning,
                        AiVerificationStatus: ExtractAlertAiVerificationStatus(report, true),
                        IsNonIncidentWarning: true),
                    ct);
                await realtimePublisher.PublishReportUpdatedAsync(ReportService.MapToResponse(report), ct);
            }

            return (true, false, false, null, report.Id);
        }

        if (callerId == Guid.Empty)
        {
            return (false, true, false, "Authentication required to record a civilian non-incident warning.", null);
        }

        if (callerRole == UserRole.LDRRMO_Admin)
        {
            return (false, false, false, "ReportId is required when an administrator issues a non-incident warning.", null);
        }

        if (callerRole != UserRole.Civilian)
        {
            return (false, true, false, "Only authenticated Civilians may record pre-submit non-incident warnings.", null);
        }

        User? callerUser = await userRepo.GetByIdAsync(callerId, ct);
        Guid warningId = Guid.NewGuid();
        string refCode = $"WRN-{now:yyyyMMdd}-{Guid.NewGuid():N}"[..20].ToUpperInvariant();

        var warningReport = new Report
        {
            Id = warningId,
            ReferenceCode = refCode,
            ReporterId = callerId,
            ReporterName = Truncate(callerUser?.FullName ?? "Resident", 150),
            ReporterRole = UserRole.Civilian,
            Title = "Warning: Non-Incident Image Detected",
            Note = sanitizedWarning,
            Category = IncidentCategory.CrimeOrSecurity,
            Severity = IncidentSeverity.Low,
            Status = ReportStatus.Rejected,
            Latitude = 0,
            Longitude = 0,
            LocationLabel = "Pre-Submit AI Triage Guard",
            RequiresManualVerification = false,
            RecommendedAgencyUnit = "LDRRMO Triage (Non-Incident)",
            PointerIconType = "non-incident",
            ClaudeIncidentCategory = "NonIncident",
            ClosureSummary = sanitizedWarning,
            VisibilityScope = ResponderVisibilityScope.UnassignedOrAdminOnly,
            CreatedAt = now,
            ClosedAt = now
        };

        await reportRepo.AddAsync(warningReport, ct);

        await AppendAuditLogAsync(
            callerId,
            "CIVILIAN_NON_INCIDENT_WARNING_SENT",
            $"AlertId: {warningId}, Code: {refCode}, ReporterId: {callerId}, PreSubmit: true, Reason: {Truncate(sanitizedWarning, 300)}",
            ct);

        return (true, false, false, null, warningId);
    }

    private async Task ReleaseDispatchesAndUnitsForRejectedReportAsync(Report report, DateTime now, CancellationToken ct)
    {
        if (db is null)
        {
            return;
        }

        List<DispatchRequestRecord> reportDispatches = await db.DispatchRequests
            .Where(d => d.IncidentId == report.Id)
            .ToListAsync(ct);

        HashSet<Guid> unitIdsToCheck = [];
        if (report.AllocatedUnitId.HasValue && report.AllocatedUnitId.Value != Guid.Empty)
        {
            unitIdsToCheck.Add(report.AllocatedUnitId.Value);
        }

        foreach (DispatchRequestRecord dispatch in reportDispatches)
        {
            if (!DispatchAllocationHelper.IsTerminalDispatchStatus(dispatch.Status))
            {
                dispatch.Status = "CLOSED";
                dispatch.UpdatedAtUtc = now;

                if (dispatch.AllocatedUnitId.HasValue && dispatch.AllocatedUnitId.Value != Guid.Empty)
                {
                    unitIdsToCheck.Add(dispatch.AllocatedUnitId.Value);
                }
            }
        }

        if (unitIdsToCheck.Count == 0)
        {
            return;
        }

        List<DutyUnit> units = await db.DutyUnits
            .Where(u => unitIdsToCheck.Contains(u.Id))
            .ToListAsync(ct);

        if (report.AllocatedUnit is not null &&
            unitIdsToCheck.Contains(report.AllocatedUnit.Id) &&
            units.All(u => u.Id != report.AllocatedUnit.Id))
        {
            units.Add(report.AllocatedUnit);
        }

        foreach (DutyUnit unit in units)
        {
            if (unit.Status == DutyStatus.OnDuty || unit.Status == DutyStatus.OffDuty)
            {
                continue;
            }

            bool activeElsewhere = await DispatchAllocationHelper.IsUnitActiveElsewhereAsync(db, unit.Id, report.Id, ct);
            if (!activeElsewhere)
            {
                unit.Status = DutyStatus.OnDuty;
                unit.UpdatedAt = now;
            }
        }
    }

    private async Task AppendAuditLogAsync(Guid actorUserId, string action, string payload, CancellationToken ct)
    {
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string newHash = AuditHelper.ComputeChainedHash(prevHash, now, actorUserId, action, payload);

        await auditRepo.AddAsync(new AuditLog
        {
            ActorUserId = actorUserId == Guid.Empty ? null : actorUserId,
            Action = action,
            TargetEntity = nameof(Report),
            Payload = payload,
            PreviousHash = prevHash,
            CurrentHash = newHash,
            Timestamp = now
        }, ct);
    }

    private static string BuildSanitizedNonIncidentWarningMessage(string? reason, string? imageSummary)
    {
        string cleanReason = InputSanitizer.Sanitize(reason)?.Trim() ?? string.Empty;
        string cleanSummary = InputSanitizer.Sanitize(imageSummary)?.Trim() ?? string.Empty;

        string combined = !string.IsNullOrWhiteSpace(cleanReason)
            ? (!string.IsNullOrWhiteSpace(cleanSummary) && !cleanReason.Contains(cleanSummary, StringComparison.OrdinalIgnoreCase)
                ? $"{cleanReason} ({cleanSummary})"
                : cleanReason)
            : (!string.IsNullOrWhiteSpace(cleanSummary)
                ? $"Warning: Non-incident image detected ({cleanSummary}). Selfie, groupie, or joke images are not permitted for emergency dispatch."
                : DefaultNonIncidentWarningMessage);

        return Truncate(combined, 1000);
    }

    private static string? ExtractAlertAiVerificationStatus(Report report, bool isNonIncidentWarning)
    {
        if (!string.IsNullOrWhiteSpace(report.AiAnalysisJson))
        {
            try
            {
                using var doc = JsonDocument.Parse(report.AiAnalysisJson);
                if (doc.RootElement.TryGetProperty("verificationStatus", out JsonElement statusProp) &&
                    statusProp.ValueKind == JsonValueKind.String &&
                    !string.IsNullOrWhiteSpace(statusProp.GetString()))
                {
                    return statusProp.GetString();
                }
            }
            catch (JsonException)
            {
                // Ignore malformed historical JSON and fall back cleanly.
            }
        }

        return isNonIncidentWarning
            ? ClaudeIncidentAutoApprovalStrategy.StatusNonIncidentFlagged
            : null;
    }

    private static string Truncate(string value, int maxLength) =>
        value.Length > maxLength ? value[..maxLength] : value;
}
