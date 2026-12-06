// [Layer: Backend/Services/Implementations]
// Responsibility: Implements incident triage, verification, unit allocation, and severity escalation using Universal Lambdas (=>).
// Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Repositories.Interfaces;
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
    ISettingsRepository? settingsRepo = null) : ITriageService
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

        if (request.Status is ReportStatus.Responded or ReportStatus.Resolved or ReportStatus.Closed)
        {
            report.ResolvedAt ??= utcNow;
            if (request.Status is ReportStatus.Resolved or ReportStatus.Closed)
            {
                report.ClosedAt ??= utcNow;
                report.ClosureApprovalMode ??= "ADMIN_TRIAGE";
            }
            if (report.AllocatedUnitId.HasValue)
                await unitRepo.UpdateStatusAsync(report.AllocatedUnitId.Value, DutyStatus.OnDuty, ct);
        }

        await reportRepo.UpdateAsync(report, ct);
        if (alertRepo is not null)
            await alertRepo.ResetReadStatesForReportAsync(reportId, ct);

        // Audit Log
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string action = "REPORT_VERIFIED";
        string payload = $"ReportId: {reportId}, Status: {request.Status}, Severity: {report.Severity}, VerifierId: {adminId}, Note: {request.AdminNote}";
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

    public async Task<(bool Success, string? Error)> AllocateUnitAsync(Guid reportId, Guid adminId, Guid unitId, CancellationToken ct = default)
    {
        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report == null) return (false, "Report not found.");

        if (report.Status is ReportStatus.Resolved or ReportStatus.Closed or ReportStatus.Rejected)
            return (false, $"Cannot allocate a unit to a report that is already {report.Status}.");

        var unit = await unitRepo.GetByIdAsync(unitId, ct);
        if (unit == null)
        {
            var user = await userRepo.GetByIdAsync(unitId, ct);
            if (user != null && user.Unit != ResponderUnitType.None)
            {
                unit = (await unitRepo.GetAllAsync(ct)).FirstOrDefault(u => u.Agency == user.Unit);
            }
        }
        if (unit == null) throw new KeyNotFoundException("Duty unit not found.");
        if (unit.Status == DutyStatus.OffDuty) throw new InvalidOperationException($"Duty unit {unit.UnitCode} is currently OffDuty.");

        Guid? previousUnitId = report.AllocatedUnitId;
        ResponderVisibilityScope effectiveCurrent = ReportRepository.ResolveEffectiveVisibilityScope(report);
        int agencyMask = (int)ReportRepository.MapUnitTypeToMask(unit.Agency);
        report.VisibilityScope = (ResponderVisibilityScope)((int)effectiveCurrent | agencyMask);
        report.AllocatedUnitId = unit.Id;
        report.AllocatedUnitCode = unit.UnitCode;
        report.Status = ReportStatus.Allocated;
        report.VerifiedAt ??= DateTime.UtcNow;
        report.RequiresManualVerification = false;

        await reportRepo.UpdateAsync(report, ct);
        if (previousUnitId.HasValue && previousUnitId.Value != unit.Id)
        {
            await unitRepo.UpdateStatusAsync(previousUnitId.Value, DutyStatus.OnDuty, ct);
        }
        await unitRepo.UpdateStatusAsync(unit.Id, DutyStatus.Dispatched, ct);
        if (alertRepo is not null)
            await alertRepo.ResetReadStatesForReportAsync(reportId, ct);

        // Audit Log
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string action = "UNIT_ALLOCATED";
        string payload = $"ReportId: {reportId}, AllocatedTo: {unit.UnitCode} ({unit.Agency}), AdminId: {adminId}";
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

        return (true, null);
    }

    public async Task<(bool Success, string? Error)> UpdateReportSeverityAsync(Guid reportId, Guid adminId, IncidentSeverity severity, CancellationToken ct = default)
    {
        var report = await reportRepo.GetByIdAsync(reportId, ct);
        if (report == null) return (false, "Report not found.");

        report.Severity = severity;
        await reportRepo.UpdateAsync(report, ct);

        // Audit Log
        string prevHash = await auditRepo.GetLatestHashAsync(ct);
        DateTime now = DateTime.UtcNow;
        string action = "REPORT_SEVERITY_UPDATED";
        string payload = $"ReportId: {reportId}, Severity: {severity}, VerifierId: {adminId}";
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

        return (true, null);
    }
}
