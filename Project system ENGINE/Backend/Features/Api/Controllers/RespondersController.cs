// [Layer: Backend/Api/Controllers]
// Responsibility: Exposes responder duty roster, tactical status telemetry, PCR vitals, and police blotter.
// DO NOT permit unauthorized agencies to mutate other agencies' duty status.

using Microsoft.AspNetCore.Mvc;
using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Api.Controllers;

[ApiController]
[Route("api/responder")]
[Route("api/responders")]
[Route("api/responder-ops")]
public class RespondersController(
    IResponderOpsService responderOpsService,
    IUserRepository? userRepo = null) : ControllerBase
{
    [HttpGet("roster")]
    public async Task<IActionResult> GetRosterAsync([FromQuery] ResponderUnitType? agency, CancellationToken ct) =>
        IsAuthorizedResponderOrAdmin()
            ? Ok(await responderOpsService.GetRosterAsync(agency, ct))
            : StatusCode(StatusCodes.Status403Forbidden, new { message = "Only Responders and LDRRMO Administrators may view the duty roster." });

    [HttpPut("duty-status")]
    public async Task<IActionResult> UpdateDutyStatusAsync([FromBody] UpdateDutyStatusRequest request, CancellationToken ct)
    {
        if (!IsAuthorizedResponderOrAdmin())
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Unauthorized to update duty status." });

        if (!Enum.IsDefined(request.Status))
            return BadRequest(new { message = "Invalid duty status value." });

        if (!await CallerMayMutateUnitAsync(request.UnitId, request.UnitCode, ct))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "You may only update duty status for units of your own agency." });

        return await responderOpsService.UpdateDutyStatusAsync(request, GetCurrentUserId(), ct) is { Success: true, Unit: { } unit }
            ? Ok(new { message = "Duty unit status updated.", data = unit })
            : BadRequest(new { message = "Failed to update duty unit status." });
    }

    [HttpPut("units/{id:guid}/status")]
    public async Task<IActionResult> UpdateUnitStatusAsync(Guid id, [FromBody] UpdateUnitStatusRequest request, CancellationToken ct)
    {
        if (!IsAuthorizedResponderOrAdmin())
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Unauthorized to update duty status." });

        if (!Enum.IsDefined(request.Status))
            return BadRequest(new { message = "Invalid duty status value." });

        if (!await CallerMayMutateUnitAsync(id, null, ct))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "You may only update duty status for units of your own agency." });

        return await responderOpsService.UpdateUnitStatusAsync(id, request.Status, ct) is { Success: true }
            ? Ok(new { message = "Duty unit status updated." })
            : BadRequest(new { message = "Failed to update duty unit status." });
    }

    [HttpPost("pcr")]
    public async Task<IActionResult> SubmitPcrAsync([FromBody] CreatePcrRequest request, CancellationToken ct) =>
        IsAuthorizedAgencyOrAdmin(ResponderUnitType.RHU)
            ? await responderOpsService.SubmitPcrAsync(request, GetCurrentUserId(), ct) is { Success: true, Pcr: { } pcr }
                ? Ok(new { message = "Patient Care Record stored successfully.", data = pcr })
                : BadRequest(new { message = "Failed to store Patient Care Record." })
            : StatusCode(StatusCodes.Status403Forbidden, new { message = "Only RHU Medic responders or LDRRMO Administrators may submit Patient Care Records." });

    [HttpGet("pcr")]
    public async Task<IActionResult> GetPcrRecordsAsync([FromQuery] Guid? reportId, CancellationToken ct) =>
        IsAuthorizedResponderOrAdmin()
            ? Ok(await responderOpsService.GetPcrRecordsAsync(reportId, ct))
            : StatusCode(StatusCodes.Status403Forbidden, new { message = "Only Responders and LDRRMO Administrators may view Patient Care Records." });

    [HttpPost("blotter")]
    public async Task<IActionResult> FileBlotterAsync([FromBody] CreateBlotterRequest request, CancellationToken ct) =>
        IsAuthorizedAgencyOrAdmin(ResponderUnitType.PNP)
            ? await responderOpsService.FileBlotterAsync(request, GetCurrentUserId(), ct) is { Success: true, Blotter: { } blotter }
                ? Ok(new { message = "Police blotter entry created and cryptographically sealed.", data = blotter })
                : BadRequest(new { message = "Failed to file police blotter entry." })
            : StatusCode(StatusCodes.Status403Forbidden, new { message = "Only PNP Police responders or LDRRMO Administrators may file police blotter entries." });

    [HttpGet("blotter")]
    public async Task<IActionResult> GetBlotterEntriesAsync([FromQuery] Guid? reportId, CancellationToken ct) =>
        IsAuthorizedResponderOrAdmin()
            ? Ok(await responderOpsService.GetBlotterEntriesAsync(reportId, ct))
            : StatusCode(StatusCodes.Status403Forbidden, new { message = "Only Responders and LDRRMO Administrators may view police blotter entries." });

    [HttpGet("hydrants")]
    public async Task<IActionResult> GetHydrantsAsync(CancellationToken ct) =>
        IsAuthorizedResponderOrAdmin()
            ? Ok(await responderOpsService.GetHydrantsAsync(ct))
            : StatusCode(StatusCodes.Status403Forbidden, new { message = "Only Responders and LDRRMO Administrators may view hydrants." });

    [HttpGet("colleagues")]
    public async Task<IActionResult> GetUnitColleaguesAsync(
        [FromQuery] string? query = null,
        [FromQuery] string? q = null,
        [FromQuery] ResponderUnitType? agency = null,
        CancellationToken ct = default)
    {
        if (HttpContext?.Items["UserRole"] is not UserRole role)
            return Unauthorized(new { message = "Authentication session required." });

        if (role != UserRole.Responder && role != UserRole.LDRRMO_Admin)
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Only Responders and LDRRMO Administrators may view unit colleagues." });

        ResponderUnitType callerUnit = await ResolveCallerUnitAsync(ct);
        string? effectiveQuery = !string.IsNullOrWhiteSpace(query) ? query : q;
        return Ok(await responderOpsService.GetUnitColleaguesAsync(callerUnit, role, effectiveQuery, agency, ct));
    }

    private async Task<ResponderUnitType> ResolveCallerUnitAsync(CancellationToken ct)
    {
        if (HttpContext?.Items["UserUnit"] is ResponderUnitType unit && unit != ResponderUnitType.None)
            return unit;

        if (HttpContext?.Items["User"] is User ctxUser && ctxUser.Unit != ResponderUnitType.None)
            return ctxUser.Unit;

        Guid? uid = GetCurrentUserId();
        if (uid.HasValue && uid.Value != Guid.Empty && userRepo is not null)
        {
            User? dbUser = await userRepo.GetByIdAsync(uid.Value, ct);
            if (dbUser is not null)
                return dbUser.Unit;
        }

        return ResponderUnitType.None;
    }

    private async Task<bool> CallerMayMutateUnitAsync(Guid? unitId, string? unitCode, CancellationToken ct)
    {
        if (HttpContext?.Items["UserRole"] is UserRole role && role == UserRole.LDRRMO_Admin)
            return true;

        ResponderUnitType callerUnit = await ResolveCallerUnitAsync(ct);
        if (callerUnit == ResponderUnitType.None)
            return false;

        // No explicit target means the service resolves the caller's own agency unit.
        if (!unitId.HasValue && string.IsNullOrWhiteSpace(unitCode))
            return true;

        List<DutyUnitResponse> ownRoster = await responderOpsService.GetRosterAsync(callerUnit, ct);
        return ownRoster.Any(u =>
            (unitId.HasValue && u.Id == unitId.Value) ||
            (!string.IsNullOrWhiteSpace(unitCode) && string.Equals(u.UnitCode, unitCode, StringComparison.OrdinalIgnoreCase)));
    }

    private bool IsAuthorizedResponderOrAdmin() =>
        HttpContext.Items["UserRole"] is UserRole role
            ? role == UserRole.LDRRMO_Admin || role == UserRole.Responder
            : false;

    private bool IsAuthorizedAgencyOrAdmin(ResponderUnitType requiredAgency) =>
        HttpContext.Items["UserRole"] is UserRole role
        && (role == UserRole.LDRRMO_Admin
            || (role == UserRole.Responder && HttpContext.Items["UserUnit"] is ResponderUnitType unit && unit == requiredAgency));

    private Guid? GetCurrentUserId() =>
        HttpContext.Items["UserId"] is Guid uid ? uid : null;
}
