// [Layer: Backend/Api/Middleware]
// Responsibility: Validates session tokens and enforces per-request database verification of user status.
// DO NOT trust cached JWT claims without checking active database account status.

using System.Text;
using System.Text.Json;
using Backend.Features.Data.Enums;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Interfaces;

namespace Backend.Features.Api.Middleware;

public class SessionVerificationMiddleware(RequestDelegate next)
{
    private static readonly HashSet<string> PublicPaths = new(StringComparer.OrdinalIgnoreCase)
    {
        "/api/health",
        "/health",
        "/api/login",
        "/api/auth/login",
        "/api/logout",
        "/api/auth/logout",
        "/api/register",
        "/api/auth/register",
        "/api/auth/verification-providers",
        "/api/biometric-login",
        "/api/auth/biometric-login",
        "/api/login/biometric",
        "/api/auth/login/biometric",
        "/api/openapi/v1.json",
        "/scalar/v1",
        "/api/identity/ai-extract",
        "/api/identity/ai-status",
        "/api/standby-ai/status",
        "/api/reports/analyze-image",
        "/api/incidents/analyze-image",
        "/api/analytics/overview"
    };

    // Exact pre-registration identity endpoints (registration happens before a session exists).
    // Every other /api/identity* route requires an authenticated session.
    private static readonly HashSet<string> PublicIdentityPaths = new(StringComparer.OrdinalIgnoreCase)
    {
        "/api/identity/ai-status",
        "/api/identity/ai-extract",
        "/api/identity/ocr/extract",
        "/api/identity-documents/analyze",
        "/api/identity/biometrics/analyze-geometry",
        "/api/identity/biometrics/training-status",
        "/api/identity/roboflow/detect-face",
        "/api/identity/roboflow/detect-id"
    };

    private static string? NormalizeOrigin(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;

        string trimmed = value.Trim().TrimEnd('/');
        return Uri.TryCreate(trimmed, UriKind.Absolute, out Uri? uri)
            ? uri.GetLeftPart(UriPartial.Authority).TrimEnd('/')
            : trimmed;
    }

