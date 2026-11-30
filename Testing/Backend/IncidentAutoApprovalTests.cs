// [Layer: Testing/Backend]
// Responsibility: xUnit contract tests for Incident AI Auto-Approval Strategy, monitor/camera prompt resilience, fail-closed checks, and ReportService 4-arg backward compatibility.
// Invariant: C# .NET 10, xUnit 2.9.3, universal lambda expressions (=>), zero hardcoded API keys, zero emojis.

using System.IO.Compression;
using System.Net;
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
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;

namespace Backend.Tests;

public class IncidentAutoApprovalTests
{
    private const string TinyPngDataUrl =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

    private static AppDbContext CreateInMemoryDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"ResQTrack_AutoApprove_{Guid.NewGuid():N}")
            .Options);

    private static async Task<User> SeedUserAsync(AppDbContext db, UserRole role = UserRole.Civilian, string email = "auto.reporter@resqtrack.gov.ph")
    {
        var (hash, salt) = ScryptPasswordHelper.HashPassword("StrongPass123!@#");
        var user = new User
        {
            Email = email,
            FullName = role == UserRole.LDRRMO_Admin ? "LDRRMO Commander" : "Resident Reporter",
            Role = role,
            Status = AccountStatus.Verified,
            PasswordHash = hash,
            PasswordSalt = salt
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static CreateReportRequest BuildSampleReportRequest(
        bool isBlurry = false,
        string? imageDataUrl = TinyPngDataUrl,
        IncidentCategory category = IncidentCategory.VehicularAccident) =>
        new(
            Title: "Roadway Collision",
            Note: "Vehicle crash captured on live incident camera",
            Category: category,
            Severity: IncidentSeverity.High,
            Latitude: 8.5147,
            Longitude: 123.2842,
            GpsAccuracyMeters: 6.0,
            IsHardwareGeolocated: true,
            IsBlurry: isBlurry,
            RequiresManualVerification: true,
            LocationLabel: "Barangay Uno, Katipunan",
            ImageDataUrl: imageDataUrl,
            ReporterContactNumber: "09171234567");

    [Fact]
    public async Task CreateReportAsync_AutoApprovesGenuineOnlineCameraIncident_WhenAutoApprovalStrategyInjected()
    {
        using var db = CreateInMemoryDbContext();
        var reporter = await SeedUserAsync(db);

        var roboflowStub = new StubRoboflowStrategy(new RoboflowAccidentDetectionResult(
            ModelId: RoboflowServerlessAccidentDetectionStrategy.DefaultModelId,
            Prediction: "Needs-Manual-Review",
            Confidence: 0.45,
            NeedsReview: true,
            AuthTransport: "LOCAL_FALLBACK_NO_API_KEY",
            RawJson: "{}"));

        var claudeClientStub = new StubClaudeMessagesClient(
            modelUsed: "claude-haiku-4-5-20251001",
            rawResponseJson: """
                {"isGenuineIncident":true,"detectedCategory":"VehicularAccident","recommendedSeverity":"High","pointerIconType":"car-crash","situationDescription":"Two-vehicle collision visible on live camera monitor frame.","visibleHazards":"Deformed front bumper, debris across lane","uncertaintyNotes":"Single camera angle."}
                """);

        var dualStrategy = new DualStageIncidentSceneAiStrategy(
            roboflowStub,
            new ClaudeHaikuIncidentVisionStrategy(claudeClientStub));

        var reportService = new ReportService(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            dualStrategy,
            new ClaudeIncidentAutoApprovalStrategy());

        string tempDir = Path.Combine(Path.GetTempPath(), "resq_auto_approve_" + Guid.NewGuid().ToString("N"));
        try
        {
            var created = await reportService.CreateReportAsync(reporter.Id, BuildSampleReportRequest(), tempDir);

            Assert.Equal(ReportStatus.Verified, created.Status);
            Assert.NotNull(created.VerifiedAt);
            Assert.False(created.RequiresManualVerification);
            Assert.True(created.AiAutoApproved);
            Assert.Equal("AI_AUTO_APPROVED", created.AiVerificationStatus);
            Assert.Equal("VehicularAccident", created.ClaudeIncidentCategory);

            // Verify prompt instructs Claude to evaluate monitor/screen captures and ignore RESQTRACK EVIDENCE ribbon
            Assert.Contains("RESQTRACK EVIDENCE", claudeClientStub.LastSerializedPayload ?? string.Empty);
            Assert.Contains("monitor", claudeClientStub.LastSerializedPayload ?? string.Empty);

            var persisted = await db.Reports.FirstAsync(r => r.Id == created.Id);
            Assert.Equal(ReportStatus.Verified, persisted.Status);
            Assert.NotNull(persisted.VerifiedAt);
            Assert.False(persisted.RequiresManualVerification);
            Assert.Contains("AI_AUTO_APPROVED", persisted.AiAnalysisJson ?? string.Empty);

            var autoAudit = await db.AuditLogs.FirstOrDefaultAsync(a => a.Action == "REPORT_AI_AUTO_APPROVED");
            Assert.NotNull(autoAudit);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public async Task CreateReportAsync_FailsClosed_WhenImageIsNonIncident_Blurry_OrOfflineFallback()
    {
        using var db = CreateInMemoryDbContext();
        var reporter = await SeedUserAsync(db);
        string tempDir = Path.Combine(Path.GetTempPath(), "resq_fail_closed_" + Guid.NewGuid().ToString("N"));

        try
        {
            // Case 1: NonIncident verdict from online Claude Haiku 4.5
            var nonIncidentDual = new DualStageIncidentSceneAiStrategy(
                new StubRoboflowStrategy(new RoboflowAccidentDetectionResult(
                    RoboflowServerlessAccidentDetectionStrategy.DefaultModelId, "Non-Accident", 0.91, true, "Authorization: Bearer (header)", "{}")),
                new ClaudeHaikuIncidentVisionStrategy(new StubClaudeMessagesClient(
                    "claude-haiku-4-5-20251001",
                    """
                    {"isGenuineIncident":false,"detectedCategory":"NonIncident","recommendedSeverity":"Low","pointerIconType":"hazard","situationDescription":"Empty office desk with no emergency.","visibleHazards":"none","uncertaintyNotes":"No emergency present."}
                    """)));

            var nonIncidentService = new ReportService(
                new ReportRepository(db),
                new UserRepository(db),
                new AuditLogRepository(db),
                nonIncidentDual,
                new ClaudeIncidentAutoApprovalStrategy());

            var nonIncidentReport = await nonIncidentService.CreateReportAsync(reporter.Id, BuildSampleReportRequest(), tempDir);
            Assert.Equal(ReportStatus.Reported, nonIncidentReport.Status);
            Assert.Null(nonIncidentReport.VerifiedAt);
            Assert.False(nonIncidentReport.AiAutoApproved);
            Assert.Equal("AI_NON_INCIDENT_FLAGGED", nonIncidentReport.AiVerificationStatus);

            // Case 2: Blurry image (even when AI sees an emergency)
            var genuineDual = new DualStageIncidentSceneAiStrategy(
                new StubRoboflowStrategy(new RoboflowAccidentDetectionResult(
                    RoboflowServerlessAccidentDetectionStrategy.DefaultModelId, "Accident", 0.95, false, "Authorization: Bearer (header)", "{}")),
                new ClaudeHaikuIncidentVisionStrategy(new StubClaudeMessagesClient(
                    "claude-haiku-4-5-20251001",
                    """
                    {"isGenuineIncident":true,"detectedCategory":"VehicularAccident","recommendedSeverity":"High","pointerIconType":"car-crash","situationDescription":"Highway vehicle collision.","visibleHazards":"Damaged vehicles","uncertaintyNotes":"Single frame."}
                    """)));

            var genuineService = new ReportService(
                new ReportRepository(db),
                new UserRepository(db),
                new AuditLogRepository(db),
                genuineDual,
                new ClaudeIncidentAutoApprovalStrategy());

            var blurryReport = await genuineService.CreateReportAsync(reporter.Id, BuildSampleReportRequest(isBlurry: true), tempDir);
            Assert.Equal(ReportStatus.Reported, blurryReport.Status);
            Assert.Null(blurryReport.VerifiedAt);
            Assert.False(blurryReport.AiAutoApproved);
            Assert.Equal("PENDING_MANUAL_REVIEW", blurryReport.AiVerificationStatus);

            // Case 3: Both Roboflow and Claude offline (fallback only -> never blind auto-approve)
            var emptyConfig = new ConfigurationBuilder().Build();
            var offlineDual = new DualStageIncidentSceneAiStrategy(
                new StubRoboflowStrategy(new RoboflowAccidentDetectionResult(
                    RoboflowServerlessAccidentDetectionStrategy.DefaultModelId, "Needs-Manual-Review", 0.45, true, "LOCAL_FALLBACK_NO_API_KEY", "{}")),
                new ClaudeHaikuIncidentVisionStrategy(new OfflineClaudeMessagesClient(), emptyConfig));

            var offlineService = new ReportService(
                new ReportRepository(db),
                new UserRepository(db),
                new AuditLogRepository(db),
                offlineDual,
                new ClaudeIncidentAutoApprovalStrategy());

            var offlineReport = await offlineService.CreateReportAsync(reporter.Id, BuildSampleReportRequest(), tempDir);
            Assert.Equal(ReportStatus.Reported, offlineReport.Status);
            Assert.Null(offlineReport.VerifiedAt);
            Assert.False(offlineReport.AiAutoApproved);
            Assert.Equal("PENDING_MANUAL_REVIEW", offlineReport.AiVerificationStatus);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public async Task AutoApprovePendingReportWithAiAsync_UpgradesPendingReport_AndRefusesNonIncident()
    {
        using var db = CreateInMemoryDbContext();
        var reporter = await SeedUserAsync(db, UserRole.Civilian, "civ@resqtrack.gov.ph");
        var admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, "admin@resqtrack.gov.ph");
        string tempDir = Path.Combine(Path.GetTempPath(), "resq_pending_upgrade_" + Guid.NewGuid().ToString("N"));

        try
        {
            // Seed pending report using 4-arg service (initial status Reported)
            var initialService = new ReportService(
                new ReportRepository(db),
                new UserRepository(db),
                new AuditLogRepository(db));

            var pendingGenuine = await initialService.CreateReportAsync(reporter.Id, BuildSampleReportRequest(), tempDir);
            var pendingFake = await initialService.CreateReportAsync(reporter.Id, BuildSampleReportRequest(), tempDir);

            Assert.Equal(ReportStatus.Reported, pendingGenuine.Status);
            Assert.Equal(ReportStatus.Reported, pendingFake.Status);

            // Upgrade genuine report when Claude Haiku confirms StructuralFire despite Stage 1 NeedsReview
            var upgradeDual = new DualStageIncidentSceneAiStrategy(
                new StubRoboflowStrategy(new RoboflowAccidentDetectionResult(
                    RoboflowServerlessAccidentDetectionStrategy.DefaultModelId, "Non-Accident", 0.55, true, "Authorization: Bearer (header)", "{}")),
                new ClaudeHaikuIncidentVisionStrategy(new StubClaudeMessagesClient(
                    "claude-haiku-4-5-20251001",
                    """
                    {"isGenuineIncident":true,"detectedCategory":"StructuralFire","recommendedSeverity":"Critical","pointerIconType":"fire","situationDescription":"Active structural flames and dark smoke visible on screen capture.","visibleHazards":"Open flame, heavy smoke","uncertaintyNotes":"Single camera angle."}
                    """)));

            var upgradeService = new ReportService(
                new ReportRepository(db),
                new UserRepository(db),
                new AuditLogRepository(db),
                upgradeDual,
                new ClaudeIncidentAutoApprovalStrategy());

            var upgradeResult = await upgradeService.AutoApprovePendingReportWithAiAsync(pendingGenuine.Id, admin.Id);
            Assert.True(upgradeResult.AutoApproved);
            Assert.Equal(ReportStatus.Verified, upgradeResult.Status);
            Assert.Equal("AI_AUTO_APPROVED", upgradeResult.AiVerificationStatus);
            Assert.NotNull(upgradeResult.Report);
            Assert.True(upgradeResult.Report!.AiAutoApproved);
            Assert.Equal("StructuralFire", upgradeResult.Report.ClaudeIncidentCategory);

            // Refuse NonIncident pending report via controller endpoint too
            var refuseDual = new DualStageIncidentSceneAiStrategy(
                new StubRoboflowStrategy(new RoboflowAccidentDetectionResult(
                    RoboflowServerlessAccidentDetectionStrategy.DefaultModelId, "Non-Accident", 0.92, true, "Authorization: Bearer (header)", "{}")),
                new ClaudeHaikuIncidentVisionStrategy(new StubClaudeMessagesClient(
                    "claude-haiku-4-5-20251001",
                    """
                    {"isGenuineIncident":false,"detectedCategory":"NonIncident","recommendedSeverity":"Low","pointerIconType":"hazard","situationDescription":"Selfie portrait with no emergency.","visibleHazards":"none","uncertaintyNotes":"No incident visible."}
                    """)));

            var refuseService = new ReportService(
                new ReportRepository(db),
                new UserRepository(db),
                new AuditLogRepository(db),
                refuseDual,
                new ClaudeIncidentAutoApprovalStrategy());

            var controller = new ReportsController(refuseService, new DummyWebHostEnvironment(tempDir))
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext()
                }
            };
            controller.HttpContext.Items["UserRole"] = UserRole.LDRRMO_Admin;
            controller.HttpContext.Items["UserId"] = admin.Id;

            var actionResult = await controller.AiAutoApproveReportAsync(pendingFake.Id, CancellationToken.None);
            var okResult = Assert.IsType<OkObjectResult>(actionResult);
            var json = JsonSerializer.Serialize(okResult.Value);
            Assert.Contains("\"autoApproved\":false", json);
            Assert.Contains("AI_NON_INCIDENT_FLAGGED", json);

            var persistedFake = await db.Reports.FirstAsync(r => r.Id == pendingFake.Id);
            Assert.Equal(ReportStatus.Reported, persistedFake.Status);
            Assert.Null(persistedFake.VerifiedAt);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public async Task ReportService_FourArgConstructor_PreservesReportedStatusBackwardCompatibility()
    {
        using var db = CreateInMemoryDbContext();
        var reporter = await SeedUserAsync(db);

        var dualStrategy = new DualStageIncidentSceneAiStrategy(
            new StubRoboflowStrategy(new RoboflowAccidentDetectionResult(
                RoboflowServerlessAccidentDetectionStrategy.DefaultModelId, "Accident", 0.96, false, "Authorization: Bearer (header)", "{}")),
            new ClaudeHaikuIncidentVisionStrategy(new StubClaudeMessagesClient(
                "claude-haiku-4-5-20251001",
                """
                {"isGenuineIncident":true,"detectedCategory":"VehicularAccident","recommendedSeverity":"High","pointerIconType":"car-crash","situationDescription":"Clear highway collision.","visibleHazards":"Vehicle debris","uncertaintyNotes":"Single camera angle."}
                """)));

        // 4-arg constructor: incidentAutoApprovalStrategy == null -> must stay ReportStatus.Reported
        var legacyService = new ReportService(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            dualStrategy);

        string tempDir = Path.Combine(Path.GetTempPath(), "resq_legacy_4arg_" + Guid.NewGuid().ToString("N"));
        try
        {
            var created = await legacyService.CreateReportAsync(reporter.Id, BuildSampleReportRequest(), tempDir);
            Assert.Equal(ReportStatus.Reported, created.Status);
            Assert.Null(created.VerifiedAt);
            Assert.True(created.RequiresManualVerification);
            Assert.False(created.AiAutoApproved);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public async Task DualStageIncidentSceneAiStrategy_FallbackDetectsBurningVehicleFlameAndNightCrash_WithoutMisclassifyingAsNonIncident()
    {
        var emptyConfig = new ConfigurationBuilder().Build();
        var originalKey = Environment.GetEnvironmentVariable("ROBOFLOW_API_KEY");
        Environment.SetEnvironmentVariable("ROBOFLOW_API_KEY", null);
        try
        {
            var dualStrategy = new DualStageIncidentSceneAiStrategy(
                new RoboflowServerlessAccidentDetectionStrategy(configuration: emptyConfig),
                new ClaudeHaikuIncidentVisionStrategy(new OfflineClaudeMessagesClient(), emptyConfig),
                new ClaudeIncidentAutoApprovalStrategy());

            // Case 1: Real photo >= 512 bytes showing flame + dark smoke (e.g., burning vehicle with VehicularAccident hint)
            string burningCarPng = BuildTestPngDataUrl(64, 64, (x, y) =>
            {
                if (x >= 20 && x <= 44 && y >= 20 && y <= 44)
                {
                    return (245, 115, 20);
                }
                if (x >= 16 && x <= 48 && y < 20)
                {
                    return (38, 40, 42);
                }
                byte v = (byte)(95 + ((x * 7 + y * 13) % 55));
                return (v, (byte)(v + 15), v);
            });

            var burningAnalysis = await dualStrategy.AnalyzeAsync(new AnalyzeIncidentImageRequest(
                ImageDataUrl: burningCarPng,
                TitleHint: null,
                NoteHint: null,
                CategoryHint: "VehicularAccident"));

            Assert.True(burningAnalysis.IsGenuineIncident);
            Assert.Equal("StructuralFire", burningAnalysis.DetectedCategory);
            Assert.Equal("Critical", burningAnalysis.RecommendedSeverity);
            Assert.Equal("fire", burningAnalysis.PointerIconType);
            Assert.Equal("FIRE (BFP)", burningAnalysis.RecommendedAgencyUnit);
            Assert.False(burningAnalysis.AutoApproveEligible);
            Assert.Equal("PENDING_MANUAL_REVIEW", burningAnalysis.AiVerificationStatus);

            // Case 2: Open Live Camera (zero hints) capture of night emergency crash with blue/bright strobes
            string nightCrashPng = BuildTestPngDataUrl(64, 64, (x, y) =>
            {
                if ((x >= 8 && x <= 18 && y >= 10 && y <= 18) || (x >= 46 && x <= 56 && y >= 10 && y <= 18))
                {
                    return (40, 110, 240);
                }
                if (x >= 26 && x <= 38 && y >= 24 && y <= 34)
                {
                    return (242, 246, 255);
                }
                byte dark = (byte)(16 + ((x * 11 + y * 5) % 24));
                return (dark, (byte)(dark + 2), (byte)(dark + 8));
            });

            var nightAnalysis = await dualStrategy.AnalyzeAsync(new AnalyzeIncidentImageRequest(
                ImageDataUrl: nightCrashPng,
                TitleHint: null,
                NoteHint: null,
                CategoryHint: null));

            Assert.True(nightAnalysis.IsGenuineIncident);
            Assert.Equal("VehicularAccident", nightAnalysis.DetectedCategory);
            Assert.Equal("Critical", nightAnalysis.RecommendedSeverity);
            Assert.Equal("car-crash", nightAnalysis.PointerIconType);
            Assert.False(nightAnalysis.AutoApproveEligible);
            Assert.Equal("PENDING_MANUAL_REVIEW", nightAnalysis.AiVerificationStatus);
        }
        finally
        {
            Environment.SetEnvironmentVariable("ROBOFLOW_API_KEY", originalKey);
        }
    }

    [Fact]
    public async Task RoboflowServerlessAccidentDetectionStrategy_UsesStrictBearerHeaderOnly_AndFallsBackWithoutQueryKeyOn401()
    {
        int callCount = 0;
        var handler = new InlineHttpMessageHandler(req =>
        {
            callCount++;
            Assert.Equal("https://serverless.roboflow.com/accident-and-non-accident-label-image-dataset/14", req.RequestUri?.ToString());
            Assert.DoesNotContain("api_key=", req.RequestUri?.Query ?? string.Empty, StringComparison.OrdinalIgnoreCase);
            Assert.Equal("Bearer", req.Headers.Authorization?.Scheme);
            Assert.Equal("rf_retry_key_01", req.Headers.Authorization?.Parameter);
            return new HttpResponseMessage(HttpStatusCode.Unauthorized)
            {
                Content = new StringContent("{\"error\":\"Unauthorized header-only\"}")
            };
        });

        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Roboflow:ApiKey"] = "rf_retry_key_01"
            })
            .Build();

        var strategy = new RoboflowServerlessAccidentDetectionStrategy(new HttpClient(handler), config);
        var result = await strategy.DetectAccidentAsync(new RoboflowAccidentDetectionInput(TinyPngDataUrl));

        Assert.Equal(1, callCount);
        Assert.Equal("LOCAL_FALLBACK_PROVIDER_UNAVAILABLE", result.AuthTransport);
        Assert.Equal("Non-Accident", result.Prediction);
        Assert.True(result.NeedsReview);
    }

    [Fact]
    public void MapCategoryToPointerIcon_And_ResolveAccuratePointerIcon_PairRoadRageAndKeywordsAccurately()
    {
        Assert.Equal("fire", ClaudeHaikuIncidentVisionStrategy.MapCategoryToPointerIcon("Structural Fire"));
        Assert.Equal("medical", ClaudeHaikuIncidentVisionStrategy.MapCategoryToPointerIcon("Medical Emergency"));
        Assert.Equal("crime", ClaudeHaikuIncidentVisionStrategy.MapCategoryToPointerIcon("Crime or Security"));
        Assert.Equal("crime", ClaudeHaikuIncidentVisionStrategy.MapCategoryToPointerIcon("Road Rage"));
        Assert.Equal("car-crash", ClaudeHaikuIncidentVisionStrategy.MapCategoryToPointerIcon("NonIncident"));

        Assert.Equal("crime", ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
            "VehicularAccident",
            "Road Rage",
            "Two drivers engaged in violent altercation at crossing",
            null));

        Assert.Equal("crime", ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
            "VehicularAccident",
            "Road Rage",
            "Red brake lights visible at sunset",
            "fire"));

        Assert.Equal("crime", ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
            "StructuralFire",
            "Road Rage",
            "Weapon threat near checkpoint",
            "fire"));

        Assert.Equal("crime", ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
            "VehicularAccident",
            "Gunfire and carnap report",
            "Suspect spotted with firearm",
            "fire"));

        Assert.Equal("medical", ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
            "VehicularAccident",
            "Heart attack inside parked car",
            "Patient unconscious, ambulance needed",
            "car-crash"));

        Assert.Equal("fire", ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
            "VehicularAccident",
            "Arson blaze",
            "Building burning with heavy smoke",
            "car-crash"));

        Assert.Equal("fire", ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
            "StructuralFire",
            "Roadway Collision",
            "Vehicle crash captured on live incident camera",
            "fire"));
    }

    [Fact]
    public async Task DualStageIncidentSceneAiStrategy_FallbackDoesNotOverrideRoadRageWithFlameSignature()
    {
        var emptyConfig = new ConfigurationBuilder().Build();
        var originalKey = Environment.GetEnvironmentVariable("ROBOFLOW_API_KEY");
        Environment.SetEnvironmentVariable("ROBOFLOW_API_KEY", null);
        try
        {
            var dualStrategy = new DualStageIncidentSceneAiStrategy(
                new RoboflowServerlessAccidentDetectionStrategy(configuration: emptyConfig),
                new ClaudeHaikuIncidentVisionStrategy(new OfflineClaudeMessagesClient(), emptyConfig),
                new ClaudeIncidentAutoApprovalStrategy());

            // Red/orange pixels simulating brake lights / sunset with dark asphalt
            string brakeLightsPng = BuildTestPngDataUrl(64, 64, (x, y) =>
            {
                if (x >= 20 && x <= 44 && y >= 20 && y <= 44)
                {
                    return (245, 115, 20);
                }
                if (x >= 16 && x <= 48 && y < 20)
                {
                    return (38, 40, 42);
                }
                byte v = (byte)(95 + ((x * 7 + y * 13) % 55));
                return (v, (byte)(v + 15), v);
            });

            var roadRageAnalysis = await dualStrategy.AnalyzeAsync(new AnalyzeIncidentImageRequest(
                ImageDataUrl: brakeLightsPng,
                TitleHint: "Road Rage",
                NoteHint: "Altercation and confrontation between drivers with threat",
                CategoryHint: "VehicularAccident"));

            Assert.True(roadRageAnalysis.IsGenuineIncident);
            Assert.Equal("CrimeOrSecurity", roadRageAnalysis.DetectedCategory);
            Assert.Equal("crime", roadRageAnalysis.PointerIconType);
        }
        finally
        {
            Environment.SetEnvironmentVariable("ROBOFLOW_API_KEY", originalKey);
        }
    }

    [Fact]
    public async Task ReportService_CreateReportAsync_And_MapToResponse_PairRoadRageWithCrimeWithoutImageOrOffline()
    {
        using var db = CreateInMemoryDbContext();
        var reporter = await SeedUserAsync(db, UserRole.Civilian, "roadrage.civ@resqtrack.gov.ph");
        var emptyConfig = new ConfigurationBuilder().Build();
        var originalKey = Environment.GetEnvironmentVariable("ROBOFLOW_API_KEY");
        Environment.SetEnvironmentVariable("ROBOFLOW_API_KEY", null);

        var offlineDual = new DualStageIncidentSceneAiStrategy(
            new StubRoboflowStrategy(new RoboflowAccidentDetectionResult(
                RoboflowServerlessAccidentDetectionStrategy.DefaultModelId, "Needs-Manual-Review", 0.40, true, "LOCAL_FALLBACK_NO_API_KEY", "{}")),
            new ClaudeHaikuIncidentVisionStrategy(new OfflineClaudeMessagesClient(), emptyConfig));

        var service = new ReportService(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            offlineDual);

        string tempDir = Path.Combine(Path.GetTempPath(), "resq_roadrage_" + Guid.NewGuid().ToString("N"));
        try
        {
            // 1. Without image (image absent) and generic VehicularAccident category
            var noImageCreated = await service.CreateReportAsync(
                reporter.Id,
                new CreateReportRequest(
                    Title: "Road Rage",
                    Note: "Altercation and weapon threat at intersection",
                    Category: IncidentCategory.VehicularAccident,
                    Severity: IncidentSeverity.High,
                    Latitude: 8.5147,
                    Longitude: 123.2842,
                    GpsAccuracyMeters: 5.0,
                    IsHardwareGeolocated: true,
                    IsBlurry: false,
                    RequiresManualVerification: true,
                    LocationLabel: "Katipunan Crossing",
                    ImageDataUrl: null),
                tempDir);

            Assert.Equal("crime", noImageCreated.PointerIconType);

            // 2. Offline with red/orange brake-light image
            string brakeLightsPng = BuildTestPngDataUrl(64, 64, (x, y) =>
            {
                if (x >= 20 && x <= 44 && y >= 20 && y <= 44) return (245, 115, 20);
                if (x >= 16 && x <= 48 && y < 20) return (38, 40, 42);
                byte v = (byte)(95 + ((x * 7 + y * 13) % 55));
                return (v, (byte)(v + 15), v);
            });

            var offlineImageCreated = await service.CreateReportAsync(
                reporter.Id,
                new CreateReportRequest(
                    Title: "Road Rage Incident",
                    Note: "Confrontation near traffic checkpoint",
                    Category: IncidentCategory.VehicularAccident,
                    Severity: IncidentSeverity.High,
                    Latitude: 8.5147,
                    Longitude: 123.2842,
                    GpsAccuracyMeters: 5.0,
                    IsHardwareGeolocated: true,
                    IsBlurry: false,
                    RequiresManualVerification: true,
                    LocationLabel: "Katipunan Highway",
                    ImageDataUrl: brakeLightsPng),
                tempDir);

            Assert.Equal("crime", offlineImageCreated.PointerIconType);
            Assert.Equal("CrimeOrSecurity", offlineImageCreated.ClaudeIncidentCategory);

            // 3. MapToResponse self-heals a stale persisted PointerIconType="fire" on a Road Rage record
            var staleReport = await db.Reports.FirstAsync(r => r.Id == noImageCreated.Id);
            staleReport.PointerIconType = "fire";
            staleReport.ClaudeIncidentCategory = "StructuralFire";
            await db.SaveChangesAsync();

            var allReports = await service.GetAllReportsAsync();
            var reloaded = Assert.Single(allReports, r => r.Id == noImageCreated.Id);
            Assert.Equal("crime", reloaded.PointerIconType);
        }
        finally
        {
            Environment.SetEnvironmentVariable("ROBOFLOW_API_KEY", originalKey);
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public async Task ReportsController_AiAutoApproveReportAsync_Returns403ForResponderAndCivilian_AndAllowsAdmin()
    {
        using var db = CreateInMemoryDbContext();
        var reporter = await SeedUserAsync(db, UserRole.Civilian, "civ.aiapprove@resqtrack.gov.ph");
        var responder = await SeedUserAsync(db, UserRole.Responder, "resp.aiapprove@resqtrack.gov.ph");
        var admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, "admin.aiapprove@resqtrack.gov.ph");
        string tempDir = Path.Combine(Path.GetTempPath(), "resq_ai_rbac_" + Guid.NewGuid().ToString("N"));

        try
        {
            var initialService = new ReportService(new ReportRepository(db), new UserRepository(db), new AuditLogRepository(db));
            var pending = await initialService.CreateReportAsync(reporter.Id, BuildSampleReportRequest(), tempDir);

            var genuineDual = new DualStageIncidentSceneAiStrategy(
                new StubRoboflowStrategy(new RoboflowAccidentDetectionResult(
                    RoboflowServerlessAccidentDetectionStrategy.DefaultModelId, "Accident", 0.95, false, "Authorization: Bearer (header)", "{}")),
                new ClaudeHaikuIncidentVisionStrategy(new StubClaudeMessagesClient(
                    "claude-haiku-4-5-20251001",
                    """
                    {"isGenuineIncident":true,"detectedCategory":"VehicularAccident","recommendedSeverity":"High","pointerIconType":"car-crash","situationDescription":"Collision confirmed.","visibleHazards":"Debris","uncertaintyNotes":"None."}
                    """)));

            var reportService = new ReportService(
                new ReportRepository(db),
                new UserRepository(db),
                new AuditLogRepository(db),
                genuineDual,
                new ClaudeIncidentAutoApprovalStrategy());

            var controller = new ReportsController(reportService, new DummyWebHostEnvironment(tempDir))
            {
                ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
            };

            controller.HttpContext.Items["UserRole"] = UserRole.Responder;
            controller.HttpContext.Items["UserId"] = responder.Id;
            var responderResult = await controller.AiAutoApproveReportAsync(pending.Id, CancellationToken.None);
            var responderForbidden = Assert.IsType<ObjectResult>(responderResult);
            Assert.Equal(StatusCodes.Status403Forbidden, responderForbidden.StatusCode);

            controller.HttpContext.Items["UserRole"] = UserRole.Civilian;
            controller.HttpContext.Items["UserId"] = reporter.Id;
            var civilianResult = await controller.AiAutoApproveReportAsync(pending.Id, CancellationToken.None);
            var civilianForbidden = Assert.IsType<ObjectResult>(civilianResult);
            Assert.Equal(StatusCodes.Status403Forbidden, civilianForbidden.StatusCode);

            controller.HttpContext.Items["UserRole"] = UserRole.LDRRMO_Admin;
            controller.HttpContext.Items["UserId"] = admin.Id;
            var adminResult = await controller.AiAutoApproveReportAsync(pending.Id, CancellationToken.None);
            Assert.IsType<OkObjectResult>(adminResult);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    private static string BuildTestPngDataUrl(int width, int height, Func<int, int, (byte R, byte G, byte B)> pixelFn)
    {
        byte[] rawRows = new byte[height * (1 + width * 3)];
        for (int y = 0; y < height; y++)
        {
            int rowStart = y * (1 + width * 3);
            rawRows[rowStart] = 0;
            for (int x = 0; x < width; x++)
            {
                var (r, g, b) = pixelFn(x, y);
                int idx = rowStart + 1 + x * 3;
                rawRows[idx] = r;
                rawRows[idx + 1] = g;
                rawRows[idx + 2] = b;
            }
        }

        byte[] idatPayload;
        using (var compressed = new MemoryStream())
        {
            using (var zlib = new ZLibStream(compressed, CompressionLevel.Optimal, leaveOpen: true))
            {
                zlib.Write(rawRows, 0, rawRows.Length);
            }
            idatPayload = compressed.ToArray();
        }

        using var png = new MemoryStream();
        png.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        WritePngChunk(png, "IHDR", [
            (byte)(width >> 24), (byte)(width >> 16), (byte)(width >> 8), (byte)width,
            (byte)(height >> 24), (byte)(height >> 16), (byte)(height >> 8), (byte)height,
            8, 2, 0, 0, 0
        ]);
        WritePngChunk(png, "IDAT", idatPayload);
        WritePngChunk(png, "IEND", []);
        return "data:image/png;base64," + Convert.ToBase64String(png.ToArray());
    }

    private static void WritePngChunk(Stream dest, string type, byte[] data)
    {
        byte[] lenBytes = [(byte)(data.Length >> 24), (byte)(data.Length >> 16), (byte)(data.Length >> 8), (byte)data.Length];
        byte[] typeBytes = System.Text.Encoding.ASCII.GetBytes(type);
        dest.Write(lenBytes);
        dest.Write(typeBytes);
        dest.Write(data);
        uint crc = ComputeCrc32(typeBytes, data);
        dest.Write([(byte)(crc >> 24), (byte)(crc >> 16), (byte)(crc >> 8), (byte)crc]);
    }

    private static uint ComputeCrc32(byte[] typeBytes, byte[] data)
    {
        uint crc = 0xFFFFFFFFu;
        foreach (byte b in typeBytes.Concat(data))
        {
            crc ^= b;
            for (int k = 0; k < 8; k++)
            {
                crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
            }
        }
        return ~crc;
    }

    private sealed class InlineHttpMessageHandler(Func<HttpRequestMessage, HttpResponseMessage> responder) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(responder(request));
    }

    private sealed class StubRoboflowStrategy(RoboflowAccidentDetectionResult fixedResult) : IRoboflowAccidentDetectionStrategy
    {
        public Task<RoboflowAccidentDetectionResult> DetectAccidentAsync(
            RoboflowAccidentDetectionInput input,
            CancellationToken ct = default) =>
            Task.FromResult(fixedResult);
    }

    private sealed class StubClaudeMessagesClient(string modelUsed, string rawResponseJson) : IClaudeMessagesClient
    {
        public bool IsConfigured => true;
        public string PrimaryModel => modelUsed;
        public string FallbackModel => modelUsed;
        public string? LastSerializedPayload { get; private set; }

        public Task<ClaudeMessageAttemptResult> SendMessagesAsync(
            IReadOnlyDictionary<string, object> payloadWithoutModel,
            CancellationToken ct = default,
            string? modelOverride = null)
        {
            LastSerializedPayload = JsonSerializer.Serialize(payloadWithoutModel);
            return Task.FromResult(new ClaudeMessageAttemptResult(
                Success: true,
                RawText: rawResponseJson,
                ModelUsed: modelUsed,
                ErrorCode: null,
                ErrorMessage: null,
                HttpStatusCode: 200,
                UsedFallbackModel: false));
        }
    }

    private sealed class OfflineClaudeMessagesClient : IClaudeMessagesClient
    {
        public bool IsConfigured => false;
        public string PrimaryModel => "claude-haiku-4-5-20251001";
        public string FallbackModel => "claude-haiku-4-5-20251001";

        public Task<ClaudeMessageAttemptResult> SendMessagesAsync(
            IReadOnlyDictionary<string, object> payloadWithoutModel,
            CancellationToken ct = default,
            string? modelOverride = null) =>
            Task.FromResult(new ClaudeMessageAttemptResult(
                Success: false,
                RawText: null,
                ModelUsed: PrimaryModel,
                ErrorCode: "PROVIDER_UNAVAILABLE",
                ErrorMessage: "Not configured",
                HttpStatusCode: 0,
                UsedFallbackModel: false));
    }

    private sealed class DummyWebHostEnvironment(string contentRootPath) : IWebHostEnvironment
    {
        public string ApplicationName { get; set; } = "Backend.Tests";
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string WebRootPath { get; set; } = contentRootPath;
        public string EnvironmentName { get; set; } = "Testing";
        public string ContentRootPath { get; set; } = contentRootPath;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}
