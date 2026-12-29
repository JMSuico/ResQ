// [Layer: Testing/Backend]
// Responsibility: xUnit tests for Supabase Storage strategy, AES-256-GCM encryption round-trips, URI traversal guards, cross-site cookies, and Render admin origin isolation.
// Universal lambda expressions (=>). Zero real secrets. Zero emojis.

using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using Backend.Features.Api.Middleware;
using Backend.Features.Helpers.Infrastructure;
using Microsoft.AspNetCore.Http;

namespace Backend.Tests;

public class CloudPreDeployAndStorageTests
{
    private const string TinyPngDataUrl =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

    private sealed class InMemorySupabaseHttpHandler : HttpMessageHandler
    {
        public ConcurrentDictionary<string, byte[]> Objects { get; } = new(StringComparer.Ordinal);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            string path = request.RequestUri?.AbsolutePath ?? string.Empty;
            const string prefix = "/storage/v1/object/";
            if (!path.StartsWith(prefix, StringComparison.Ordinal))
            {
                return new HttpResponseMessage(HttpStatusCode.NotFound);
            }

            string key = path[prefix.Length..];

            if (request.Method == HttpMethod.Post)
            {
                byte[] body = request.Content is not null
                    ? await request.Content.ReadAsByteArrayAsync(cancellationToken)
                    : [];
                Objects[key] = body;
                return new HttpResponseMessage(HttpStatusCode.OK);
            }

            if (request.Method == HttpMethod.Head)
            {
                return new HttpResponseMessage(Objects.ContainsKey(key) ? HttpStatusCode.OK : HttpStatusCode.NotFound);
            }

            if (request.Method == HttpMethod.Get)
            {
                if (!Objects.TryGetValue(key, out byte[]? stored))
                {
                    return new HttpResponseMessage(HttpStatusCode.NotFound);
                }

                var response = new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new ByteArrayContent(stored)
                };
                response.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
                return response;
            }

            if (request.Method == HttpMethod.Delete)
            {
                Objects.TryRemove(key, out _);
                return new HttpResponseMessage(HttpStatusCode.OK);
            }

