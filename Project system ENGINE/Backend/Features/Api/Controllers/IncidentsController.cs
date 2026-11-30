// [Layer: Backend/Api/Controllers]
// Responsibility: Exposes command triage, static map fixtures, and emergency agency allocation.
// DO NOT allow non-admin users to verify reports or allocate responder units.

using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Api.Controllers;

[ApiController]
[Route("api")]
public class IncidentsController(ITriageService triageService, IReportService reportService, IWebHostEnvironment? env = null) : ControllerBase
{
    private string ReportsDirectory =>
        Path.Combine(env?.ContentRootPath ?? AppContext.BaseDirectory, "server-data", "uploads", "reports");

    private bool IsAuthorizedResponderOrAdmin =>
        HttpContext.Items["UserRole"] is UserRole role && (role == UserRole.LDRRMO_Admin || role == UserRole.Responder);

    private Guid CurrentUserId =>
        HttpContext.Items["UserId"] is Guid uid ? uid : Guid.Empty;

    [HttpPost("incidents")]
    public async Task<IActionResult> CreateIncidentAsync([FromBody] CreateReportRequest request, CancellationToken ct)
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

    [HttpPost("incidents/analyze-image")]
    public async Task<IActionResult> AnalyzeIncidentImageAsync([FromBody] AnalyzeIncidentImageRequest request, CancellationToken ct) =>
        Ok(await reportService.AnalyzeIncidentImageAsync(request, ct));

    [HttpGet("incidents")]
    public async Task<IActionResult> GetAllIncidentsAsync(CancellationToken ct) =>
        HttpContext?.Items["UserRole"] switch
        {
            UserRole.Civilian => HttpContext.Items["UserId"] is Guid uid && uid != Guid.Empty
                ? Ok(await reportService.GetMyReportsAsync(uid, ct))
                : Unauthorized(),
            UserRole.Responder or UserRole.LDRRMO_Admin => Ok(await reportService.GetAllReportsAsync(ct)),
            _ => Unauthorized()
        };

    [HttpGet("incidents/fixtures")]
    public async Task<IActionResult> GetFixturesAsync(CancellationToken ct) =>
        Ok(await triageService.GetActiveFixturesAsync(ct));

    [HttpPost("reports/{id:guid}/verify")]
    public async Task<IActionResult> VerifyReportAsync(Guid id, [FromBody] VerifyReportRequest request, CancellationToken ct) =>
        !IsAuthorizedResponderOrAdmin
            ? StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators and Responders may verify incidents." })
            : !Enum.IsDefined(request.Status)
                ? BadRequest(new { message = "Invalid report status." })
                : request.Severity.HasValue && !Enum.IsDefined(request.Severity.Value)
                    ? BadRequest(new { message = "Invalid incident severity." })
                    : await triageService.VerifyReportAsync(id, CurrentUserId, request, ct) is var (success, error) && success
                        ? Ok(new { message = "Incident status updated." })
                        : BadRequest(new { message = error });

    [HttpPost("reports/{id:guid}/allocate")]
    [HttpPost("reports/{id:guid}/assign")]
    public async Task<IActionResult> AllocateUnitAsync(Guid id, [FromBody] AllocateReportRequest request, CancellationToken ct)
    {
        if (!IsAuthorizedResponderOrAdmin)
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators and Responders may allocate duty units." });

        if ((request.UnitId ?? request.ResponderId) is not { } targetId)
            return BadRequest(new { message = "Target unitId or responderId is required." });

        try
        {
            var (success, error) = await triageService.AllocateUnitAsync(id, CurrentUserId, targetId, ct);
            return success
                ? Ok(new { message = "Unit successfully allocated.", reportId = id.ToString(), responderId = targetId.ToString() })
                : BadRequest(new { message = error });
        }
        catch (KeyNotFoundException ex)
        {
            return NotFound(new { message = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpPut("reports/{id:guid}/severity")]
    public async Task<IActionResult> UpdateSeverityAsync(Guid id, [FromBody] UpdateSeverityRequest request, CancellationToken ct) =>
        !IsAuthorizedResponderOrAdmin
            ? StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators and Responders may update incident severity." })
            : !Enum.IsDefined(request.Severity)
                ? BadRequest(new { message = "Invalid incident severity value." })
                : await triageService.UpdateReportSeverityAsync(id, CurrentUserId, request.Severity, ct) is var (success, error) && success
                    ? Ok(new { message = "Severity updated successfully." })
                    : BadRequest(new { message = error });
}
