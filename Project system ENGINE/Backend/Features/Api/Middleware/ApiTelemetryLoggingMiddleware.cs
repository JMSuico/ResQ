// [Layer: Backend/Api/Middleware]
// Responsibility: Captures structured API request telemetry (method, path, portal, status, latency, outcome) without logging credentials or payloads.
// DO NOT log request bodies, Authorization headers, session tokens, passwords, PasswordHash, or Base64 media frames.

using System.Diagnostics;

namespace Backend.Features.Api.Middleware;

public class ApiTelemetryLoggingMiddleware(
    RequestDelegate next,
    ILogger<ApiTelemetryLoggingMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext context)
    {
        var sw = Stopwatch.StartNew();

        try
        {
            await next(context);
        }
        finally
        {
            sw.Stop();
            LogTelemetry(context, sw.ElapsedMilliseconds);
        }
    }

    private void LogTelemetry(HttpContext context, long elapsedMs)
    {
        string method = context.Request.Method;
        string path = context.Request.Path.Value ?? "/";
        int statusCode = context.Response.StatusCode;

        if (ShouldSkipHealthyProbe(method, path, statusCode))
            return;

        string portal = ResolvePortal(context.Request);
        string outcome = ResolveOutcome(statusCode);
        string remoteIp = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";

        const string template =
            "[RESQ-API] {Method} {Path} | Portal={Portal} | Status={StatusCode} | ElapsedMs={ElapsedMs} | Outcome={Outcome} | Remote={RemoteIp}";

        if (statusCode >= StatusCodes.Status500InternalServerError)
        {
            logger.LogError(template, method, path, portal, statusCode, elapsedMs, outcome, remoteIp);
        }
        else if (statusCode >= StatusCodes.Status400BadRequest)
        {
            logger.LogWarning(template, method, path, portal, statusCode, elapsedMs, outcome, remoteIp);
        }
        else
        {
            logger.LogInformation(template, method, path, portal, statusCode, elapsedMs, outcome, remoteIp);
        }
    }

    private static bool ShouldSkipHealthyProbe(string method, string path, int statusCode)
    {
        if (statusCode != StatusCodes.Status200OK || !HttpMethods.IsGet(method))
            return false;

        string trimmedPath = path.Length > 1 ? path.TrimEnd('/') : path;
        return string.Equals(trimmedPath, "/api/health", StringComparison.OrdinalIgnoreCase)
            || string.Equals(trimmedPath, "/health", StringComparison.OrdinalIgnoreCase);
    }

    private static string ResolvePortal(HttpRequest request)
    {
        if (!request.Headers.TryGetValue("X-Client-Portal", out var portalHeader))
            return "Unknown";

        string normalized = portalHeader.ToString().Trim();
        if (string.Equals(normalized, "Web", StringComparison.OrdinalIgnoreCase))
            return "Web";
        if (string.Equals(normalized, "Mobile", StringComparison.OrdinalIgnoreCase))
            return "Mobile";

        return "Unknown";
    }

    private static string ResolveOutcome(int statusCode) =>
        statusCode switch
        {
            >= StatusCodes.Status500InternalServerError => "SERVER_ERROR",
            StatusCodes.Status401Unauthorized => "AUTH_FAILED",
            StatusCodes.Status403Forbidden => "FORBIDDEN",
            >= StatusCodes.Status400BadRequest => "VALIDATION_OR_CLIENT_ERROR",
            _ => "OK"
        };
}
