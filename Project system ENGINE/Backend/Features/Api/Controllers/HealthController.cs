// [Layer: Backend/Api/Controllers]
// Responsibility: Exposes high-speed health status endpoint for container probes and uptime checkers.
// Universal Lambda Expressions (=>). Zero emojis.

using System.Diagnostics;
using Backend.Features.Data;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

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
    public async Task<IActionResult> CheckDeepHealth([FromServices] AppDbContext db, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        bool dbConnected = false;

        try
        {
            dbConnected = await db.Database.CanConnectAsync(ct);
            int userCount = dbConnected ? await db.Users.CountAsync(ct) : 0;
            sw.Stop();

            if (!dbConnected)
            {
                return StatusCode(StatusCodes.Status503ServiceUnavailable, new
                {
                    status = "degraded",
                    databaseConnected = false,
                    error = "DatabaseUnavailable",
                    timestamp = DateTime.UtcNow
                });
            }

            return Ok(new
            {
                status = "healthy",
                service = "ResQTrack Incident AI Detection Engine",
                databaseConnected = true,
                databaseProvider = db.Database.ProviderName ?? "Unknown",
                databaseLatencyMs = sw.ElapsedMilliseconds,
                userCount,
                timestamp = DateTime.UtcNow
            });
        }
        catch (Exception ex)
        {
            sw.Stop();
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new
            {
                status = "degraded",
                databaseConnected = false,
                error = ex.GetType().Name,
                timestamp = DateTime.UtcNow
            });
        }
    }
}
