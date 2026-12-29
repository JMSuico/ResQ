using System.Reflection;
using Backend.Features.Api.DTOs;
using Backend.Features.Api.Middleware;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Services.Implementations;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using ResQTrack.Backend.Features.Services.Standby;

namespace Backend.Tests;

public class DualBffContractRegressionTests
{
    private static HashSet<string> GetPropertyNames<T>() =>
        typeof(T)
            .GetProperties(BindingFlags.Public | BindingFlags.Instance)
            .Select(p => p.Name)
            .ToHashSet(StringComparer.Ordinal);

    [Fact]
    public void WebBffContracts_PreserveAllRichProperties_WithoutRegression()
    {
        HashSet<string> reportProps = GetPropertyNames<ReportResponse>();
        Assert.Equal(58, reportProps.Count);
        Assert.Contains("DispatchedUnits", reportProps);
        Assert.Contains("PoliceBlotters", reportProps);
        Assert.Contains("RoboflowModelId", reportProps);
        Assert.Contains("ClaudeSituationSummary", reportProps);
        Assert.Contains("SubmittedIpAddress", reportProps);
        Assert.Contains("LastEditedAtUtc", reportProps);
        Assert.Contains("EditCount", reportProps);

        HashSet<string> dispatchProps = GetPropertyNames<DispatchRequestResponse>();
        // F1 Panelist Defense + Dispatch Headcount: appended DeclineReason, DeclinedAtUtc, IsAutoDeclined, RequestedResponderCount (22 -> 26)
        Assert.Equal(26, dispatchProps.Count);
        Assert.Contains("IpAddress", dispatchProps);
        Assert.Contains("RequestedByUserId", dispatchProps);
        Assert.Contains("EvidenceUrl", dispatchProps);
        Assert.Contains("DeclineReason", dispatchProps);
        Assert.Contains("DeclinedAtUtc", dispatchProps);
        Assert.Contains("IsAutoDeclined", dispatchProps);
        Assert.Contains("RequestedResponderCount", dispatchProps);

        HashSet<string> userDetailProps = GetPropertyNames<UserDetailResponse>();
        Assert.Equal(69, userDetailProps.Count);
        Assert.Contains("MedicalLicenseNumber", userDetailProps);
        Assert.Contains("BfpBadgeNumber", userDetailProps);
        Assert.Contains("PnpBadgeNumber", userDetailProps);
        Assert.Contains("IsCliProtectedSuperAdmin", userDetailProps);

        HashSet<string> auditProps = GetPropertyNames<AuditLog>();
        Assert.Contains("PreviousHash", auditProps);
        Assert.Contains("CurrentHash", auditProps);

        HashSet<string> analyticsSummaryProps = GetPropertyNames<AnalyticsSummaryResponse>();
        Assert.Equal(7, analyticsSummaryProps.Count);
        Assert.Contains("HeatmapMatrix", GetPropertyNames<RoleAnalyticsDashboardResponse>());
        Assert.Contains("Matrix", GetPropertyNames<HeatmapMatrixResponse>());

        HashSet<string> candidateScoreProps = GetPropertyNames<StandbyCandidateScoreDto>();
        Assert.Contains("ProximityScore", candidateScoreProps);
        Assert.Contains("FairnessRotationScore", candidateScoreProps);
        Assert.Contains("WorkloadScore", candidateScoreProps);
        Assert.Contains("CompositeScore", candidateScoreProps);

        HashSet<string> webSessionProps = GetPropertyNames<SessionResponse>();
        Assert.Contains("TargetDashboardUrl", webSessionProps);
        Assert.Contains("ValidationLayers", webSessionProps);
        Assert.Contains("BiometricStrategyUsed", webSessionProps);
    }

