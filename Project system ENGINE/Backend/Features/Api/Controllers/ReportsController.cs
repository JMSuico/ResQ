// [Layer: Backend/Api/Controllers]
// Responsibility: Exposes emergency report ingestion, incident listing, and image streaming endpoints.
// Universal Lambda Expressions (=>). Injects Services and Environment ONLY. Zero emojis.

using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Api.Controllers;

[ApiController]
[Route("api/reports")]
public class ReportsController(
    IReportService reportService,
    IWebHostEnvironment env,
    IUserRepository? userRepo = null) : ControllerBase
{
    private string ReportsDirectory => Path.Combine(env.ContentRootPath, "server-data", "uploads", "reports");
    private string EvidencesDirectory => Path.Combine(ReportsDirectory, "evidences");

    [HttpPost]
    public async Task<IActionResult> CreateReportAsync([FromBody] CreateReportRequest request, CancellationToken ct)
    {
        try
        {
            Guid reporterId = await reportService.ResolveReporterIdAsync(HttpContext?.Items["UserId"] as Guid?, ct);
            ReportResponse report = await reportService.CreateReportAsync(
                reporterId,
                request,
                ReportsDirectory,
                ct,
                submittedIpAddress: ClientNetworkHelper.ResolveClientIpAddress(HttpContext));
            return StatusCode(StatusCodes.Status201Created, new { message = "Report submitted successfully.", report, @event = "resqtrack:report" });
        }
        catch (UnauthorizedAccessException ex)
        {
            return StatusCode(StatusCodes.Status403Forbidden, new { message = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
        catch (DbUpdateException)
        {
            return BadRequest(new { message = "Incident report could not be saved due to invalid or conflicting data." });
        }
    }

    [HttpPost("analyze-image")]
    public async Task<IActionResult> AnalyzeIncidentImageAsync([FromBody] AnalyzeIncidentImageRequest request, CancellationToken ct) =>
        Ok(await reportService.AnalyzeIncidentImageAsync(request, ct));

    [HttpGet]
    public async Task<IActionResult> GetAllReportsAsync(CancellationToken ct)
    {
        switch (HttpContext?.Items["UserRole"])
        {
            case UserRole.LDRRMO_Admin:
                return Ok(await reportService.GetAllReportsAsync(ct));
            case UserRole.Responder:
                var (callerUnit, _) = await ResolveCallerIdentityAsync(ct);
                return Ok(await reportService.GetScopedReportsForResponderAsync(callerUnit, ct));
            case UserRole.Civilian:
                return HttpContext.Items["UserId"] is Guid uid && uid != Guid.Empty
                    ? Ok(await reportService.GetReportsForCivilianAsync(uid, ct))
                    : Unauthorized();
            default:
                return Unauthorized();
        }
    }

    [HttpGet("mine")]
    public async Task<IActionResult> GetMyReportsAsync(CancellationToken ct) =>
        HttpContext.Items["UserId"] is Guid uid
            ? Ok(await reportService.GetMyReportsAsync(uid, ct))
            : Unauthorized();

    [HttpGet("agency/{agency}")]
    public async Task<IActionResult> GetAgencyReportsAsync(ResponderUnitType agency, CancellationToken ct) =>
        agency == ResponderUnitType.None
            ? (HttpContext?.Items["UserRole"] is UserRole role && role == UserRole.LDRRMO_Admin
                ? BadRequest(new { message = "A valid operational agency (RHU, FIRE, PNP, LDRRMO) is required." })
                : StatusCode(StatusCodes.Status403Forbidden, new { message = "Access denied. Agency 'None' is not permitted for non-admin personnel." }))
            : IsAuthorizedAgencyOrAdmin(agency)
                ? Ok(await reportService.GetAgencyReportsAsync(agency, ct))
                : StatusCode(StatusCodes.Status403Forbidden, new { message = $"Access denied. Only {agency} personnel or LDRRMO Administrators may view {agency} agency reports." });

    [HttpGet("{id:guid}/image")]
    public async Task<IActionResult> GetReportImageAsync(Guid id, CancellationToken ct)
    {
        if (HttpContext?.Items["UserRole"] is not UserRole)
            return Unauthorized(new { message = "Authentication session required." });

        if (!await CallerMayAccessReportAsync(id, ct))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "You may only view images of your own reports." });

        string? path = await reportService.GetReportImagePathAsync(id, ct);
        if (string.IsNullOrWhiteSpace(path) ||
            !CaptureStorageHelper.IsPathWithinAllowedRoots(path) ||
            !System.IO.File.Exists(path))
            return NotFound(new { message = "No image is attached to this report." });

        var (bytes, contentType) = await CaptureStorageHelper.ReadCaptureFileAsync(path, ct);
        return MediaStreamResponseHelper.CreateBytesOrRangeResponse(HttpContext, bytes, contentType);
    }

    [HttpGet("{id:guid}/evidences")]
    public async Task<IActionResult> GetReportEvidencesAsync(Guid id, CancellationToken ct)
    {
        if (HttpContext?.Items["UserRole"] is not UserRole)
            return Unauthorized(new { message = "Authentication session required." });

        if (!await CallerMayAccessReportAsync(id, ct))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "You may only view evidences of your own reports." });

        return Ok(await reportService.GetReportEvidencesAsync(id, ct));
    }

    [HttpGet("{id:guid}/dispatched-units")]
    public async Task<IActionResult> GetDispatchedUnitsAsync(Guid id, CancellationToken ct)
    {
        if (HttpContext?.Items["UserRole"] is not UserRole)
            return Unauthorized(new { message = "Authentication session required." });

        if (!await CallerMayAccessReportAsync(id, ct))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "You may only view dispatched units of reports you have access to." });

        return Ok(await reportService.GetDispatchedUnitsAsync(id, ct));
    }

    [HttpPost("{id:guid}/evidences")]
    public async Task<IActionResult> AddReportEvidenceAsync(Guid id, [FromBody] CreateReportEvidenceRequest request, CancellationToken ct) =>
        !IsAuthorizedResponderOrAdmin()
            ? StatusCode(StatusCodes.Status403Forbidden, new { message = "Only Responders and LDRRMO Administrators may upload incident evidences." })
            : await reportService.AddReportEvidenceAsync(
                id,
                request,
                CurrentUserId == Guid.Empty ? null : CurrentUserId,
                CurrentUserName,
                EvidencesDirectory,
                ct) switch
            {
                { NotFound: true, Error: var err } => NotFound(new { message = err }),
                { Success: false, Error: var err } => BadRequest(new { message = err }),
                { Evidence: var evidence } => StatusCode(StatusCodes.Status201Created, evidence)
            };

    [HttpGet("{reportId:guid}/evidences/{evidenceId:guid}")]
    public async Task<IActionResult> GetReportEvidenceFileAsync(Guid reportId, Guid evidenceId, CancellationToken ct)
    {
        if (HttpContext?.Items["UserRole"] is not UserRole)
            return Unauthorized(new { message = "Authentication session required." });

        if (!await CallerMayAccessReportAsync(reportId, ct))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "You may only view evidences of your own reports." });

        ReportEvidenceRecord? evidence = await reportService.GetReportEvidenceRecordAsync(reportId, evidenceId, ct);
        if (evidence is null ||
            string.IsNullOrWhiteSpace(evidence.FilePath) ||
            !CaptureStorageHelper.IsPathWithinAllowedRoots(evidence.FilePath) ||
            !System.IO.File.Exists(evidence.FilePath))
            return NotFound(new { message = "Evidence record not found." });

        var (bytes, contentType) = await CaptureStorageHelper.ReadCaptureFileAsync(evidence.FilePath, ct);
        return MediaStreamResponseHelper.CreateBytesOrRangeResponse(HttpContext, bytes, contentType);
    }

    [HttpGet("{id:guid}/feedback")]
    public async Task<IActionResult> GetReportFeedbackAsync(Guid id, CancellationToken ct) =>
        Ok(await reportService.GetReportFeedbackAsync(id, ct));

    [HttpPost("{id:guid}/feedback")]
    public async Task<IActionResult> SubmitReportFeedbackAsync(Guid id, [FromBody] SubmitReportFeedbackRequest request, CancellationToken ct)
    {
        if (CurrentUserId == Guid.Empty)
            return Unauthorized(new { message = "Authentication required to submit feedback." });

        if (!await CallerMayAccessReportAsync(id, ct, requireOwnReportForCivilian: true))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "You may only submit feedback on your own reports." });

        return await reportService.SubmitReportFeedbackAsync(id, CurrentUserId, request, ct) switch
        {
            { NotFound: true, Error: var err } => NotFound(new { message = err }),
            { Success: false, Error: var err } => BadRequest(new { message = err }),
            { Feedback: var feedback } => Ok(feedback)
        };
    }

    [HttpPost("{id:guid}/beacon")]
    public async Task<IActionResult> PostDistressBeaconAsync(Guid id, [FromBody] DistressBeaconRequest beacon, CancellationToken ct)
    {
        if (CurrentUserId == Guid.Empty)
            return Unauthorized(new { message = "Authentication session required." });

        if (!await CallerMayAccessReportAsync(id, ct, requireOwnReportForCivilian: true))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "You may only send distress beacons for your own reports." });

        return await reportService.RecordDistressBeaconAsync(id, beacon, ct)
            ? Ok(new { message = "Distress beacon recorded (1 BPM).", reportId = id, latitude = beacon.Latitude, longitude = beacon.Longitude })
            : NotFound();
    }

    [HttpPost("{id:guid}/ai-auto-approve")]
    public async Task<IActionResult> AiAutoApproveReportAsync(Guid id, CancellationToken ct) =>
        !IsAuthorizedAdmin()
            ? StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators may trigger AI auto-approval." })
            : await reportService.AutoApprovePendingReportWithAiAsync(id, CurrentUserId, ct) switch
            {
                { NotFound: true } => NotFound(new { message = "Report not found." }),
                var result => Ok(new
                {
                    autoApproved = result.AutoApproved,
                    status = result.Status,
                    aiVerificationStatus = result.AiVerificationStatus,
                    message = result.Message,
                    report = result.Report
                })
            };

    [HttpPost("{id:guid}/submit-closure-evidence")]
    public async Task<IActionResult> SubmitClosureEvidenceAsync(
        Guid id,
        [FromBody] SubmitClosureEvidenceRequest request,
        CancellationToken ct)
    {
        if (HttpContext?.Items["UserRole"] is not UserRole role)
            return Unauthorized(new { message = "Authentication session required." });

        if (role != UserRole.Responder && role != UserRole.LDRRMO_Admin)
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only Responders and LDRRMO Administrators may submit closure evidence." });

        var (actorUnit, actorName) = await ResolveCallerIdentityAsync(ct);
        return await reportService.SubmitClosureEvidenceAsync(
            id,
            request,
            CurrentUserId,
            role,
            actorUnit,
            actorName,
            EvidencesDirectory,
            ct) switch
        {
            { NotFound: true, Error: var err } => NotFound(new { message = err }),
            { Forbidden: true, Error: var err } => StatusCode(StatusCodes.Status403Forbidden, new { message = err }),
            { Success: false, Error: var err } => BadRequest(new { message = err }),
            { Result: var result } => Ok(result)
        };
    }

    [HttpPost("{id:guid}/approve-closure")]
    public async Task<IActionResult> ApproveClosureAsync(
        Guid id,
        [FromBody] ApproveClosureRequest request,
        CancellationToken ct)
    {
        if (HttpContext?.Items["UserRole"] is not UserRole role)
            return Unauthorized(new { message = "Authentication session required." });

        if (role != UserRole.LDRRMO_Admin)
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators may approve incident closure." });

        var (_, actorName) = await ResolveCallerIdentityAsync(ct);
        return await reportService.ApproveClosureAsync(
            id,
            request,
            CurrentUserId,
            role,
            actorName,
            ct) switch
        {
            { NotFound: true, Error: var err } => NotFound(new { message = err }),
            { Forbidden: true, Error: var err } => StatusCode(StatusCodes.Status403Forbidden, new { message = err }),
            { Success: false, Error: var err } => BadRequest(new { message = err }),
            { Result: var result } => Ok(result)
        };
    }

    [HttpPut("{id:guid}/investigation-status")]
    public async Task<IActionResult> UpdateInvestigationStatusAsync(
        Guid id,
        [FromBody] UpdateInvestigationStatusRequest request,
        CancellationToken ct) =>
        !IsAuthorizedAdmin()
            ? StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators may update investigation status." })
            : !Enum.IsDefined(request.InvestigationStatus)
                ? BadRequest(new { message = "Invalid investigation status value." })
                : await reportService.UpdateInvestigationStatusAsync(id, CurrentUserId, request, ct) switch
                {
                    { NotFound: true, Error: var err } => NotFound(new { message = err }),
                    { Success: false, Error: var err } => BadRequest(new { message = err }),
                    { Report: var report } => Ok(new { message = "Investigation status updated successfully.", report, @event = "resqtrack:report" })
                };

    private async Task<(ResponderUnitType Unit, string? Name)> ResolveCallerIdentityAsync(CancellationToken ct)
    {
        ResponderUnitType unit = HttpContext?.Items["UserUnit"] is ResponderUnitType ctxUnit
            ? ctxUnit
            : ResponderUnitType.None;
        string? name = CurrentUserName;

        if ((unit == ResponderUnitType.None || string.IsNullOrWhiteSpace(name)) &&
            HttpContext?.Items["User"] is User ctxUser)
        {
            if (unit == ResponderUnitType.None) unit = ctxUser.Unit;
            if (string.IsNullOrWhiteSpace(name)) name = ctxUser.FullName;
        }

        if ((unit == ResponderUnitType.None || string.IsNullOrWhiteSpace(name)) &&
            CurrentUserId != Guid.Empty &&
            userRepo is not null)
        {
            User? dbUser = await userRepo.GetByIdAsync(CurrentUserId, ct);
            if (dbUser is not null)
            {
                if (unit == ResponderUnitType.None) unit = dbUser.Unit;
                if (string.IsNullOrWhiteSpace(name)) name = dbUser.FullName;
            }
        }

        return (unit, name);
    }

    private async Task<bool> CallerMayAccessReportAsync(Guid reportId, CancellationToken ct, bool requireOwnReportForCivilian = false)
    {
        if (HttpContext?.Items["UserRole"] is not UserRole role)
            return false;

        if (role == UserRole.LDRRMO_Admin)
            return true;

        if (role == UserRole.Responder)
        {
            var (callerUnit, _) = await ResolveCallerIdentityAsync(ct);
            List<ReportResponse> scoped = await reportService.GetScopedReportsForResponderAsync(callerUnit, ct);
            return scoped.Any(r => r.Id == reportId);
        }

        if (role != UserRole.Civilian || CurrentUserId == Guid.Empty)
            return false;

        List<ReportResponse> visible = requireOwnReportForCivilian
            ? await reportService.GetMyReportsAsync(CurrentUserId, ct)
            : await reportService.GetReportsForCivilianAsync(CurrentUserId, ct);
        return visible.Any(r => r.Id == reportId);
    }

    private bool IsAuthorizedAgencyOrAdmin(ResponderUnitType agency) =>
        HttpContext?.Items["UserRole"] is UserRole role
        && (role == UserRole.LDRRMO_Admin
            || (role == UserRole.Responder && HttpContext.Items["UserUnit"] is ResponderUnitType unit && unit == agency && agency != ResponderUnitType.None));

    private bool IsAuthorizedAdmin() =>
        HttpContext?.Items["UserRole"] is UserRole role && role == UserRole.LDRRMO_Admin;

    private bool IsAuthorizedResponderOrAdmin() =>
        HttpContext?.Items["UserRole"] is UserRole role
        && (role == UserRole.LDRRMO_Admin || role == UserRole.Responder);

    private Guid CurrentUserId =>
        HttpContext?.Items["UserId"] is Guid uid ? uid : Guid.Empty;

    private string? CurrentUserName =>
        HttpContext?.Items["User"] is User user && !string.IsNullOrWhiteSpace(user.FullName)
            ? user.FullName
            : null;
}
