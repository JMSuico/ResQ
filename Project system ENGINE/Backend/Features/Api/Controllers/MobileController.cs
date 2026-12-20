// [Layer: Backend/Api/Controllers]
// Responsibility: Exposes mobile BFF bootstrap and push-device token registration endpoints for Civilian and Responder apps.
// Universal Lambda Expressions (=>). Injects Services ONLY. Zero emojis.

using Microsoft.AspNetCore.Mvc;
using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Api.Controllers;

[ApiController]
[Route("api/mobile")]
public class MobileController(IMobileService mobileService) : ControllerBase
{
    [HttpGet("bootstrap")]
    public async Task<IActionResult> GetBootstrapAsync(CancellationToken ct) =>
        !TryResolveMobileIdentity(out Guid userId, out UserRole role, out ResponderUnitType unit, out IActionResult? errorResult)
            ? errorResult!
            : await mobileService.GetBootstrapAsync(userId, role, unit, ct) is { } bootstrap
                ? Ok(bootstrap)
                : Unauthorized(new { message = "Session expired or user inactive." });

    [HttpPost("devices/register")]
    public async Task<IActionResult> RegisterDeviceAsync([FromBody] RegisterMobileDeviceRequest request, CancellationToken ct) =>
        !TryResolveMobileIdentity(out Guid userId, out _, out _, out IActionResult? errorResult)
            ? errorResult!
            : string.IsNullOrWhiteSpace(request.Token)
                ? BadRequest(new { message = "Push token is required." })
                : Ok(await mobileService.RegisterDeviceAsync(userId, request, ct));

    [HttpDelete("devices")]
    [HttpDelete("devices/{*token}")]
    public async Task<IActionResult> DeactivateDeviceAsync(
        [FromRoute] string? token = null,
        [FromQuery(Name = "token")] string? queryToken = null,
        CancellationToken ct = default)
    {
        if (!TryResolveMobileIdentity(out Guid userId, out _, out _, out IActionResult? errorResult))
            return errorResult!;

        string rawToken = !string.IsNullOrWhiteSpace(queryToken) ? queryToken : token ?? string.Empty;
        string normalizedToken = Uri.UnescapeDataString(rawToken).Trim();
        if (string.IsNullOrWhiteSpace(normalizedToken))
            return BadRequest(new { message = "Push token is required." });

        bool deactivated = await mobileService.DeactivateDeviceAsync(userId, normalizedToken, ct);
        return Ok(new
        {
            deactivated,
            message = deactivated
                ? "Device token deactivated."
                : "Device token not found or already inactive."
        });
    }

    private bool TryResolveMobileIdentity(
        out Guid userId,
        out UserRole role,
        out ResponderUnitType unit,
        out IActionResult? errorResult)
    {
        userId = Guid.Empty;
        role = default;
        unit = ResponderUnitType.None;
        errorResult = null;

        if (HttpContext?.Items["UserId"] is not Guid uid ||
            uid == Guid.Empty ||
            HttpContext.Items["UserRole"] is not UserRole userRole)
        {
            errorResult = Unauthorized(new { message = "Authentication required." });
            return false;
        }

        if (userRole == UserRole.LDRRMO_Admin)
        {
            errorResult = StatusCode(StatusCodes.Status403Forbidden, new
            {
                message = "Admin accounts must sign in on the LDRRMO Web Command Portal.",
                code = "ADMIN_MOBILE_FORBIDDEN"
            });
            return false;
        }

        userId = uid;
        role = userRole;
        unit = HttpContext.Items["UserUnit"] is ResponderUnitType callerUnit
            ? callerUnit
            : ResponderUnitType.None;
        return true;
    }
}