    [Fact]
    public void ApiControllers_MustInjectServicesOnly_NeverRepositoriesOrAppDbContext()
    {
        Assembly backendAssembly = typeof(Backend.Features.Api.Controllers.MobileController).Assembly;
        Type[] controllerTypes = backendAssembly
            .GetTypes()
            .Where(t => t.IsClass && !t.IsAbstract && t.Namespace == "Backend.Features.Api.Controllers")
            .ToArray();

        Assert.NotEmpty(controllerTypes);
        foreach (Type controller in controllerTypes)
        {
            foreach (ConstructorInfo ctor in controller.GetConstructors())
            {
                foreach (ParameterInfo param in ctor.GetParameters())
                {
                    Assert.DoesNotContain("Repository", param.ParameterType.Name, StringComparison.Ordinal);
                    Assert.NotEqual("AppDbContext", param.ParameterType.Name);
                }
            }
        }
    }

    [Fact]
    public void MobileBffContracts_ExposeLeanProjections_AndOmitWebForensicsAndPii()
    {
        HashSet<string> mobileSessionProps = GetPropertyNames<MobileSessionDto>();
        Assert.DoesNotContain("TargetDashboardUrl", mobileSessionProps);
        Assert.DoesNotContain("ValidationLayers", mobileSessionProps);
        Assert.DoesNotContain("BiometricStrategyUsed", mobileSessionProps);
        Assert.Contains("UserId", mobileSessionProps);
        Assert.Contains("Role", mobileSessionProps);
        Assert.Contains("Unit", mobileSessionProps);

        HashSet<string> mobileIncidentProps = GetPropertyNames<MobileIncidentSummaryDto>();
        Assert.Equal(19, mobileIncidentProps.Count);
        Assert.DoesNotContain("RoboflowModelId", mobileIncidentProps);
        Assert.DoesNotContain("RoboflowPrediction", mobileIncidentProps);
        Assert.DoesNotContain("RoboflowConfidence", mobileIncidentProps);
        Assert.DoesNotContain("ClaudeModelUsed", mobileIncidentProps);
        Assert.DoesNotContain("ClaudeSituationSummary", mobileIncidentProps);
        Assert.DoesNotContain("SubmittedIpAddress", mobileIncidentProps);
        Assert.DoesNotContain("ReporterContactNumber", mobileIncidentProps);
        Assert.DoesNotContain("PoliceBlotters", mobileIncidentProps);

        HashSet<string> mobileDispatchProps = GetPropertyNames<MobileDispatchSummaryDto>();
        Assert.Equal(19, mobileDispatchProps.Count);
        Assert.DoesNotContain("IpAddress", mobileDispatchProps);
        Assert.DoesNotContain("RequestedByUserId", mobileDispatchProps);
        Assert.DoesNotContain("EvidenceUrl", mobileDispatchProps);

        PropertyInfo sessionProp = typeof(MobileBootstrapResponse).GetProperty(nameof(MobileBootstrapResponse.Session))!;
        PropertyInfo reportsProp = typeof(MobileBootstrapResponse).GetProperty(nameof(MobileBootstrapResponse.ActiveReports))!;
        PropertyInfo dispatchesProp = typeof(MobileBootstrapResponse).GetProperty(nameof(MobileBootstrapResponse.ActiveDispatchRequests))!;
        Assert.Equal(typeof(MobileSessionDto), sessionProp.PropertyType);
        Assert.Equal(typeof(List<MobileIncidentSummaryDto>), reportsProp.PropertyType);
        Assert.Equal(typeof(List<MobileDispatchSummaryDto>), dispatchesProp.PropertyType);
    }