            return new HttpResponseMessage(HttpStatusCode.MethodNotAllowed);
        }
    }

    [Fact]
    public async Task SupabaseCaptureStorageStrategy_RoundTripsEncryptedCapture_AndRejectsTraversalUris()
    {
        using var handler = new InMemorySupabaseHttpHandler();
        using var httpClient = new HttpClient(handler);
        var strategy = new SupabaseCaptureStorageStrategy(
            supabaseUrl: "https://example-project.supabase.co",
            serviceRoleKey: "test-service-role-token",
            bucketName: "resqtrack-captures",
            httpClient: httpClient);

        Assert.True(strategy.IsConfigured);

        CaptureStorageHelper.SetStrategyForTesting(strategy);
        try
        {
            string? storedUri = await CaptureStorageHelper.SaveCaptureDataUrlAsync(
                TinyPngDataUrl,
                Path.Combine("server-data", "uploads", "reports"),
                "REPORT");

            Assert.NotNull(storedUri);
            Assert.StartsWith("supabase://resqtrack-captures/reports/", storedUri!, StringComparison.Ordinal);
            Assert.True(CaptureStorageHelper.IsPathWithinAllowedRoots(storedUri));
            Assert.True(await CaptureStorageHelper.CaptureExistsAsync(storedUri));

            // Uploaded payload in Supabase Storage MUST be AES-256-GCM encrypted ("RQTC" magic header)
            byte[] storedCipher = Assert.Single(handler.Objects.Values);
            Assert.True(storedCipher.Length > 32);
            Assert.Equal((byte)'R', storedCipher[0]);
            Assert.Equal((byte)'Q', storedCipher[1]);
            Assert.Equal((byte)'T', storedCipher[2]);
            Assert.Equal((byte)'C', storedCipher[3]);

            // ReadCaptureFileAsync decrypts back to authentic PNG bytes
            var (decryptedBytes, contentType) = await CaptureStorageHelper.ReadCaptureFileAsync(storedUri);
            Assert.Equal("image/png", contentType);
            Assert.True(decryptedBytes.Length > 8);
            Assert.Equal(0x89, decryptedBytes[0]);
            Assert.Equal(0x50, decryptedBytes[1]);
            Assert.Equal(0x4E, decryptedBytes[2]);
            Assert.Equal(0x47, decryptedBytes[3]);

            // DeleteCaptureAsync removes object from Supabase Storage
            await CaptureStorageHelper.DeleteCaptureAsync(storedUri);
            Assert.False(await CaptureStorageHelper.CaptureExistsAsync(storedUri));
        }
        finally
        {
            CaptureStorageHelper.SetStrategyForTesting(null);
        }

        // Traversal & malformed supabase:// URIs MUST fail closed
        string[] maliciousUris =
        [
            "supabase://resqtrack-captures/../etc/passwd",
            "supabase://resqtrack-captures/reports/../../appsettings.json",
            "supabase://resqtrack-captures/reports\\evil.enc",
            "supabase://bad bucket/reports/file.enc",
            "supabase://resqtrack-captures/reports/file%2e%2e.enc"
        ];

        foreach (string uri in maliciousUris)
        {
            Assert.False(SupabaseCaptureStorageStrategy.TryParseSupabaseCaptureUri(uri, out _, out _));
            Assert.False(CaptureStorageHelper.IsPathWithinAllowedRoots(uri));
        }
    }

    [Fact]
    public async Task CaptureStorageHelper_LocalEncryptedDiskFallback_WorksWhenSupabaseUnconfigured()
    {
        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_local_storage_{Guid.NewGuid():N}");
        CaptureStorageHelper.SetStrategyForTesting(new LocalEncryptedCaptureStorageStrategy());
        try
        {
            string? path = await CaptureStorageHelper.SaveCaptureDataUrlAsync(TinyPngDataUrl, tempDir, "LOCAL");
            Assert.NotNull(path);
            Assert.False(SupabaseCaptureStorageStrategy.IsSupabaseCaptureUri(path));
            Assert.True(await CaptureStorageHelper.CaptureExistsAsync(path));

            var (bytes, contentType) = await CaptureStorageHelper.ReadCaptureFileAsync(path);
            Assert.Equal("image/png", contentType);
            Assert.Equal(0x89, bytes[0]);

            await CaptureStorageHelper.DeleteCaptureAsync(path);
            Assert.False(await CaptureStorageHelper.CaptureExistsAsync(path));
        }
        finally
        {
            CaptureStorageHelper.SetStrategyForTesting(null);
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    [Fact]
    public void SessionCookieHelper_CrossSiteFlag_UsesSameSiteNoneOnlyWhenHttpsAndEnabled()
    {
        string? prev = Environment.GetEnvironmentVariable("COOKIE_CROSS_SITE");
        try
        {
            Environment.SetEnvironmentVariable("COOKIE_CROSS_SITE", null);
            Assert.False(SessionCookieHelper.IsCrossSiteCookieEnabled(isHttps: true));

            Environment.SetEnvironmentVariable("COOKIE_CROSS_SITE", "true");
            Assert.False(SessionCookieHelper.IsCrossSiteCookieEnabled(isHttps: false));
            Assert.True(SessionCookieHelper.IsCrossSiteCookieEnabled(isHttps: true));

            var ctx = new DefaultHttpContext();
            SessionCookieHelper.AppendSessionCookie(ctx.Response, "sample_token_value", DateTime.UtcNow.AddDays(1), isHttps: true);
            string setCookie = ctx.Response.Headers.SetCookie.ToString();
            Assert.Contains("samesite=none", setCookie, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("secure", setCookie, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("httponly", setCookie, StringComparison.OrdinalIgnoreCase);
        }
        finally
        {
            Environment.SetEnvironmentVariable("COOKIE_CROSS_SITE", prev);
        }
    }

    [Fact]
    public void SessionVerificationMiddleware_AdminPortalOrigin_RecognizesCloudAdminOrigin()
    {
        string? prev = Environment.GetEnvironmentVariable("ADMIN_PORTAL_ORIGIN");
        try
        {
            Environment.SetEnvironmentVariable("ADMIN_PORTAL_ORIGIN", "https://resqtrack-admin.onrender.com/");

            var adminOriginCtx = new DefaultHttpContext();
            adminOriginCtx.Request.Headers["Origin"] = "https://resqtrack-admin.onrender.com";
            Assert.True(SessionVerificationMiddleware.IsAdminPortRequest(adminOriginCtx.Request));

            var publicOriginCtx = new DefaultHttpContext();
            publicOriginCtx.Request.Headers["Origin"] = "https://resqtrack-public.vercel.app";
            Assert.False(SessionVerificationMiddleware.IsAdminPortRequest(publicOriginCtx.Request));
        }
        finally
        {
            Environment.SetEnvironmentVariable("ADMIN_PORTAL_ORIGIN", prev);
        }
    }
}