    private static bool MatchesConfiguredAdminOrigin(string? headerValue)
    {
        string? configuredRaw = Environment.GetEnvironmentVariable("ADMIN_PORTAL_ORIGIN");
        if (string.IsNullOrWhiteSpace(configuredRaw))
            return false;

        string? normalizedHeader = NormalizeOrigin(headerValue);
        if (string.IsNullOrWhiteSpace(normalizedHeader))
            return false;

        foreach (string candidate in configuredRaw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            string? normalizedConfigured = NormalizeOrigin(candidate);
            if (!string.IsNullOrWhiteSpace(normalizedConfigured) &&
                string.Equals(normalizedHeader, normalizedConfigured, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    private static bool HasAdminPort(string? value) =>
        !string.IsNullOrWhiteSpace(value) &&
        Uri.TryCreate(value.Trim(), UriKind.Absolute, out Uri? uri) &&
        uri.Port is 1996 or 5174;

    private static bool IsAdminOriginOrPort(string? value) =>
        HasAdminPort(value) || MatchesConfiguredAdminOrigin(value);

    internal static bool IsAdminPortRequest(HttpRequest request) =>
        (request.Headers.TryGetValue("Origin", out var originVal) && IsAdminOriginOrPort(originVal.ToString())) ||
        (request.Headers.TryGetValue("Referer", out var refererVal) && IsAdminOriginOrPort(refererVal.ToString())) ||
        (request.Headers.TryGetValue("X-Client-Port", out var portVal) && portVal.ToString().Trim() is "1996" or "5174");

    private static bool IsMobilePortalRequest(HttpRequest request) =>
        request.Headers.TryGetValue("X-Client-Portal", out var portalVal) &&
        string.Equals(portalVal.ToString().Trim(), "Mobile", StringComparison.OrdinalIgnoreCase);

    private static string? ExtractSessionToken(HttpRequest request, bool isTacticalHub)
    {
        string authHeader = request.Headers.Authorization.ToString();
        if (authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            string bearerToken = authHeader["Bearer ".Length..].Trim();
            if (!string.IsNullOrWhiteSpace(bearerToken))
                return bearerToken;
        }

        if (request.Headers.TryGetValue("X-Session-Token", out var sessionTokenHeader))
        {
            string customToken = sessionTokenHeader.ToString().Trim();
            if (!string.IsNullOrWhiteSpace(customToken))
                return customToken;
        }

        if (isTacticalHub && request.Query.TryGetValue("access_token", out var accessTokenVal))
        {
            string queryToken = accessTokenVal.ToString().Trim();
            if (!string.IsNullOrWhiteSpace(queryToken))
                return queryToken;
        }

        return SessionCookieHelper.ExtractToken(request);
    }

    public async Task InvokeAsync(HttpContext context, ISessionRepository sessionRepo, IUserRepository userRepo)
    {
        string rawPath = context.Request.Path.Value?.ToLowerInvariant() ?? string.Empty;
        string path = rawPath.TrimEnd('/');
        bool isTacticalHub = path == "/hubs/tactical" || path.StartsWith("/hubs/tactical/");

        // Skip only explicit public routes: health checks, static non-API paths, and pre-registration identity extraction endpoints.
        if (path == "/api/health" || path == "/health" || path.StartsWith("/api/health") || (!path.StartsWith("/api") && !isTacticalHub) || PublicPaths.Contains(path) || PublicIdentityPaths.Contains(path))
        {
            await next(context);
            return;
        }

        string? token = ExtractSessionToken(context.Request, isTacticalHub);
        if (string.IsNullOrWhiteSpace(token))
        {
            // For session endpoint, allow null to return empty/unauthorized without throwing
            if (path == "/api/session" || path == "/api/auth/session")
            {
                await next(context);
                return;
            }

            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            await context.Response.WriteAsJsonAsync(new { message = "Authentication session required." });
            return;
        }

        string tokenHash = SessionCookieHelper.HashSessionToken(token);
        var session = await sessionRepo.GetByTokenHashAsync(tokenHash);

        if (session == null || session.IsRevoked || session.ExpiresAt <= DateTime.UtcNow)
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            await context.Response.WriteAsJsonAsync(new { message = "Session is invalid or has expired." });
            return;
        }

        // Deterministic Security Check: Re-verify user's status in the database per request
        var user = await userRepo.GetByIdAsync(session.UserId);
        if (user == null || user.Status != AccountStatus.Verified)
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            await context.Response.WriteAsJsonAsync(new { 
                message = user?.Status == AccountStatus.Suspended 
                    ? "Account has been suspended by LDRRMO Administration." 
                    : "Account is pending verification." 
            });
            return;
        }

        // Enforce Port 1996 Restriction: Only LDRRMO_Admin is permitted on port 1996
        if (IsAdminPortRequest(context.Request) && user.Role != UserRole.LDRRMO_Admin)
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            await context.Response.WriteAsJsonAsync(new { message = "Port 1996 is restricted to LDRRMO Admin personnel." });
            return;
        }

        // Enforce Mobile Portal Isolation: LDRRMO_Admin must sign in on the LDRRMO Web Command Portal
        if (IsMobilePortalRequest(context.Request) && user.Role == UserRole.LDRRMO_Admin)
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            await context.Response.WriteAsJsonAsync(new
            {
                message = "Admin accounts must sign in on the LDRRMO Web Command Portal.",
                code = "ADMIN_MOBILE_FORBIDDEN"
            });
            return;
        }

        if (path.StartsWith("/api/standby-ai/auto-approve-gov-id") && user.Role != UserRole.LDRRMO_Admin)
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            await context.Response.WriteAsJsonAsync(new { message = "Only LDRRMO Administrators may trigger Gov-ID auto-approval." });
            return;
        }

        if (path == "/api/standby-ai/auto-dispatch-responder")
        {
            if (user.Role != UserRole.LDRRMO_Admin && user.Role != UserRole.Responder)
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                await context.Response.WriteAsJsonAsync(new { message = "Only LDRRMO Administrators and Responders may use auto-dispatch." });
                return;
            }

            if (user.Role == UserRole.Responder && await RequestsApplyDispatchAsync(context.Request))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                await context.Response.WriteAsJsonAsync(new { message = "Only LDRRMO Administrators may apply unit auto-dispatch mutations." });
                return;
            }
        }

        // Attach authenticated user identity to HttpContext items
        context.Items["UserId"] = user.Id;
        context.Items["UserRole"] = user.Role;
        context.Items["UserUnit"] = user.Unit;
        context.Items["UserEmail"] = user.Email;
        context.Items["User"] = user;

        await next(context);
    }

    private static async Task<bool> RequestsApplyDispatchAsync(HttpRequest request)
    {
        try
        {
            request.EnableBuffering();
            using var reader = new StreamReader(request.Body, Encoding.UTF8, detectEncodingFromByteOrderMarks: false, leaveOpen: true);
            string body = await reader.ReadToEndAsync();
            request.Body.Position = 0;

            if (string.IsNullOrWhiteSpace(body))
                return false;

            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                return false;

            foreach (JsonProperty prop in doc.RootElement.EnumerateObject())
            {
                if (string.Equals(prop.Name, "applyDispatch", StringComparison.OrdinalIgnoreCase))
                    return prop.Value.ValueKind == JsonValueKind.True;
            }
        }
        catch
        {
            if (request.Body.CanSeek)
                request.Body.Position = 0;
        }

        return false;
    }
}