    [Fact]
    public async Task MobileBootstrap_CapsReportsAt50_FiltersActiveDispatches_Allowlists6Settings_AndComputesSqlUnreadCount()
    {
        await using var db = new AppDbContext(
            new DbContextOptionsBuilder<AppDbContext>()
                .UseInMemoryDatabase($"DualBffMobileTests_{Guid.NewGuid():N}")
                .Options);

        Guid responderId = Guid.NewGuid();
        Guid unitId = Guid.NewGuid();
        db.Users.Add(new User
        {
            Id = responderId,
            Email = "rhu.hardened@resqtrack.gov.ph",
            FullName = "Dr. Hardened Tester",
            PasswordHash = "hash",
            PasswordSalt = "salt",
            Role = UserRole.Responder,
            Unit = ResponderUnitType.RHU,
            Status = AccountStatus.Verified,
            FaceVerified = true
        });
        db.DutyUnits.Add(new DutyUnit
        {
            Id = unitId,
            UnitCode = "RHU-ALPHA",
            UnitName = "RHU Alpha",
            Agency = ResponderUnitType.RHU,
            CommanderName = "Dr. Tester",
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5142,
            BaseLongitude = 123.2862
        });

        for (int i = 0; i < 65; i++)
        {
            db.Reports.Add(new Report
            {
                Id = Guid.NewGuid(),
                ReferenceCode = $"RQ-2026-{i:D4}",
                ReporterId = responderId,
                ReporterName = "Reporter",
                Title = $"Incident {i}",
                Note = "Field note",
                Category = IncidentCategory.MedicalEmergency,
                Severity = IncidentSeverity.High,
                Status = ReportStatus.Verified,
                Latitude = 8.5147,
                Longitude = 123.2842,
                LocationLabel = "Katipunan",
                VisibilityScope = ResponderVisibilityScope.MedicOnly,
                RoboflowPrediction = "accident",
                ClaudeSituationSummary = "Forensic summary",
                SubmittedIpAddress = "10.0.0.1",
                CreatedAt = DateTime.UtcNow.AddMinutes(-i)
            });
        }

        // Seed 1 read alert state so unreadAlertCount = 64
        Report firstReport = db.Reports.Local.First();
        db.AlertReadStates.Add(new AlertReadState
        {
            Id = Guid.NewGuid(),
            UserId = responderId,
            ReportId = firstReport.Id,
            IsRead = true,
            ReadAt = DateTime.UtcNow
        });

        db.DispatchRequests.AddRange(
            new DispatchRequestRecord
            {
                Id = Guid.NewGuid(),
                RequestCode = "DSP-ACTIVE-1",
                Direction = "ADMIN_ORDER",
                TargetUnit = "RHU",
                OriginUnit = "LDRRMO",
                Title = "Active Order",
                Severity = "High",
                Status = "TO BE DEPLOYED",
                LocationLabel = "Katipunan",
                AllocatedUnitId = unitId,
                IpAddress = "192.168.1.50",
                RequestedByName = "Admin"
            },
            new DispatchRequestRecord
            {
                Id = Guid.NewGuid(),
                RequestCode = "DSP-CLOSED-1",
                Direction = "ADMIN_ORDER",
                TargetUnit = "RHU",
                OriginUnit = "LDRRMO",
                Title = "Closed Order",
                Severity = "Low",
                Status = "CLOSED",
                LocationLabel = "Katipunan",
                AllocatedUnitId = unitId,
                RequestedByName = "Admin"
            },
            new DispatchRequestRecord
            {
                Id = Guid.NewGuid(),
                RequestCode = "DSP-FIRE-1",
                Direction = "ADMIN_ORDER",
                TargetUnit = "FIRE",
                OriginUnit = "LDRRMO",
                Title = "Other Agency",
                Severity = "High",
                Status = "PENDING",
                LocationLabel = "Katipunan",
                RequestedByName = "Admin"
            });

        db.Settings.AddRange(
            new Settings { Id = Guid.NewGuid(), Key = "refreshIntervalSec", Value = "10" },
            new Settings { Id = Guid.NewGuid(), Key = "broadcastRadius", Value = "5000" },
            new Settings { Id = Guid.NewGuid(), Key = "laplacianThreshold", Value = "100.0" },
            new Settings { Id = Guid.NewGuid(), Key = "audioChimesEnabled", Value = "true" },
            new Settings { Id = Guid.NewGuid(), Key = "highContrastHud", Value = "false" },
            new Settings { Id = Guid.NewGuid(), Key = "EMERGENCY_BROADCAST_TICKER", Value = "NORMAL" },
            new Settings { Id = Guid.NewGuid(), Key = "DISPATCH_REQUESTS_LEDGER", Value = "[huge-internal-json]" },
            new Settings { Id = Guid.NewGuid(), Key = "AUDIT_HASH_CHAINING_ENABLED", Value = "true" });

        await db.SaveChangesAsync();

        var mobileReadRepo = new MobileReadRepository(db);
        var auth = new AuthService(new UserRepository(db), new SessionRepository(db), new AuditLogRepository(db), db: db);
        var responderOps = new RespondersService(new DutyUnitRepository(db), new IncidentFixtureRepository(db), new AuditLogRepository(db), db);
        var mobile = new MobileService(mobileReadRepo, responderOps, auth);

        MobileBootstrapResponse? bootstrap = await mobile.GetBootstrapAsync(responderId, UserRole.Responder, ResponderUnitType.RHU);

        Assert.NotNull(bootstrap);
        Assert.Equal(50, bootstrap!.ActiveReports.Count);
        Assert.Equal(64, bootstrap.UnreadAlertCount);
        Assert.Single(bootstrap.ActiveDispatchRequests);
        Assert.Equal("DSP-ACTIVE-1", bootstrap.ActiveDispatchRequests[0].RequestCode);
        Assert.Equal(6, bootstrap.Settings.Count);
        Assert.False(bootstrap.Settings.ContainsKey("DISPATCH_REQUESTS_LEDGER"));
        Assert.False(bootstrap.Settings.ContainsKey("AUDIT_HASH_CHAINING_ENABLED"));
    }

