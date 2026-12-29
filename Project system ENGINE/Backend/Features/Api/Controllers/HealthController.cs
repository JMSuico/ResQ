// [Layer: Backend/Api/Controllers]
// Responsibility: Exposes high-speed health status endpoint for container probes and uptime checkers.
// Universal Lambda Expressions (=>). Zero emojis.

using Backend.Features.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Backend.Features.Api.Controllers;

[ApiController]
[AllowAnonymous]
[Route("api/health")]
[Route("health")]
public class HealthController : ControllerBase
{
    [HttpGet]
    [AllowAnonymous]
    public IActionResult CheckHealth() =>
        Ok(new { status = "healthy", service = "ResQTrack Incident AI Detection Engine", timestamp = DateTime.UtcNow });

    [HttpGet("deep")]
    [AllowAnonymous]
    public async Task<IActionResult> CheckDeepHealth([FromServices] IHealthProbeService healthProbeService, CancellationToken ct)
    {
        DeepHealthProbeResult probe = await healthProbeService.CheckDeepHealthAsync(ct);

        if (!probe.DatabaseConnected)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new
            {
                status = "degraded",
                databaseConnected = false,
                error = probe.Error ?? "DatabaseUnavailable",
                timestamp = DateTime.UtcNow
            });
        }

        return Ok(new
        {
            status = "healthy",
            service = "ResQTrack Incident AI Detection Engine",
            databaseConnected = true,
            databaseProvider = probe.DatabaseProvider,
            databaseLatencyMs = probe.DatabaseLatencyMs,
            userCount = probe.UserCount,
            timestamp = DateTime.UtcNow
        });
    }
}
