// [Layer: Backend/Services/Implementations]
// Responsibility: Probes database connectivity and active user count outside API controllers.
// Universal Lambda Expressions (=>). Zero emojis.

using System.Diagnostics;
using Backend.Features.Data;
using Backend.Features.Services.Interfaces;
using Microsoft.EntityFrameworkCore;

namespace Backend.Features.Services.Implementations;

public sealed class HealthProbeService(AppDbContext db) : IHealthProbeService
{
    public async Task<DeepHealthProbeResult> CheckDeepHealthAsync(CancellationToken ct = default)
    {
        var sw = Stopwatch.StartNew();

        try
        {
            bool dbConnected = await db.Database.CanConnectAsync(ct);
            int userCount = dbConnected ? await db.Users.CountAsync(ct) : 0;
            sw.Stop();

            if (!dbConnected)
            {
                return new DeepHealthProbeResult(
                    DatabaseConnected: false,
                    DatabaseProvider: db.Database.ProviderName ?? "Unknown",
                    DatabaseLatencyMs: sw.ElapsedMilliseconds,
                    UserCount: 0,
                    Error: "DatabaseUnavailable");
            }

            return new DeepHealthProbeResult(
                DatabaseConnected: true,
                DatabaseProvider: db.Database.ProviderName ?? "Unknown",
                DatabaseLatencyMs: sw.ElapsedMilliseconds,
                UserCount: userCount);
        }
        catch (Exception ex)
        {
            sw.Stop();
            return new DeepHealthProbeResult(
                DatabaseConnected: false,
                DatabaseProvider: "Unknown",
                DatabaseLatencyMs: sw.ElapsedMilliseconds,
                UserCount: 0,
                Error: ex.GetType().Name);
        }
    }
}
