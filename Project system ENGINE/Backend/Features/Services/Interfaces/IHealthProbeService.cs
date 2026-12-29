// [Layer: Backend/Services/Interfaces]
// Responsibility: Defines deep database health probe service contract for HealthController.
// Universal Lambda Expressions (=>). Zero emojis.

namespace Backend.Features.Services.Interfaces;

public sealed record DeepHealthProbeResult(
    bool DatabaseConnected,
    string DatabaseProvider,
    long DatabaseLatencyMs,
    int UserCount,
    string? Error = null);

public interface IHealthProbeService
{
    Task<DeepHealthProbeResult> CheckDeepHealthAsync(CancellationToken ct = default);
}
