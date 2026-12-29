// [Layer: Backend/Api/Controllers]
// Responsibility: Exposes alert notifications and broadcast dispatches via IAlertService.
// Universal Lambda Expressions (=>). Injects Services ONLY. Under 35 lines. Zero emojis.

using Microsoft.AspNetCore.Mvc;
using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Api.Controllers;

[ApiController]
[Route("api/alerts")]
public class AlertsController(IAlertService alertService) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> GetAlertsAsync(CancellationToken ct) =>
        HttpContext.Items["UserId"] is not Guid uid || uid == Guid.Empty
            ? Unauthorized(new { message = "Authentication required to retrieve alerts." })
            : Ok(await alertService.GetAlertsAsync(uid, ct));

    [HttpPost("broadcast")]
    public async Task<IActionResult> CreateBroadcastAsync([FromBody] CreateAlertBroadcastRequest request, CancellationToken ct) =>
        HttpContext.Items["UserId"] is not Guid uid || uid == Guid.Empty
            ? Unauthorized(new { message = "Authentication required to dispatch broadcasts." })
            : HttpContext.Items["UserRole"] is not UserRole role || role != UserRole.LDRRMO_Admin
                ? StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators may dispatch broadcasts." })
                : Ok(await alertService.CreateBroadcastAsync(uid, request, ct));

    [HttpPost("{reportId}/read")]
    public async Task<IActionResult> MarkReadAsync(string reportId, CancellationToken ct)
    {
        if (HttpContext.Items["UserId"] is not Guid uid || uid == Guid.Empty)
            return Unauthorized(new { message = "Authentication required to mark alerts as read." });

        if (!Guid.TryParse(reportId, out Guid parsedId) || parsedId == Guid.Empty)
            return NotFound(new { message = "Alert report not found." });

        if (alertService is AlertService concreteAlertService)
        {
            if (!await concreteAlertService.TryMarkReadAsync(uid, reportId, ct))
                return NotFound(new { message = "Alert report not found." });
        }
        else
        {
            await alertService.MarkReadAsync(uid, reportId, ct);
        }

        return Ok(new { message = "Alert marked as read." });
    }

    [HttpPost("mark-all-read")]
    public async Task<IActionResult> MarkAllReadAsync(CancellationToken ct) =>
        HttpContext.Items["UserId"] is not Guid uid || uid == Guid.Empty
            ? Unauthorized(new { message = "Authentication required to mark alerts as read." })
            : Ok(new
            {
                message = "All alerts marked as read.",
                markedCount = await alertService.MarkAllReadAsync(uid, ct)
            });

    [HttpPost("non-incident-warning")]
    public async Task<IActionResult> SendNonIncidentWarningAsync([FromBody] CivilianNonIncidentWarningRequest request, CancellationToken ct)
    {
        if (HttpContext.Items["UserId"] is not Guid uid || uid == Guid.Empty || HttpContext.Items["UserRole"] is not UserRole role)
            return Unauthorized(new { message = "Authentication required to issue a non-incident warning." });

        try
        {
            return await alertService.SendNonIncidentWarningAsync(uid, role, request, ct) switch
            {
                { Forbidden: true, Error: var err } => StatusCode(StatusCodes.Status403Forbidden, new { message = err }),
                { NotFound: true, Error: var err } => NotFound(new { message = err }),
                { Success: false, Error: var err } => BadRequest(new { message = err }),
                { AlertId: var alertId } => Ok(new
                {
                    message = "Non-incident warning notification recorded.",
                    alertId = alertId?.ToString()
                })
            };
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }
}
