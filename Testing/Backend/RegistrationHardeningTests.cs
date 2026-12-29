// [Layer: Testing/Backend]
// Responsibility: TDD regression and hardening tests for flexible DateOfBirth JSON parsing, registration validation/length bounds, PostgreSQL DbUpdateException classification, post-commit audit resilience, 413 payload handling, and Supabase upload diagnostics.
// Universal lambda expressions (=>). Zero hardcoded secrets. Zero emojis.

using System.Net;
using System.Reflection;
using System.Text.Json;
using Backend.Features.Api.Controllers;
using Backend.Features.Api.DTOs;
using Backend.Features.Api.Middleware;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Implementations;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging.Abstractions;

namespace Backend.Tests;

public class RegistrationHardeningTests
{
    private const string ValidPngDataUrl =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    private static readonly JsonSerializerOptions WebJsonOptions = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = true
    };

    private static AppDbContext CreateInMemoryDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(databaseName: Guid.NewGuid().ToString())
            .Options);

    private static RegisterRequest CreateBaselineRequest(string? email = null) => new(
        Email: email ?? $"citizen.{Guid.NewGuid():N}@resqtrack.gov.ph",
        Password: "StrongPassword!2026",
        FullName: "Juan Dela Cruz",
        PhoneNumber: "+639171234567",
        Role: UserRole.Civilian,
        Unit: ResponderUnitType.None,
        IdCaptureDataUrl: ValidPngDataUrl,
        FaceCaptureDataUrl: ValidPngDataUrl,
        FirstName: "Juan",
        Surname: "Dela Cruz",
        GovernmentIdType: "PhilSys National ID",
        GovernmentIdNumber: "7109-1234-5678",
        ConfirmPassword: "StrongPassword!2026",
        ConsentAccepted: true);

    private sealed class StubHostEnvironment(string environmentName = "Production") : IWebHostEnvironment
    {
        public string EnvironmentName { get; set; } = environmentName;
        public string ApplicationName { get; set; } = "ResQTrack.Backend.Tests";
        public string WebRootPath { get; set; } = string.Empty;
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string ContentRootPath { get; set; } = Path.GetTempPath();
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    private sealed class ThrowingUserRepository(Exception exceptionToThrow) : IUserRepository
    {
        public Task<User?> GetByIdAsync(Guid id, CancellationToken ct = default) => Task.FromResult<User?>(null);
        public Task<User?> GetByIdWithDeletedAsync(Guid id, CancellationToken ct = default) => Task.FromResult<User?>(null);
        public Task<User?> GetByEmailAsync(string email, CancellationToken ct = default) => Task.FromResult<User?>(null);
        public Task<List<User>> GetAllAsync(CancellationToken ct = default) => Task.FromResult(new List<User>());
        public Task<List<User>> SearchUsersAsync(string? query, UserRole? role, ResponderUnitType? unit, AccountStatus? status, int page, int pageSize, CancellationToken ct = default) => Task.FromResult(new List<User>());
        public Task<int> CountUsersAsync(string? query, UserRole? role, ResponderUnitType? unit, AccountStatus? status, CancellationToken ct = default) => Task.FromResult(0);
        public Task<bool> ExistsEmailAsync(string email, CancellationToken ct = default) => Task.FromResult(false);
        public Task AddAsync(User user, CancellationToken ct = default) => Task.FromException(exceptionToThrow);
        public Task UpdateAsync(User user, CancellationToken ct = default) => Task.CompletedTask;
        public Task SoftDeleteAsync(Guid id, string adminEmail, CancellationToken ct = default) => Task.CompletedTask;
    }

    private sealed class ThrowingAuditLogRepository : IAuditLogRepository
    {
        public Task<string> GetLatestHashAsync(CancellationToken ct = default) => Task.FromResult("GENESIS_HASH");
        public Task AddAsync(AuditLog log, CancellationToken ct = default) =>
            Task.FromException(new InvalidOperationException("Simulated transient audit log failure."));
        public Task<List<AuditLog>> GetRecentAsync(int count = 50, CancellationToken ct = default) => Task.FromResult(new List<AuditLog>());
    }

    private sealed class FailingHttpMessageHandler(HttpStatusCode statusCode, string reasonPhrase) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(statusCode) { ReasonPhrase = reasonPhrase });
    }

    // -------------------------------------------------------------------------
    // 1. FlexibleNullableDateTimeJsonConverter & RegisterRequest DateOfBirth
    // -------------------------------------------------------------------------

    [Theory]
    [InlineData("null")]
    [InlineData("\"\"")]
    [InlineData("\"   \"")]
    public void RegisterRequest_DateOfBirth_BlankOrNull_DeserializesToNull(string dobJsonLiteral)
    {
        string json = $$"""
            {
              "email": "dob.null@resqtrack.gov.ph",
              "password": "StrongPassword!2026",
              "fullName": "Juan Dela Cruz",
              "dateOfBirth": {{dobJsonLiteral}}
            }
            """;

        RegisterRequest? req = JsonSerializer.Deserialize<RegisterRequest>(json, WebJsonOptions);

        Assert.NotNull(req);
        Assert.Null(req!.DateOfBirth);
    }

    [Theory]
    [InlineData("2004-02-20", 2004, 2, 20)]
    [InlineData("2004/02/20", 2004, 2, 20)]
    [InlineData("02/20/2004", 2004, 2, 20)]
    [InlineData("20/02/2004", 2004, 2, 20)]
    [InlineData("Feb 20, 2004", 2004, 2, 20)]
    [InlineData("Feb. 20, 2004", 2004, 2, 20)]
    [InlineData("20 Feb 2004", 2004, 2, 20)]
    [InlineData("2004-2-5", 2004, 2, 5)]
    [InlineData("2004-02-20T00:00:00+08:00", 2004, 2, 20)]
    [InlineData("20040220", 2004, 2, 20)]
    public void RegisterRequest_DateOfBirth_FlexibleFormats_DeserializesToExactUtcCalendarDate(
        string rawDob,
        int expectedYear,
        int expectedMonth,
        int expectedDay)
    {
        string json = $$"""
            {
              "email": "dob.valid@resqtrack.gov.ph",
              "password": "StrongPassword!2026",
              "fullName": "Juan Dela Cruz",
              "dateOfBirth": {{JsonSerializer.Serialize(rawDob)}}
            }
            """;

        RegisterRequest? req = JsonSerializer.Deserialize<RegisterRequest>(json, WebJsonOptions);

        Assert.NotNull(req);
        Assert.NotNull(req!.DateOfBirth);
        Assert.Equal(DateTimeKind.Utc, req.DateOfBirth!.Value.Kind);
        Assert.Equal(new DateTime(expectedYear, expectedMonth, expectedDay, 0, 0, 0, DateTimeKind.Utc), req.DateOfBirth.Value);
    }

    [Fact]
    public void RegisterRequest_DateOfBirth_InvalidString_ThrowsJsonExceptionWithClearMessage()
    {
        const string json = """
            {
              "email": "dob.invalid@resqtrack.gov.ph",
              "password": "StrongPassword!2026",
              "fullName": "Juan Dela Cruz",
              "dateOfBirth": "not-a-date"
            }
            """;

        JsonException ex = Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<RegisterRequest>(json, WebJsonOptions));
        Assert.Contains("dateOfBirth", ex.Message, StringComparison.OrdinalIgnoreCase);
    }

    // -------------------------------------------------------------------------
    // 2. AuthService Validation Hardening (Age, Unit Enum, DB Column Lengths)
    // -------------------------------------------------------------------------

    [Theory]
    [InlineData(9999)]
    [InlineData(-5)]
    [InlineData(151)]
    [InlineData(-1)]
    public async Task AuthService_RegisterWithDetailsAsync_OutOfRangeAge_Returns400ValidationError(int invalidAge)
    {
        using AppDbContext db = CreateInMemoryDbContext();
        var authService = new AuthService(new UserRepository(db), new SessionRepository(db), new AuditLogRepository(db), db);
        RegisterRequest req = CreateBaselineRequest() with { Age = invalidAge };

        var result = await authService.RegisterWithDetailsAsync(req, Path.GetTempPath());

        Assert.False(result.Success);
        Assert.Equal(400, result.StatusCode);
        Assert.Equal("VALIDATION_ERROR", result.ErrorCode);
    }

    [Fact]
    public async Task AuthService_RegisterWithDetailsAsync_UndefinedUnitEnum_Returns400ValidationError()
    {
        using AppDbContext db = CreateInMemoryDbContext();
        var authService = new AuthService(new UserRepository(db), new SessionRepository(db), new AuditLogRepository(db), db);
        RegisterRequest req = CreateBaselineRequest() with { Unit = (ResponderUnitType)999 };

        var result = await authService.RegisterWithDetailsAsync(req, Path.GetTempPath());

        Assert.False(result.Success);
        Assert.Equal(400, result.StatusCode);
        Assert.Equal("VALIDATION_ERROR", result.ErrorCode);
    }

    [Theory]
    [InlineData("PhoneNumber", 31)]
    [InlineData("Sex", 21)]
    [InlineData("ConsentNoticeVersion", 31)]
    [InlineData("Email", 181)]
    [InlineData("FirstName", 81)]
    [InlineData("DisplayName", 101)]
    [InlineData("FullName", 151)]
    [InlineData("ValidIdType", 51)]
    [InlineData("GovernmentIdType", 61)]
    [InlineData("DocumentVersion", 31)]
    [InlineData("IssuingAgency", 81)]
    public async Task AuthService_RegisterWithDetailsAsync_FieldExceedingMaxLength_Returns400ValidationErrorWithFieldName(
        string fieldName,
        int length)
    {
        using AppDbContext db = CreateInMemoryDbContext();
        var authService = new AuthService(new UserRepository(db), new SessionRepository(db), new AuditLogRepository(db), db);
        string oversized = fieldName == "Email"
            ? $"{new string('a', length - "@test.ph".Length)}@test.ph"
            : new string('X', length);

        RegisterRequest baseline = CreateBaselineRequest();
        RegisterRequest req = fieldName switch
        {
            "PhoneNumber" => baseline with { PhoneNumber = oversized },
            "Sex" => baseline with { Sex = oversized },
            "ConsentNoticeVersion" => baseline with { ConsentNoticeVersion = oversized },
            "Email" => baseline with { Email = oversized },
            "FirstName" => baseline with { FirstName = oversized },
            "DisplayName" => baseline with { DisplayName = oversized },
            "FullName" => baseline with { FullName = oversized },
            "ValidIdType" => baseline with { ValidIdType = oversized },
            "GovernmentIdType" => baseline with { GovernmentIdType = oversized },
            "DocumentVersion" => baseline with { DocumentVersion = oversized },
            "IssuingAgency" => baseline with { IssuingAgency = oversized },
            _ => throw new ArgumentOutOfRangeException(nameof(fieldName))
        };

        var result = await authService.RegisterWithDetailsAsync(req, Path.GetTempPath());

        Assert.False(result.Success);
        Assert.Equal(400, result.StatusCode);
        Assert.Equal("VALIDATION_ERROR", result.ErrorCode);
        Assert.Contains(fieldName, result.Error ?? string.Empty, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task AuthService_RegisterWithDetailsAsync_ValidIdTypeDerivedFromLongGovIdType_ClampsTo50Chars()
    {
        using AppDbContext db = CreateInMemoryDbContext();
        var authService = new AuthService(new UserRepository(db), new SessionRepository(db), new AuditLogRepository(db), db);
        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_reg_clamp_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);

        try
        {
            string govIdType58 = new('G', 58);
            RegisterRequest req = CreateBaselineRequest() with
            {
                GovernmentIdType = govIdType58,
                ValidIdType = null
            };

            var result = await authService.RegisterWithDetailsAsync(req, tempDir);

            Assert.True(result.Success, result.Error);
            Assert.Equal(201, result.StatusCode);
            Assert.NotNull(result.User);
            Assert.Equal(govIdType58, result.User!.GovernmentIdType);
            Assert.Equal(50, result.User.ValidIdType?.Length);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    // -------------------------------------------------------------------------
    // 3. DbUpdateException Classification & Post-Commit Audit Resilience
    // -------------------------------------------------------------------------

    [Theory]
    [InlineData("23505: duplicate key value violates unique constraint \"IX_Users_Email\"", 409, "EMAIL_CONFLICT")]
    [InlineData("22001: value too long for type character varying(30)", 400, "VALIDATION_ERROR")]
    [InlineData("08006: transient database connection reset", 500, "REGISTRATION_DB_ERROR")]
    public async Task AuthService_RegisterWithDetailsAsync_DbUpdateException_ClassifiedAccuratelyWithoutFake409(
        string innerDbMessage,
        int expectedStatus,
        string expectedCode)
    {
        using AppDbContext db = CreateInMemoryDbContext();
        var simulatedEx = new DbUpdateException("Save failed", new InvalidOperationException(innerDbMessage));
        var authService = new AuthService(
            new ThrowingUserRepository(simulatedEx),
            new SessionRepository(db),
            new AuditLogRepository(db),
            db);

        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_reg_dbex_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);

        try
        {
            var result = await authService.RegisterWithDetailsAsync(CreateBaselineRequest(), tempDir);

            Assert.False(result.Success);
            Assert.Equal(expectedStatus, result.StatusCode);
            Assert.Equal(expectedCode, result.ErrorCode);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public async Task AuthService_RegisterWithDetailsAsync_PostCommitAuditFailure_StillReturns201Created()
    {
        using AppDbContext db = CreateInMemoryDbContext();
        var authService = new AuthService(
            new UserRepository(db),
            new SessionRepository(db),
            new ThrowingAuditLogRepository(),
            db);

        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_reg_audit_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);

        try
        {
            var result = await authService.RegisterWithDetailsAsync(CreateBaselineRequest(), tempDir);

            Assert.True(result.Success, result.Error);
            Assert.Equal(201, result.StatusCode);
            Assert.NotNull(result.User);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    // -------------------------------------------------------------------------
    // 4. GlobalExceptionMiddleware 413 Preservation & AuthController Limit
    // -------------------------------------------------------------------------

    [Fact]
    public async Task GlobalExceptionMiddleware_BadHttpRequestException413_Preserves413StatusCode()
    {
        RequestDelegate failingNext = _ =>
            throw new BadHttpRequestException("Request body too large", StatusCodes.Status413PayloadTooLarge);

        var middleware = new GlobalExceptionMiddleware(
            failingNext,
            NullLogger<GlobalExceptionMiddleware>.Instance,
            new StubHostEnvironment("Production"));

        var context = new DefaultHttpContext();
        context.Response.Body = new MemoryStream();

        await middleware.InvokeAsync(context);

        Assert.Equal(StatusCodes.Status413PayloadTooLarge, context.Response.StatusCode);
        context.Response.Body.Seek(0, SeekOrigin.Begin);
        string body = await new StreamReader(context.Response.Body).ReadToEndAsync();
        using JsonDocument doc = JsonDocument.Parse(body);
        Assert.Equal(413, doc.RootElement.GetProperty("statusCode").GetInt32());
    }

    [Fact]
    public void AuthController_RegisterAsync_Declares50MbRequestSizeLimit()
    {
        MethodInfo? registerMethod = typeof(AuthController).GetMethod(nameof(AuthController.RegisterAsync));
        Assert.NotNull(registerMethod);

        CustomAttributeData? attrData = registerMethod!
            .GetCustomAttributesData()
            .FirstOrDefault(a => a.AttributeType == typeof(RequestSizeLimitAttribute));
        Assert.NotNull(attrData);
        Assert.Single(attrData!.ConstructorArguments);
        Assert.Equal(52_428_800L, Convert.ToInt64(attrData.ConstructorArguments[0].Value));
    }

    // -------------------------------------------------------------------------
    // 5. SupabaseCaptureStorageStrategy Non-Secret Failure Diagnostics
    // -------------------------------------------------------------------------

    [Fact]
    public async Task SupabaseCaptureStorageStrategy_SaveEncryptedAsync_LogsNonSecretStatusAndBucketOnFailure()
    {
        const string fakeSecretKey = "super-secret-service-role-key-do-not-log";
        using var handler = new FailingHttpMessageHandler(HttpStatusCode.Forbidden, "Bucket policy rejected");
        using var httpClient = new HttpClient(handler);
        var strategy = new SupabaseCaptureStorageStrategy(
            supabaseUrl: "https://example-project.supabase.co",
            serviceRoleKey: fakeSecretKey,
            bucketName: "resqtrack-captures",
            httpClient: httpClient);

        TextWriter originalErr = Console.Error;
        using var capturedErr = new StringWriter();
        Console.SetError(capturedErr);
        try
        {
            string? uri = await strategy.SaveEncryptedAsync("server-data/uploads/captures", "test-id.enc", [1, 2, 3, 4]);
            Assert.Null(uri);
        }
        finally
        {
            Console.SetError(originalErr);
        }

        string logged = capturedErr.ToString();
        Assert.Contains("403", logged, StringComparison.Ordinal);
        Assert.Contains("resqtrack-captures", logged, StringComparison.Ordinal);
        Assert.DoesNotContain(fakeSecretKey, logged, StringComparison.Ordinal);
    }
}
