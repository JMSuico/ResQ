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
    public async Task<IActionResult> GetAllAsync(CancellationToken ct) =>
        !IsAuthorizedResponderOrAdmin()
            ? StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators and Responders may view dispatch requests." })
            : Ok(await dispatchService.GetAllAsync(ct));

    [HttpPost]
    public async Task<IActionResult> CreateAsync([FromBody] CreateDispatchRequest request, CancellationToken ct) =>
        !IsAuthorizedResponderOrAdmin()
            ? StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators and Responders may create dispatch requests." })
            : StatusCode(
                StatusCodes.Status201Created,
                await dispatchService.CreateAsync(
                    request,
                    CurrentUserId,
                    CurrentUserName,
                    ClientNetworkHelper.ResolveClientIpAddress(HttpContext),
                    ct));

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
            if (requestedStatus is "APPROVED" or "DEPLOY" or "TO BE DEPLOYED" or "ACCEPTED" or "DISPATCHED" or "CLOSED")
            {
                DispatchRequestResponse? target = await dispatchService.GetByIdOrCodeAsync(safeIdOrCode, ct);
                if (target is not null && !string.Equals(target.Direction, "ADMIN_ORDER", StringComparison.OrdinalIgnoreCase))
                {
                    return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators may approve or deploy non-admin-order dispatch requests." });
                }
            }
            else if (requestedStatus == "DECLINED")
            {
                DispatchRequestResponse? target = await dispatchService.GetByIdOrCodeAsync(safeIdOrCode, ct);
                if (target is not null)
                {
                    DispatchAgencyApplicabilityResult applicability = _declinePolicy.EvaluateApplicability(
                        callerUnit,
                        target.TargetUnit,
                        target.Category);
                    bool isSameUnit = !string.IsNullOrEmpty(applicability.NormalizedCallerUnit) &&
                                      string.Equals(applicability.NormalizedCallerUnit, applicability.NormalizedTargetUnit, StringComparison.Ordinal);

                    if (!string.Equals(target.Direction, "ADMIN_ORDER", StringComparison.OrdinalIgnoreCase) && !isSameUnit)
                    {
                        return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only LDRRMO Administrators or the targeted agency may decline non-admin-order dispatch requests." });
                    }

                    if (string.Equals(target.Direction, "ADMIN_ORDER", StringComparison.OrdinalIgnoreCase) &&
                        !isSameUnit &&
                        !string.IsNullOrEmpty(applicability.NormalizedCallerUnit) &&
                        !string.IsNullOrEmpty(applicability.NormalizedTargetUnit) &&
                        !request.IsAutoDeclined)
                    {
                        return StatusCode(StatusCodes.Status403Forbidden, new { message = "Responders cannot manually decline an admin dispatch order assigned to another agency." });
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
