// [Layer: Testing/Backend]
// Responsibility: Regression tests for Web App bug-hunt fixes across Auth, Governance, Settings, Reports, Alerts, Dispatch, and Triage.
// Universal lambda expressions (=>). Zero hardcoded API keys. Zero emojis.

using System.Text.Json;
using Backend.Features.Api.Controllers;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.IncidentVision;
using Backend.Features.Services.Interfaces;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using ResQTrack.Backend.Features.Services.Standby;

namespace Backend.Tests;

public class WebFlowBugHuntRegressionTests
{
    private const string TinyPngDataUrl =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

    private static AppDbContext CreateInMemoryDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"ResQTrack_WebBugHunt_{Guid.NewGuid():N}")
            .Options);

    private static async Task<User> SeedUserAsync(
        AppDbContext db,
        string email,
        UserRole role = UserRole.Civilian,
        ResponderUnitType unit = ResponderUnitType.None,
        AccountStatus status = AccountStatus.Verified,
        string identityProvider = "ManualReview")
    {
        var (hash, salt) = ScryptPasswordHelper.HashPassword("StrongPass123!@#");
        var user = new User
        {
            Email = email,
            FullName = $"{role} {unit}",
            Role = role,
            Unit = unit,
            Status = status,
            IdentityVerificationProvider = identityProvider,
            PasswordHash = hash,
            PasswordSalt = salt
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private sealed class StubGovIdStrategy : IStandbyGovIdAutoApproveStrategy
    {
        public string StrategyKey => "StubGovId";
        public Task<StandbyGovIdApprovalResult> EvaluateAndApproveAsync(StandbyGovIdApprovalRequest request, CancellationToken ct = default) =>
            Task.FromResult(new StandbyGovIdApprovalResult(false, "MANUAL_REVIEW", StrategyKey, "Stub", 0.0, "Stub", request.UserId, DateTime.UtcNow));
    }

    private sealed class StubAutoDispatchStrategy : IStandbyResponderAutoDispatchStrategy
    {
        public string StrategyKey => "StubDispatch";
        public Task<StandbyAutoDispatchResult> SelectAndDispatchOptimalUnitAsync(StandbyAutoDispatchRequest request, CancellationToken ct = default) =>
            Task.FromResult(new StandbyAutoDispatchResult(false, StrategyKey, "Stub", request.IncidentId, null, [], "Stub", DateTime.UtcNow));
    }

    private sealed class OnlineGenuineSceneVisionStub : IIncidentSceneAiAnalysisStrategy
    {
        public Task<IncidentImageAiAnalysisResponseDto> AnalyzeAsync(AnalyzeIncidentImageRequest request, CancellationToken ct = default) =>
            Task.FromResult(new IncidentImageAiAnalysisResponseDto(
                RoboflowModelId: "stub-rf",
                RoboflowPrediction: "car-crash",
                RoboflowConfidence: 0.91,
                RoboflowNeedsReview: false,
                RoboflowAuthTransport: "header-bearer",
                ClaudeModelUsed: "claude-sonnet-4-6",
                IsGenuineIncident: true,
                DetectedCategory: "VehicularAccident",
                RecommendedSeverity: "High",
                PointerIconType: "car-crash",
                SituationDescription: "Verified collision scene",
                VisibleHazards: "Traffic blockage",
                UncertaintyNotes: "",
                VerificationStatus: "AI_AUTO_APPROVED",
                RecommendedAgencyUnit: "PNP / RHU",
                AutoApproveEligible: true,
                AiVerificationStatus: "AI_AUTO_APPROVED",
                ClaudeRanOnline: true,
                RecommendedAgencies: ["PNP"],
                IsBlurryImage: false,
                IsNonIncidentRejection: false));
    }

    [Fact]
    public void StandbyAiController_GetStatus_RedactsApiKeyCompletely()
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Claude:ApiKey"] = "sk-ant-api03-TESTSECRET9876543210ABCDEF"
            })
            .Build();

        var controller = new StandbyAiController(
            config,
            new StubGovIdStrategy(),
            new StubAutoDispatchStrategy());

        OkObjectResult ok = Assert.IsType<OkObjectResult>(controller.GetStatus());
        string json = JsonSerializer.Serialize(ok.Value);
        Assert.DoesNotContain("sk-ant", json, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ABCDEF", json, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("Configured (redacted)", json, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SettingsController_GetSettings_EnforcesAdminRbac()
    {
        using var db = CreateInMemoryDbContext();
        var settingsService = new SettingsService(new SettingsRepository(db), new AuditLogRepository(db));
        var controller = new SettingsController(settingsService)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };

        controller.HttpContext.Items["UserRole"] = UserRole.Responder;
        var responderResult = Assert.IsType<ObjectResult>(await controller.GetSettingsAsync(CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, responderResult.StatusCode);

        controller.HttpContext.Items["UserRole"] = UserRole.Civilian;
        var civilianResult = Assert.IsType<ObjectResult>(await controller.GetSettingsAsync(CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, civilianResult.StatusCode);

        controller.HttpContext.Items["UserRole"] = UserRole.LDRRMO_Admin;
        var adminResult = await controller.GetSettingsAsync(CancellationToken.None);
        Assert.IsType<OkObjectResult>(adminResult);
    }

    [Fact]
    public async Task SettingsService_SequentialAndLockedUpdates_MaintainValidAuditHashChain()
    {
        using var db = CreateInMemoryDbContext();
        var settingsRepo = new SettingsRepository(db);
        var auditRepo = new AuditLogRepository(db);
        var service = new SettingsService(settingsRepo, auditRepo);
        Guid adminId = Guid.NewGuid();

        await service.UpdateSettingAsync("auto_dispatch_mode", "semi-automatic", adminId);
        await service.UpdateSettingAsync("auto_dispatch_mode", "automatic", adminId);

        List<AuditLog> logs = await db.AuditLogs.OrderBy(l => l.Timestamp).ToListAsync();
        Assert.Equal(2, logs.Count);
        Assert.Equal(new string('0', 64), logs[0].PreviousHash);
        Assert.Equal(logs[0].CurrentHash, logs[1].PreviousHash);
    }

    [Fact]
    public async Task AuthService_BiometricLogin_FallbackWithoutDb_BlocksPendingAndSuspendedAccounts()
    {
        using var db = CreateInMemoryDbContext();
        var userRepo = new UserRepository(db);
        var sessionRepo = new SessionRepository(db);
        var auditRepo = new AuditLogRepository(db);
        User pendingUser = await SeedUserAsync(db, "pending.bio@resqtrack.gov.ph", status: AccountStatus.Pending);
        User suspendedUser = await SeedUserAsync(db, "suspended.bio@resqtrack.gov.ph", status: AccountStatus.Suspended);

        var authWithoutDb = new AuthService(userRepo, sessionRepo, auditRepo, db: null);
        float[] vector = new float[128];
        vector[0] = 1.0f;

        var (pendingOk, pendingErr, _, _) = await authWithoutDb.BiometricLoginAsync(
            new BiometricLoginRequest(pendingUser.Email, vector),
            "127.0.0.1",
            "TestAgent");
        Assert.False(pendingOk);
        Assert.Contains("pending", pendingErr ?? string.Empty, StringComparison.OrdinalIgnoreCase);

        var (suspendedOk, suspendedErr, _, _) = await authWithoutDb.BiometricLoginAsync(
            new BiometricLoginRequest(suspendedUser.Email, vector),
            "127.0.0.1",
            "TestAgent");
        Assert.False(suspendedOk);
        Assert.Contains("suspended", suspendedErr ?? string.Empty, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task UserGovernanceService_BlocksSelfSuspensionSelfDemotion_AndSetsAdminProvisioned()
    {
        using var db = CreateInMemoryDbContext();
        var userRepo = new UserRepository(db);
        var sessionRepo = new SessionRepository(db);
        var auditRepo = new AuditLogRepository(db);
        var service = new UserGovernanceService(userRepo, sessionRepo, auditRepo, db);

        User admin = await SeedUserAsync(db, "admin.gov@resqtrack.gov.ph", UserRole.LDRRMO_Admin, identityProvider: "AdminProvisioned");
        User civilian = await SeedUserAsync(db, "civ.gov@resqtrack.gov.ph", UserRole.Civilian);

        var (selfSuspendOk, selfSuspendErr) = await service.UpdateUserStatusAsync(admin.Id, admin.Id, AccountStatus.Suspended);
        Assert.False(selfSuspendOk);
        Assert.Contains("own", selfSuspendErr ?? string.Empty, StringComparison.OrdinalIgnoreCase);

        var updateSelfDemote = new UpdateUserRequest(
            "Admin", null, "User", null, null, "Male", "O+", null,
            "Zamboanga del Norte", "Katipunan", "Poblacion", "Purok 1",
            null, null, null,
            UserRole.Civilian, ResponderUnitType.None, AccountStatus.Verified, null, null);
        var (selfDemoteOk, selfDemoteErr) = await service.UpdateUserAsync(admin.Id, updateSelfDemote, admin.Id);
        Assert.False(selfDemoteOk);
        Assert.Contains("own", selfDemoteErr ?? string.Empty, StringComparison.OrdinalIgnoreCase);

        var promoteCiv = new UpdateUserRequest(
            "Promoted", null, "Admin", null, null, "Female", "A+", null,
            "Zamboanga del Norte", "Katipunan", "Poblacion", "Purok 2",
            null, null, null,
            UserRole.LDRRMO_Admin, ResponderUnitType.None, AccountStatus.Verified, null, "Admin");
        var (promoteOk, _) = await service.UpdateUserAsync(civilian.Id, promoteCiv, admin.Id);
        Assert.True(promoteOk);

        User updatedCiv = await db.Users.FirstAsync(u => u.Id == civilian.Id);
        Assert.Equal("AdminProvisioned", updatedCiv.IdentityVerificationProvider);
    }

    [Fact]
    public async Task ReportService_FallbackGpsBlocksAutoApproval_AndSemiAutomaticDisablesAutoDispatch()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, "gps.fallback@resqtrack.gov.ph");
        db.DutyUnits.Add(new DutyUnit
        {
            UnitCode = "PNP-01",
            UnitName = "Katipunan PNP Patrol",
            Agency = ResponderUnitType.PNP,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5147,
            BaseLongitude = 123.2842
        });
        db.Settings.Add(new Settings
        {
            Key = "auto_dispatch_mode",
            Value = "semi-automatic",
            Category = "Dispatch"
        });
        await db.SaveChangesAsync();

        var service = new ReportService(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            incidentVisionStrategy: new OnlineGenuineSceneVisionStub(),
            incidentAutoApprovalStrategy: new ClaudeIncidentAutoApprovalStrategy(),
            db: db,
            standbyDispatchStrategy: new ClaudeAutoDispatchResponderStrategy(db),
            settingsRepo: new SettingsRepository(db));

        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_bug_hunt_reports_{Guid.NewGuid():N}");
        try
        {
            ReportResponse created = await service.CreateReportAsync(
                civilian.Id,
                new CreateReportRequest(
                    Title: "Highway Accident",
                    Note: "IP fallback geolocation",
                    Category: IncidentCategory.VehicularAccident,
                    Severity: IncidentSeverity.High,
                    Latitude: 8.5147,
                    Longitude: 123.2842,
                    GpsAccuracyMeters: 500,
                    IsHardwareGeolocated: false,
                    IsBlurry: false,
                    RequiresManualVerification: false,
                    LocationLabel: "Katipunan",
                    ImageDataUrl: TinyPngDataUrl),
                tempDir);

            Assert.Equal(ReportStatus.Reported, created.Status);
            Assert.False(created.AiAutoApproved);
            Assert.True(created.RequiresManualVerification);
            Assert.Null(created.AllocatedUnitId);
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    [Fact]
    public async Task ReportService_And_TriageService_BlockMutationsOnTerminalReports_AndPreserveOffDutyUnits()
    {
        using var db = CreateInMemoryDbContext();
        User admin = await SeedUserAsync(db, "admin.term@resqtrack.gov.ph", UserRole.LDRRMO_Admin);
        var offDutyUnit = new DutyUnit
        {
            UnitCode = "FIRE-OFF",
            UnitName = "Katipunan BFP OffDuty",
            Agency = ResponderUnitType.FIRE,
            Status = DutyStatus.OffDuty,
            BaseLatitude = 8.5147,
            BaseLongitude = 123.2842
        };
        var report = new Report
        {
            ReferenceCode = "RESQ-TERM-001",
            ReporterId = admin.Id,
            ReporterName = "Resident",
            ReporterRole = UserRole.Civilian,
            Title = "Resolved Blaze",
            Category = IncidentCategory.StructuralFire,
            Severity = IncidentSeverity.High,
            Status = ReportStatus.Resolved,
            AllocatedUnitId = offDutyUnit.Id,
            AllocatedUnitCode = offDutyUnit.UnitCode,
            CreatedAt = DateTime.UtcNow.AddHours(-1),
            ResolvedAt = DateTime.UtcNow.AddMinutes(-10),
            ClosedAt = DateTime.UtcNow.AddMinutes(-10)
        };
        db.DutyUnits.Add(offDutyUnit);
        db.Reports.Add(report);
        await db.SaveChangesAsync();

        var reportService = new ReportService(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            db: db);

        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_bug_hunt_term_{Guid.NewGuid():N}");
        try
        {
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                reportService.AddReportEvidenceAsync(
                    report.Id,
                    new CreateReportEvidenceRequest(ImageDataUrl: TinyPngDataUrl, Caption: "Late"),
                    admin.Id,
                    "Admin User",
                    tempDir));
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }

        var triageService = new TriageService(
            new ReportRepository(db),
            new DutyUnitRepository(db),
            new IncidentFixtureRepository(db),
            new AuditLogRepository(db),
            new UserRepository(db),
            db: db);

        InvalidOperationException sevEx = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            triageService.UpdateReportSeverityAsync(report.Id, admin.Id, IncidentSeverity.Critical));
        Assert.Contains("Resolved", sevEx.Message, StringComparison.OrdinalIgnoreCase);

        var (reopenOk, _) = await triageService.VerifyReportAsync(report.Id, admin.Id, new VerifyReportRequest(ReportStatus.Verified));
        Assert.True(reopenOk);

        Report reopened = await db.Reports.FirstAsync(r => r.Id == report.Id);
        DutyUnit persistedUnit = await db.DutyUnits.FirstAsync(u => u.Id == offDutyUnit.Id);
        Assert.Null(reopened.ClosedAt);
        Assert.Null(reopened.ResolvedAt);
        Assert.Equal(DutyStatus.OffDuty, persistedUnit.Status);
    }

    [Fact]
    public async Task DispatchRequestsController_EnforcesAgencyScoping_AndBlocksResponderAdminOrderSpoof()
    {
        using var db = CreateInMemoryDbContext();
        User pnpResponder = await SeedUserAsync(db, "pnp.disp@resqtrack.gov.ph", UserRole.Responder, ResponderUnitType.PNP);

        db.DispatchRequests.AddRange(
            new DispatchRequestRecord
            {
                RequestCode = "DSP-PNP-001",
                Direction = "ADMIN_ORDER",
                OriginUnit = "LDRRMO",
                TargetUnit = "PNP",
                Title = "Patrol",
                Status = "PENDING",
                CreatedAtUtc = DateTime.UtcNow,
                UpdatedAtUtc = DateTime.UtcNow
            },
            new DispatchRequestRecord
            {
                RequestCode = "DSP-FIRE-001",
                Direction = "ADMIN_ORDER",
                OriginUnit = "LDRRMO",
                TargetUnit = "FIRE",
                Title = "Hydrant",
                Status = "PENDING",
                CreatedAtUtc = DateTime.UtcNow,
                UpdatedAtUtc = DateTime.UtcNow
            });
        await db.SaveChangesAsync();

        var service = new DispatchRequestService(
            db,
            new AuditLogRepository(db),
            new UserRepository(db),
            new ReportRepository(db),
            new DutyUnitRepository(db));

        var controller = new DispatchRequestsController(service)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };
        controller.HttpContext.Items["UserRole"] = UserRole.Responder;
        controller.HttpContext.Items["UserUnit"] = ResponderUnitType.PNP;
        controller.HttpContext.Items["UserId"] = pnpResponder.Id;

        OkObjectResult getOk = Assert.IsType<OkObjectResult>(await controller.GetAllAsync(CancellationToken.None));
        List<DispatchRequestResponse> visible = Assert.IsAssignableFrom<List<DispatchRequestResponse>>(getOk.Value);
        Assert.Single(visible);
        Assert.Equal("DSP-PNP-001", visible[0].RequestCode);

        var spoofAdminOrder = Assert.IsType<ObjectResult>(await controller.CreateAsync(
            new CreateDispatchRequest(Direction: "ADMIN_ORDER", TargetUnit: "FIRE", OriginUnit: "LDRRMO", Title: "Spoof"),
            CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, spoofAdminOrder.StatusCode);
    }

    [Fact]
    public async Task AlertService_IsolatesCivilianAlerts_HydratesBroadcastMessage_AndRejectsMissingMarkRead()
    {
        using var db = CreateInMemoryDbContext();
        User admin = await SeedUserAsync(db, "admin.alrt@resqtrack.gov.ph", UserRole.LDRRMO_Admin);
        User civilianA = await SeedUserAsync(db, "civa.alrt@resqtrack.gov.ph", UserRole.Civilian);
        User civilianB = await SeedUserAsync(db, "civb.alrt@resqtrack.gov.ph", UserRole.Civilian);

        db.Reports.AddRange(
            new Report
            {
                Id = Guid.NewGuid(),
                ReferenceCode = "BRD-20261228-0001",
                ReporterId = admin.Id,
                ReporterName = "LDRRMO",
                ReporterRole = UserRole.LDRRMO_Admin,
                Title = "Typhoon Advisory",
                Note = "Expect heavy rainfall tonight.",
                Category = IncidentCategory.CrimeOrSecurity,
                Severity = IncidentSeverity.High,
                Status = ReportStatus.Verified,
                VisibilityScope = ResponderVisibilityScope.AllResponders,
                CreatedAt = DateTime.UtcNow,
                VerifiedAt = DateTime.UtcNow
            },
            new Report
            {
                Id = Guid.NewGuid(),
                ReferenceCode = "RESQ-PRIV-B",
                ReporterId = civilianB.Id,
                ReporterName = "Civilian B",
                ReporterRole = UserRole.Civilian,
                Title = "Private Accident",
                Category = IncidentCategory.VehicularAccident,
                Severity = IncidentSeverity.Medium,
                Status = ReportStatus.Reported,
                CreatedAt = DateTime.UtcNow
            });
        await db.SaveChangesAsync();

        var alertService = new AlertService(
            new AlertRepository(db),
            new ReportRepository(db),
            new AuditLogRepository(db),
            new UserRepository(db),
            db: db);

        List<AlertResponse> civAAlerts = await alertService.GetAlertsAsync(civilianA.Id);
        Assert.Single(civAAlerts);
        Assert.Equal("BRD-20261228-0001", civAAlerts[0].ReferenceCode);
        Assert.Equal("Expect heavy rainfall tonight.", civAAlerts[0].Message);

        bool markMissing = await alertService.TryMarkReadAsync(civilianA.Id, Guid.NewGuid().ToString());
        Assert.False(markMissing);
    }
}