    [Fact]
    public async Task SessionVerificationMiddleware_RejectsLdrrmoAdmin_With403AdminMobileForbidden_ForApiAndTacticalHub()
    {
        await using var db = new AppDbContext(
            new DbContextOptionsBuilder<AppDbContext>()
                .UseInMemoryDatabase($"DualBffMiddlewareTests_{Guid.NewGuid():N}")
                .Options);

        Guid adminId = Guid.NewGuid();
        string rawToken = "test-mobile-admin-token-001";
        string tokenHash = SessionCookieHelper.HashSessionToken(rawToken);

        db.Users.Add(new User
        {
            Id = adminId,
            Email = "admin.middleware@resqtrack.gov.ph",
            FullName = "Admin Middleware Test",
            PasswordHash = "hash",
            PasswordSalt = "salt",
            Role = UserRole.LDRRMO_Admin,
            Unit = ResponderUnitType.LDRRMO,
            Status = AccountStatus.Verified,
            FaceVerified = true
        });
        db.Sessions.Add(new Session
        {
            Id = Guid.NewGuid(),
            UserId = adminId,
            TokenHash = tokenHash,
            ExpiresAt = DateTime.UtcNow.AddHours(2),
            IsRevoked = false
        });
        await db.SaveChangesAsync();

        var middleware = new SessionVerificationMiddleware(_ => Task.CompletedTask);
        var sessionRepo = new SessionRepository(db);
        var userRepo = new UserRepository(db);

        var apiContext = new DefaultHttpContext();
        apiContext.Request.Path = "/api/mobile/bootstrap";
        apiContext.Request.Headers["Authorization"] = $"Bearer {rawToken}";
        apiContext.Request.Headers["X-Client-Portal"] = "Mobile";
        apiContext.Response.Body = new MemoryStream();

        await middleware.InvokeAsync(apiContext, sessionRepo, userRepo);

        Assert.Equal(StatusCodes.Status403Forbidden, apiContext.Response.StatusCode);
        apiContext.Response.Body.Position = 0;
        string apiBody = await new StreamReader(apiContext.Response.Body).ReadToEndAsync();
        Assert.Contains("ADMIN_MOBILE_FORBIDDEN", apiBody, StringComparison.Ordinal);

        var hubContext = new DefaultHttpContext();
        hubContext.Request.Path = "/hubs/tactical/negotiate";
        hubContext.Request.QueryString = new QueryString($"?access_token={rawToken}");
        hubContext.Request.Headers["X-Client-Portal"] = "Mobile";
        hubContext.Response.Body = new MemoryStream();

        await middleware.InvokeAsync(hubContext, sessionRepo, userRepo);

        Assert.Equal(StatusCodes.Status403Forbidden, hubContext.Response.StatusCode);
        hubContext.Response.Body.Position = 0;
        string hubBody = await new StreamReader(hubContext.Response.Body).ReadToEndAsync();
        Assert.Contains("ADMIN_MOBILE_FORBIDDEN", hubBody, StringComparison.Ordinal);
    }
}
