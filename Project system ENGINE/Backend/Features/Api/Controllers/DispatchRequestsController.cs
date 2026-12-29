// [Layer: Backend/Api/Controllers]
// Responsibility: Exposes inter-agency dispatch request endpoints backed by PostgreSQL persistence.
// Universal Lambda Expressions (=>). Injects Services ONLY. Zero emojis.

using Microsoft.AspNetCore.Mvc;
using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Api.Controllers;

[ApiController]
[Route("api/dispatch-requests")]
public class DispatchRequestsController(
    IDispatchRequestService dispatchService,
    IDispatchDeclinePolicyStrategy? declinePolicy = null) : ControllerBase
{
    private readonly IDispatchDeclinePolicyStrategy _declinePolicy = declinePolicy ?? new DispatchDeclinePolicyStrategy();

    [HttpGet]
    public async Task<IActionResult> GetAllAsync(CancellationToken ct)
    {
        if (!IsAuthorizedResponderOrAdmin())
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators and Responders may view dispatch requests." });

        UserRole callerRole = HttpContext?.Items["UserRole"] is UserRole role
            ? role
            : UserRole.LDRRMO_Admin;
        List<DispatchRequestResponse> visible = await dispatchService.GetVisibleForCallerAsync(callerRole, CurrentUserUnit, ct);
        return Ok(visible);
    }

    [HttpPost]
    public async Task<IActionResult> CreateAsync([FromBody] CreateDispatchRequest request, CancellationToken ct)
    {
        if (!IsAuthorizedResponderOrAdmin())
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators and Responders may create dispatch requests." });

        CreateDispatchRequest effectiveRequest = request;
        if (HttpContext?.Items["UserRole"] is UserRole role && role == UserRole.Responder)
        {
            if (string.Equals(request.Direction?.Trim(), "ADMIN_ORDER", StringComparison.OrdinalIgnoreCase))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators may issue ADMIN_ORDER dispatch requests." });
            }

            if (!string.IsNullOrWhiteSpace(request.OriginUnit) &&
                string.Equals(NormalizeAgencyToken(request.OriginUnit), "LDRRMO", StringComparison.Ordinal))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new { message = "Responders cannot originate dispatch requests as LDRRMO." });
            }

            if (!string.IsNullOrWhiteSpace(request.Status) &&
                !string.Equals(request.Status.Trim(), "PENDING", StringComparison.OrdinalIgnoreCase))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new { message = "Responders may only create dispatch requests with PENDING status." });
            }

            string? callerUnit = CurrentUserUnit;
            string forcedOriginUnit = !string.IsNullOrWhiteSpace(callerUnit) &&
                !string.Equals(NormalizeAgencyToken(callerUnit), "LDRRMO", StringComparison.Ordinal)
                    ? callerUnit
                    : request.OriginUnit;

            effectiveRequest = request with
            {
                Direction = string.IsNullOrWhiteSpace(request.Direction) ? "MEDIC_REQUEST" : request.Direction,
                OriginUnit = forcedOriginUnit,
                Status = "PENDING"
            };
        }

        try
        {
            DispatchRequestResponse created = await dispatchService.CreateAsync(
                effectiveRequest,
                CurrentUserId,
                CurrentUserName,
                ClientNetworkHelper.ResolveClientIpAddress(HttpContext),
                ct);
            return StatusCode(StatusCodes.Status201Created, created);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpPut("{idOrCode}/status")]
    public async Task<IActionResult> UpdateStatusAsync(string idOrCode, [FromBody] UpdateDispatchStatusRequest request, CancellationToken ct)
    {
        if (!IsAuthorizedResponderOrAdmin())
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators and Responders may update dispatch request status." });

        string safeIdOrCode = (idOrCode ?? string.Empty).Trim();
        string requestedStatus = request.Status?.Trim().ToUpperInvariant() ?? string.Empty;
        string? callerUnit = CurrentUserUnit;

        if (HttpContext?.Items["UserRole"] is UserRole role && role == UserRole.Responder)
        {
            if (requestedStatus is "CLOSED" or "CANCELLED" or "CANCELED")
            {
                return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators may cancel or close dispatch requests." });
            }

            DispatchRequestResponse? target = await dispatchService.GetByIdOrCodeAsync(safeIdOrCode, ct);
            if (target is not null)
            {
                DispatchAgencyApplicabilityResult applicability = _declinePolicy.EvaluateApplicability(
                    callerUnit,
                    target.TargetUnit,
                    target.Category);
                bool isSameUnit = !string.IsNullOrEmpty(applicability.NormalizedCallerUnit) &&
                                  string.Equals(applicability.NormalizedCallerUnit, applicability.NormalizedTargetUnit, StringComparison.Ordinal);
                bool isAdminOrder = string.Equals(target.Direction, "ADMIN_ORDER", StringComparison.OrdinalIgnoreCase);

                if (isAdminOrder)
                {
                    if (requestedStatus is "APPROVED" or "DEPLOY" or "TO BE DEPLOYED" or "ACCEPTED" or "DISPATCHED" or "RESPONDED" or "DECLINED" &&
                        !isSameUnit)
                    {
                        return StatusCode(StatusCodes.Status403Forbidden, new { message = "Responders may only update dispatch orders assigned to their own agency." });
                    }
                }
                else
                {
                    if (requestedStatus is "APPROVED" or "DEPLOY" or "TO BE DEPLOYED" or "ACCEPTED" or "DISPATCHED")
                    {
                        return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators may approve or deploy non-admin-order dispatch requests." });
                    }

                    if (requestedStatus == "DECLINED" && !isSameUnit)
                    {
                        return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators or the targeted agency may decline non-admin-order dispatch requests." });
                    }
                }
            }
        }

        try
        {
            (bool Success, string? Error, bool NotFound, DispatchRequestResponse? Record) result =
                dispatchService is DispatchRequestService concreteService
                    ? await concreteService.UpdateStatusAsync(safeIdOrCode, request, CurrentUserId, CurrentUserName, callerUnit, ct)
                    : await dispatchService.UpdateStatusAsync(safeIdOrCode, request, CurrentUserId, CurrentUserName, ct);

            return result switch
            {
                { NotFound: true, Error: var err } => NotFound(new { message = err }),
                { Success: false, Error: var err } => BadRequest(new { message = err }),
                { Record: var record } => Ok(record)
            };
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new
            {
                code = "DECLINE_REASON_REQUIRED",
                message = ex.Message
            });
        }
        catch (InvalidOperationException ex)
        {
            return Conflict(new { message = ex.Message });
        }
    }

    private static string NormalizeAgencyToken(string? rawUnit)
    {
        string sanitized = InputSanitizer.Sanitize(rawUnit).ToUpperInvariant();
        if (string.IsNullOrWhiteSpace(sanitized))
            return string.Empty;

        if (sanitized.Contains("FIRE", StringComparison.Ordinal) ||
            sanitized.Contains("BFP", StringComparison.Ordinal))
            return "FIRE";

        if (sanitized.Contains("RHU", StringComparison.Ordinal) ||
            sanitized.Contains("MEDIC", StringComparison.Ordinal) ||
            sanitized.Contains("HEALTH", StringComparison.Ordinal) ||
            sanitized.Contains("EMS", StringComparison.Ordinal))
            return "RHU";

        if (sanitized.Contains("PNP", StringComparison.Ordinal) ||
            sanitized.Contains("POLICE", StringComparison.Ordinal) ||
            sanitized.Contains("SECURITY", StringComparison.Ordinal))
            return "PNP";

        if (sanitized.Contains("LDRRMO", StringComparison.Ordinal) ||
            sanitized.Contains("ADMIN", StringComparison.Ordinal) ||
            sanitized.Contains("COMMAND", StringComparison.Ordinal))
            return "LDRRMO";

        return sanitized;
    }

    private bool IsAuthorizedResponderOrAdmin() =>
        HttpContext?.Items["UserRole"] is UserRole role
        && (role == UserRole.LDRRMO_Admin || role == UserRole.Responder);

    private Guid? CurrentUserId =>
        HttpContext?.Items["UserId"] is Guid uid && uid != Guid.Empty ? uid : null;

    private string? CurrentUserName =>
        HttpContext?.Items["User"] is User user && !string.IsNullOrWhiteSpace(user.FullName)
            ? user.FullName
            : null;

    private string? CurrentUserUnit =>
        HttpContext?.Items["UserUnit"] is ResponderUnitType unit && unit != ResponderUnitType.None
            ? unit.ToString()
            : HttpContext?.Items["User"] is User user && user.Unit != ResponderUnitType.None
                ? user.Unit.ToString()
                : null;
}
