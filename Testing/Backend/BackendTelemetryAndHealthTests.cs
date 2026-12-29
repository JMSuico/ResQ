// [Layer: Testing/Backend]
// Responsibility: Verifies HealthController deep diagnostics and ApiTelemetryLoggingMiddleware structured logging & secret redaction.

using System.Net;
using System.Text;
using System.Text.Json;
using Backend.Features.Api.Controllers;
using Backend.Features.Api.Middleware;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Services.Implementations;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace Backend.Tests;

public class BackendTelemetryAndHealthTests
{
    private static AppDbContext CreateInMemoryDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"ResQTrack_TelemetryHealth_{Guid.NewGuid():N}")
            .Options);

    private sealed class CapturingLogger<T> : ILogger<T>
    {
        public sealed record LogRecord(LogLevel Level, string Message);

        public List<LogRecord> Entries { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            Entries.Add(new LogRecord(logLevel, formatter(state, exception)));
        }
    }

    private sealed class StubWebHostEnvironment : IWebHostEnvironment
    {
        public string ApplicationName { get; set; } = "Backend";
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string WebRootPath { get; set; } = string.Empty;
        public string EnvironmentName { get; set; } = Environments.Production;
        public string ContentRootPath { get; set; } = string.Empty;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    [Fact]
    public void HealthController_ParameterlessConstructor_AndCheckHealth_RemainValid()
    {
        var controller = new HealthController();

        IActionResult result = controller.CheckHealth();

        var ok = Assert.IsType<OkObjectResult>(result);
        Assert.Equal(StatusCodes.Status200OK, ok.StatusCode);

        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(ok.Value));
        Assert.Equal("healthy", doc.RootElement.GetProperty("status").GetString());
        Assert.Equal("ResQTrack Incident AI Detection Engine", doc.RootElement.GetProperty("service").GetString());
    }

    [Fact]
    public async Task HealthController_CheckDeepHealth_WithInMemoryDb_Returns200AndAccurateUserCount()
    {
        await using var db = CreateInMemoryDbContext();
        db.Users.AddRange(
            new User
            {
                Id = Guid.NewGuid(),
                Email = "responder1@resqtrack.gov.ph",
                FullName = "Responder One",
                PasswordHash = "hash-1",
                PasswordSalt = "salt-1",
                Role = UserRole.Responder,
                Status = AccountStatus.Verified,
                IsDeleted = false
            },
            new User
            {
                Id = Guid.NewGuid(),
                Email = "civilian1@resqtrack.gov.ph",
                FullName = "Civilian One",
                PasswordHash = "hash-2",
                PasswordSalt = "salt-2",
                Role = UserRole.Civilian,
                Status = AccountStatus.Verified,
                IsDeleted = false
            },
            new User
            {
                Id = Guid.NewGuid(),
                Email = "deleted@resqtrack.gov.ph",
                FullName = "Deleted User",
                PasswordHash = "hash-3",
                PasswordSalt = "salt-3",
                Role = UserRole.Civilian,
                Status = AccountStatus.Suspended,
                IsDeleted = true
            });
        await db.SaveChangesAsync();

        var controller = new HealthController();
        IActionResult result = await controller.CheckDeepHealth(new HealthProbeService(db), CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result);
        Assert.Equal(StatusCodes.Status200OK, ok.StatusCode);

        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(ok.Value));
        JsonElement root = doc.RootElement;
        Assert.Equal("healthy", root.GetProperty("status").GetString());
        Assert.Equal("ResQTrack Incident AI Detection Engine", root.GetProperty("service").GetString());
        Assert.True(root.GetProperty("databaseConnected").GetBoolean());
        Assert.False(string.IsNullOrWhiteSpace(root.GetProperty("databaseProvider").GetString()));
        Assert.True(root.GetProperty("databaseLatencyMs").GetInt64() >= 0);
        Assert.Equal(2, root.GetProperty("userCount").GetInt32());
    }

    [Fact]
    public async Task HealthController_CheckDeepHealth_WhenDbThrows_Returns503DegradedWithoutLeakingDetails()
    {
        var db = CreateInMemoryDbContext();
        await db.DisposeAsync();

        var controller = new HealthController();
        IActionResult result = await controller.CheckDeepHealth(new HealthProbeService(db), CancellationToken.None);

        var obj = Assert.IsType<ObjectResult>(result);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, obj.StatusCode);

        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(obj.Value));
        JsonElement root = doc.RootElement;
        Assert.Equal("degraded", root.GetProperty("status").GetString());
        Assert.False(root.GetProperty("databaseConnected").GetBoolean());
        Assert.Equal(nameof(ObjectDisposedException), root.GetProperty("error").GetString());
    }

    [Theory]
    [InlineData(200, "/api/mobile/dashboard", "OK", LogLevel.Information)]
    [InlineData(401, "/api/login", "AUTH_FAILED", LogLevel.Warning)]
    [InlineData(500, "/api/reports", "SERVER_ERROR", LogLevel.Error)]
    public async Task ApiTelemetryLoggingMiddleware_LogsExpectedFieldsAndNeverLeaksSecrets(
        int statusCode,
        string path,
        string expectedOutcome,
        LogLevel expectedLevel)
    {
        const string secretBearer = "SECRET_BEARER_TOKEN_987654";
        const string secretSession = "SECRET_SESSION_TOKEN_12345";
        const string secretPassword = "UltraSecretPassword!2026";
        const string secretBase64 = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD";

        var logger = new CapturingLogger<ApiTelemetryLoggingMiddleware>();
        var globalExceptionMiddleware = new GlobalExceptionMiddleware(
            next: context =>
            {
                if (statusCode == StatusCodes.Status500InternalServerError)
                {
                    throw new InvalidOperationException("Simulated backend fault");
                }

                context.Response.StatusCode = statusCode;
                return Task.CompletedTask;
            },
            logger: NullLogger<GlobalExceptionMiddleware>.Instance,
            _env: new StubWebHostEnvironment());

        var telemetryMiddleware = new ApiTelemetryLoggingMiddleware(
            next: globalExceptionMiddleware.InvokeAsync,
            logger: logger);

        var context = new DefaultHttpContext();
        context.Request.Method = "POST";
        context.Request.Path = path;
        context.Request.QueryString = new QueryString($"?password={secretPassword}&access_token={secretSession}");
        context.Request.Headers["X-Client-Portal"] = "Mobile";
        context.Request.Headers["Authorization"] = $"Bearer {secretBearer}";
        context.Request.Headers["X-Session-Token"] = secretSession;
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(
            $$"""{"password":"{{secretPassword}}","frame":"{{secretBase64}}"}"""));
        context.Connection.RemoteIpAddress = IPAddress.Loopback;

        await telemetryMiddleware.InvokeAsync(context);

        Assert.Single(logger.Entries);
        CapturingLogger<ApiTelemetryLoggingMiddleware>.LogRecord entry = logger.Entries[0];
        Assert.Equal(expectedLevel, entry.Level);
        Assert.StartsWith("[RESQ-API] ", entry.Message);
        Assert.Contains($"POST {path}", entry.Message);
        Assert.Contains("Portal=Mobile", entry.Message);
        Assert.Contains($"Status={statusCode}", entry.Message);
        Assert.Contains($"Outcome={expectedOutcome}", entry.Message);
        Assert.Contains("Remote=127.0.0.1", entry.Message);

        Assert.DoesNotContain(secretBearer, entry.Message);
        Assert.DoesNotContain(secretSession, entry.Message);
        Assert.DoesNotContain(secretPassword, entry.Message);
        Assert.DoesNotContain(secretBase64, entry.Message);
    }

    [Fact]
    public async Task ApiTelemetryLoggingMiddleware_SkipsHealthyProbe200_LogsDeepAndNon200HealthProbes()
    {
        var logger = new CapturingLogger<ApiTelemetryLoggingMiddleware>();
        int nextStatus = StatusCodes.Status200OK;

        var middleware = new ApiTelemetryLoggingMiddleware(
            next: ctx =>
            {
                ctx.Response.StatusCode = nextStatus;
                return Task.CompletedTask;
            },
            logger: logger);

        foreach (string probePath in new[] { "/api/health", "/health" })
        {
            var probeCtx = new DefaultHttpContext();
            probeCtx.Request.Method = "GET";
            probeCtx.Request.Path = probePath;
            await middleware.InvokeAsync(probeCtx);
        }

        Assert.Empty(logger.Entries);

        var deepCtx = new DefaultHttpContext();
        deepCtx.Request.Method = "GET";
        deepCtx.Request.Path = "/api/health/deep";
        await middleware.InvokeAsync(deepCtx);

        nextStatus = StatusCodes.Status503ServiceUnavailable;
        var degradedCtx = new DefaultHttpContext();
        degradedCtx.Request.Method = "GET";
        degradedCtx.Request.Path = "/api/health";
        await middleware.InvokeAsync(degradedCtx);

        Assert.Equal(2, logger.Entries.Count);
        Assert.Contains("GET /api/health/deep", logger.Entries[0].Message);
        Assert.Contains("Status=200", logger.Entries[0].Message);
        Assert.Contains("GET /api/health", logger.Entries[1].Message);
        Assert.Contains("Status=503", logger.Entries[1].Message);
        Assert.Contains("Outcome=SERVER_ERROR", logger.Entries[1].Message);
    }
}
