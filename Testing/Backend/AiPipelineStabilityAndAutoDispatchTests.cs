// [Layer: Testing/Backend]
// Responsibility: TDD verification suite proving Wave 2 AI pipeline stability, field aliasing, caching, fail-closed auto-approval, and auto-dispatch fixes end-to-end.
// Invariant: C# .NET 10, xUnit 2.9.3, universal lambda expressions (=>), zero hardcoded real API keys, zero emojis.

using System.Net;
using System.Reflection;
using System.Text;
using System.Text.Json;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.IncidentVision;
using Backend.Features.Services.Interfaces;
using Backend.Features.Services.Verification;
using Backend.Features.Services.Vision;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using ResQTrack.Backend.Features.Services.Standby;

namespace Backend.Tests;

public class AiPipelineStabilityAndAutoDispatchTests
{
    private const string TinyPngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

    private const string TinyPngDataUrl =
        "data:image/png;base64," + TinyPngBase64;

    private static byte[] CreateDistinctImageBytes(string marker) =>
        [.. Convert.FromBase64String(TinyPngBase64), .. Encoding.UTF8.GetBytes(marker)];

    private static string CreateDistinctPngDataUrl(string marker) =>
        "data:image/png;base64," + Convert.ToBase64String(CreateDistinctImageBytes(marker));

    private static AppDbContext CreateInMemoryDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"ResQTrack_Wave3_Stability_{Guid.NewGuid():N}")
            .Options);

    private static IConfiguration BuildClaudeOnlyConfig() =>
        new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Claude:ApiKey"] = "sk-ant-test-placeholder",
                ["Claude:Model"] = "claude-sonnet-4-6",
                ["Claude:FallbackModel"] = "claude-sonnet-5-5",
                ["Claude:StandbyAutoDispatchRespondersEnabled"] = "true"
            })
            .Build();

    private static async Task<User> SeedUserAsync(
        AppDbContext db,
        UserRole role,
        ResponderUnitType unit,
        AccountStatus status,
        string fullName,
        string email,
        string? govIdType = null,
        string? frontDataUrl = null,
        string? backDataUrl = null)
    {
        var (hash, salt) = ScryptPasswordHelper.HashPassword("StrongPass123!@#");
        var user = new User
        {
            Email = email,
            FullName = fullName,
            DisplayName = fullName,
            FirstName = fullName.Split(' ').FirstOrDefault() ?? fullName,
            Surname = fullName.Split(' ').LastOrDefault() ?? "User",
            Role = role,
            Unit = unit,
            Status = status,
            RankOrTitle = role == UserRole.LDRRMO_Admin ? "Command Officer" : "Resident",
            EmployeeOrResidentId = $"ID-{Guid.NewGuid().ToString("N")[..6].ToUpperInvariant()}",
            GovernmentIdType = govIdType,
            ValidIdType = govIdType,
            IdCapturePath = frontDataUrl,
            IdBackCapturePath = backDataUrl,
            PasswordHash = hash,
            PasswordSalt = salt
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static async Task<Report> SeedReportAsync(
        AppDbContext db,
        Guid reporterId,
        ReportStatus status = ReportStatus.Reported,
        IncidentCategory category = IncidentCategory.VehicularAccident,
        IncidentSeverity severity = IncidentSeverity.High,
        string? recommendedAgency = "RHU")
    {
        var report = new Report
        {
            ReferenceCode = $"RQ-{Guid.NewGuid().ToString("N")[..6].ToUpperInvariant()}",
            ReporterId = reporterId,
            ReporterName = "Civilian Reporter",
            ReporterRole = UserRole.Civilian,
            Title = "Highway Collision",
            Note = "Two vehicles collided along National Highway.",
            Category = category,
            Severity = severity,
            Status = status,
            Latitude = 8.5142,
            Longitude = 123.2862,
            LocationLabel = "Katipunan National Highway",
            CreatedAt = DateTime.UtcNow,
            RequiresManualVerification = status == ReportStatus.Reported,
            RecommendedAgencyUnit = recommendedAgency
        };
        db.Reports.Add(report);
        await db.SaveChangesAsync();
        return report;
    }

    private static async Task<DutyUnit> SeedDutyUnitAsync(
        AppDbContext db,
        string unitCode,
        ResponderUnitType agency,
        DutyStatus status,
        double lat = 8.5142,
        double lng = 123.2862)
    {
        var unit = new DutyUnit
        {
            UnitCode = unitCode,
            UnitName = $"{unitCode} Tactical Unit",
            Agency = agency,
            CommanderName = "Duty Commander",
            Status = status,
            BaseLatitude = lat,
            BaseLongitude = lng,
            ActivePersonnelCount = 5
        };
        db.DutyUnits.Add(unit);
        await db.SaveChangesAsync();
        return unit;
    }

    // 1. SharedGovIdForensicsEvaluator

    [Fact]
    public async Task SharedGovIdForensicsEvaluator_Http200GenuinePhlpostWithUnknownFrontSlotAndAliases_SucceedsAndExtractsPrnAndValidUntil()
    {
        string innerForensicJson = """
            {
              "isGenuineId": true,
              "authenticityVerdict": "GENUINE_PHYSICAL_ID",
              "authenticityReason": "Physical PHLPost Postal Identity Card with visible security ink and barcode.",
              "frontSlotDetectedSide": "UNKNOWN",
              "backSlotDetectedSide": "BACK",
              "detectedIdType": "phlpost_id",
              "detectedIdLabel": "Philippine Postal ID",
              "matchesSelectedIdType": false,
              "areSidesIdentical": false,
              "confidence": 0.94,
              "fields": {
                "FirstName": "JUAN",
                "Surname": "DELA CRUZ",
                "PRN": "PRN-8812",
                "ValidUntil": "2029-08-07"
              }
            }
            """;

        string anthropicEnvelope = JsonSerializer.Serialize(new
        {
            id = "msg_test_phlpost_01",
            type = "message",
            role = "assistant",
            content = new[]
            {
                new { type = "text", text = innerForensicJson }
            }
        });

        var handler = new RecordingHttpHandler(_ =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(anthropicEnvelope, Encoding.UTF8, "application/json")
            }));

        IConfiguration config = BuildClaudeOnlyConfig();
        var claudeClient = new ClaudeMessagesClient(
            new HttpClient(handler),
            config,
            NullLogger<ClaudeMessagesClient>.Instance);

        var evaluator = new SharedGovIdForensicsEvaluator(
            config,
            claudeClient,
            NullLogger<SharedGovIdForensicsEvaluator>.Instance,
            new StubRoboflowWorkflowStrategy());

        GovIdForensicsResult result = await evaluator.EvaluateAsync(new GovIdAuthenticityInput(
            FrontBytes: CreateDistinctImageBytes("postal-front-01"),
            FrontMimeType: "image/png",
            BackBytes: CreateDistinctImageBytes("postal-back-01"),
            BackMimeType: "image/png",
            SelectedIdType: "postal",
            RequireDualSideVerification: true));

        Assert.Single(handler.Requests);
        Assert.True(result.Success);
        Assert.True(result.IsGenuineId);
        Assert.True(result.MatchesSelectedIdType);
        Assert.Null(result.ErrorCode);
        Assert.NotNull(result.Fields);
        Assert.Equal("PRN-8812", result.Fields!.IdNumber);
        Assert.Equal("2029-08-07", result.Fields.ExpirationDate);
        Assert.True(result.Fields.ExtractedFields.ContainsKey("IdNumber"));
        Assert.Equal("PRN-8812", result.Fields.ExtractedFields["IdNumber"].Value);
        Assert.True(result.Fields.ExtractedFields.ContainsKey("ExpirationDate"));
        Assert.Equal("2029-08-07", result.Fields.ExtractedFields["ExpirationDate"].Value);
    }

    // 2. RoboflowServerlessWorkflowStrategy.ParsePredictionsFromJson

    [Fact]
    public void RoboflowParsePredictionsFromJson_PhilippineIdDetection_PreservesPhilsysAndPassportEvenWithDefaultClasses()
    {
        string rawJson = """
            {
              "outputs": [
                {
                  "predictions": {
                    "image": { "width": 1024, "height": 640 },
                    "predictions": [
                      { "x": 512, "y": 320, "width": 840, "height": 520, "class": "philsys", "confidence": 0.93 },
                      { "x": 490, "y": 310, "width": 780, "height": 500, "class": "passport", "confidence": 0.88 }
                    ]
                  }
                }
              ]
            }
            """;

        List<RoboflowBoundingBox> predictions = RoboflowServerlessWorkflowStrategy.ParsePredictionsFromJson(
            rawJson,
            allowedClassesCsv: RoboflowPretrainedDatasets.DefaultPhilippineIdClasses,
            taskType: "PHILIPPINE_ID_DETECTION");

        Assert.Equal(2, predictions.Count);
        Assert.Contains(predictions, p => string.Equals(p.ClassName, "philsys", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(predictions, p => string.Equals(p.ClassName, "passport", StringComparison.OrdinalIgnoreCase));
    }

    // 3. IdentityAiService.ExtractIdOcrAsync

    [Fact]
    public async Task IdentityAiService_ExtractIdOcrAsync_WhenIssueIdTokenThrows_PreservesExtractedFieldsWithNullTokenAndWarning()
    {
        var claudeStub = new StubClaudeClient(_ =>
            new ClaudeMessageAttemptResult(
                Success: true,
                RawText: """
                    {
                      "isGenuineId": true,
                      "authenticityVerdict": "GENUINE_PHYSICAL_ID",
                      "frontSlotDetectedSide": "FRONT",
                      "backSlotDetectedSide": "BACK",
                      "detectedIdType": "drivers",
                      "matchesSelectedIdType": true,
                      "confidence": 0.96,
                      "fields": {
                        "FirstName": "MARIA",
                        "Surname": "SANTOS",
                        "LicenseNumber": "J01-22-004512"
                      }
                    }
                    """,
                ModelUsed: "claude-sonnet-4-6",
                ErrorCode: null,
                ErrorMessage: null,
                HttpStatusCode: 200,
                UsedFallbackModel: false));

        IConfiguration config = BuildClaudeOnlyConfig();
        var evaluator = new SharedGovIdForensicsEvaluator(
            config,
            claudeStub,
            NullLogger<SharedGovIdForensicsEvaluator>.Instance,
            new StubRoboflowWorkflowStrategy());

        var service = new IdentityAiService(
            new DummyHttpClientFactory(),
            config,
            NullLogger<IdentityAiService>.Instance,
            claudeMessagesClient: claudeStub,
            tokenCacheStrategy: new ThrowingIdTokenCacheStrategy(),
            authenticityEvaluator: evaluator,
            roboflowWorkflowStrategy: new StubRoboflowWorkflowStrategy());

        AiOcrResponseDto response = await service.ExtractIdOcrAsync(
            frontBytes: CreateDistinctImageBytes("dl-front-03"),
            frontMime: "image/png",
            backBytes: CreateDistinctImageBytes("dl-back-03"),
            backMime: "image/png",
            idType: "drivers");

        Assert.True(response.Success);
        Assert.Null(response.ErrorCode);
        Assert.NotEqual("PROVIDER_UNAVAILABLE", response.AuthenticityVerdict);
        Assert.Null(response.IdVerificationToken);
        Assert.NotEmpty(response.Warnings);
        Assert.NotEmpty(response.ExtractedFields);
        Assert.Equal("MARIA", response.FirstName);
        Assert.Equal("SANTOS", response.Surname);
        Assert.Equal("J01-22-004512", response.LicenseNumber);
    }

    // 4. ClaudeIncidentAutoApprovalStrategy.Evaluate

    [Fact]
    public void ClaudeIncidentAutoApprovalStrategy_Evaluate_ApprovesOnlineClaudeEvenWhenRoboflowOfflineAndBenignUncertaintyPresent()
    {
        var strategy = new ClaudeIncidentAutoApprovalStrategy();

        IncidentAutoApprovalDecision decision = strategy.Evaluate(new IncidentAutoApprovalContext(
            HasImage: true,
            IsBlurry: false,
            IsGenuineIncident: true,
            DetectedCategory: "VehicularAccident",
            RoboflowAuthTransport: "LOCAL_FALLBACK_NO_API_KEY",
            RoboflowPrediction: "VehicularAccident",
            RoboflowConfidence: 0.55,
            RoboflowNeedsReview: true,
            ClaudeRanOnline: true,
            ClaudeModelUsed: "claude-haiku-4-5-20251001",
            ClaudeSituationSummary: "Two-vehicle roadway collision visible.",
            ClaudeUncertaintyNotes: "Cannot confirm number of injured occupants; unable to verify rear plate."));

        Assert.True(decision.AutoApproved);
        Assert.Equal(ClaudeIncidentAutoApprovalStrategy.StatusAutoApproved, decision.AiVerificationStatus);
    }

    [Theory]
    [InlineData("Image is too blurry to confirm any emergency.")]
    [InlineData("Detected synthetic sensor artifact in frame.")]
    public void ClaudeIncidentAutoApprovalStrategy_Evaluate_StillBlocksSevereUncertaintyMarkers(string severeUncertainty)
    {
        var strategy = new ClaudeIncidentAutoApprovalStrategy();

        IncidentAutoApprovalDecision decision = strategy.Evaluate(new IncidentAutoApprovalContext(
            HasImage: true,
            IsBlurry: false,
            IsGenuineIncident: true,
            DetectedCategory: "VehicularAccident",
            RoboflowAuthTransport: "LOCAL_FALLBACK_NO_API_KEY",
            RoboflowPrediction: "VehicularAccident",
            RoboflowConfidence: 0.55,
            RoboflowNeedsReview: true,
            ClaudeRanOnline: true,
            ClaudeModelUsed: "claude-haiku-4-5-20251001",
            ClaudeSituationSummary: "Possible roadway collision visible.",
            ClaudeUncertaintyNotes: severeUncertainty));

        Assert.False(decision.AutoApproved);
        Assert.Equal(ClaudeIncidentAutoApprovalStrategy.StatusPendingManualReview, decision.AiVerificationStatus);
    }

    // 5. DualStageIncidentSceneAiStrategy

    [Fact]
    public async Task DualStageIncidentSceneAiStrategy_AnalyzeAsync_CachesByImageAndCategoryHint_CallingClaudeOnlyOnce()
    {
        var claudeStub = new StubClaudeClient(_ =>
            new ClaudeMessageAttemptResult(
                Success: true,
                RawText: """
                    {
                      "isGenuineIncident": true,
                      "detectedCategory": "VehicularAccident",
                      "recommendedSeverity": "High",
                      "pointerIconType": "car-crash",
                      "situationDescription": "Two-vehicle roadway collision blocking one lane.",
                      "visibleHazards": "Debris and fuel leak on asphalt.",
                      "uncertaintyNotes": "Cannot confirm occupant count.",
                      "recommendedAgencyUnit": "RHU / PNP"
                    }
                    """,
                ModelUsed: "claude-haiku-4-5-20251001",
                ErrorCode: null,
                ErrorMessage: null,
                HttpStatusCode: 200,
                UsedFallbackModel: false));

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var dualStrategy = new DualStageIncidentSceneAiStrategy(
            new StubAccidentDetectionStrategy(),
            new ClaudeHaikuIncidentVisionStrategy(claudeStub, BuildClaudeOnlyConfig()),
            new ClaudeIncidentAutoApprovalStrategy(),
            memoryCache);

        string imageDataUrl = CreateDistinctPngDataUrl("incident-cache-01");

        IncidentImageAiAnalysisResponseDto first = await dualStrategy.AnalyzeAsync(
            new AnalyzeIncidentImageRequest(
                ImageDataUrl: imageDataUrl,
                TitleHint: null,
                NoteHint: null,
                CategoryHint: "VehicularAccident"));

        IncidentImageAiAnalysisResponseDto second = await dualStrategy.AnalyzeAsync(
            new AnalyzeIncidentImageRequest(
                ImageDataUrl: imageDataUrl,
                TitleHint: "Road Crash",
                NoteHint: "Different title hint on second call",
                CategoryHint: "VehicularAccident"));

        Assert.Equal(1, claudeStub.CallCount);
        Assert.True(first.IsGenuineIncident);
        Assert.True(first.AutoApproveEligible);
        Assert.Equal(first.SituationDescription, second.SituationDescription);
        Assert.Equal(first.AiVerificationStatus, second.AiVerificationStatus);
    }

    // 6. ClaudeAutoDispatchResponderStrategy

    [Fact]
    public async Task ClaudeAutoDispatchResponderStrategy_WhenOnlyOffDutyUnitsExist_ReturnsEmptyCandidatesAndNeverDispatches()
    {
        using var db = CreateInMemoryDbContext();
        User reporter = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, AccountStatus.Verified, "Civ Test", "civ_offduty@resqtrack.gov.ph");
        Report report = await SeedReportAsync(db, reporter.Id, status: ReportStatus.Reported, recommendedAgency: "RHU");
        await SeedDutyUnitAsync(db, "RHU-OFF-01", ResponderUnitType.RHU, DutyStatus.OffDuty);
        await SeedDutyUnitAsync(db, "PNP-OFF-01", ResponderUnitType.PNP, DutyStatus.OffDuty);

        var strategy = new ClaudeAutoDispatchResponderStrategy(db);

        StandbyAutoDispatchResult result = await strategy.SelectAndDispatchOptimalUnitAsync(
            new StandbyAutoDispatchRequest(
                IncidentId: 101,
                IncidentLat: report.Latitude,
                IncidentLng: report.Longitude,
                IncidentType: report.Category.ToString(),
                Severity: report.Severity.ToString(),
                RequiredAgencyType: "RHU",
                ApplyDispatch: true,
                TargetReportId: report.Id));

        Report persistedReport = await db.Reports.FirstAsync(r => r.Id == report.Id);
        List<DutyUnit> persistedUnits = await db.DutyUnits.ToListAsync();

        Assert.False(result.Success);
        Assert.Null(result.SelectedUnit);
        Assert.Empty(result.RankedCandidates);
        Assert.Null(persistedReport.AllocatedUnitId);
        Assert.Null(persistedReport.AllocatedUnitCode);
        Assert.Equal(ReportStatus.Reported, persistedReport.Status);
        Assert.All(persistedUnits, u => Assert.Equal(DutyStatus.OffDuty, u.Status));
        Assert.DoesNotContain(db.AuditLogs, a => a.Action == "UNIT_ALLOCATED_AUTO_DISPATCH");
    }

    [Fact]
    public async Task ClaudeAutoDispatchResponderStrategy_WhenOnDutyUnitExistsAndApplyDispatchTrue_AllocatesUnitAndWritesAuditLog()
    {
        using var db = CreateInMemoryDbContext();
        User reporter = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, AccountStatus.Verified, "Civ OnDuty", "civ_onduty@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, AccountStatus.Verified, "Admin OnDuty", "admin_onduty@resqtrack.gov.ph");
        Report report = await SeedReportAsync(db, reporter.Id, status: ReportStatus.Verified, recommendedAgency: "RHU");
        report.VerifiedByAdminId = admin.Id;
        await db.SaveChangesAsync();

        await SeedDutyUnitAsync(db, "RHU-OFF-99", ResponderUnitType.RHU, DutyStatus.OffDuty);
        DutyUnit onDuty = await SeedDutyUnitAsync(db, "RHU-ALPHA-01", ResponderUnitType.RHU, DutyStatus.OnDuty);

        var strategy = new ClaudeAutoDispatchResponderStrategy(db);

        StandbyAutoDispatchResult result = await strategy.SelectAndDispatchOptimalUnitAsync(
            new StandbyAutoDispatchRequest(
                IncidentId: 202,
                IncidentLat: report.Latitude,
                IncidentLng: report.Longitude,
                IncidentType: report.Category.ToString(),
                Severity: report.Severity.ToString(),
                RequiredAgencyType: "RHU",
                ApplyDispatch: true,
                TargetReportId: report.Id));

        Report persistedReport = await db.Reports.FirstAsync(r => r.Id == report.Id);
        DutyUnit persistedUnit = await db.DutyUnits.FirstAsync(u => u.Id == onDuty.Id);
        AuditLog? dispatchAudit = await db.AuditLogs.FirstOrDefaultAsync(a => a.Action == "UNIT_ALLOCATED_AUTO_DISPATCH");

        Assert.True(result.Success);
        Assert.NotNull(result.SelectedUnit);
        Assert.Equal(onDuty.UnitCode, result.SelectedUnit!.UnitCode);
        Assert.Equal(ReportStatus.Allocated, persistedReport.Status);
        Assert.Equal(onDuty.Id, persistedReport.AllocatedUnitId);
        Assert.Equal(onDuty.UnitCode, persistedReport.AllocatedUnitCode);
        Assert.Equal(DutyStatus.Dispatched, persistedUnit.Status);
        Assert.NotNull(dispatchAudit);
        Assert.Contains(onDuty.UnitCode, dispatchAudit!.Payload, StringComparison.Ordinal);
    }

    // 7. ClaudeAutoApproveGovIdStrategy, TriageService.VerifyReportAsync, and ReportService.CreateReportAsync

    [Fact]
    public async Task ClaudeAutoApproveGovIdStrategy_GenuineDualSideId_SetsAutoApprovedFlagsAndWritesAuditLog()
    {
        using var db = CreateInMemoryDbContext();
        string frontDataUrl = CreateDistinctPngDataUrl("gov-front-7");
        string backDataUrl = CreateDistinctPngDataUrl("gov-back-7");
        User user = await SeedUserAsync(
            db,
            UserRole.Civilian,
            ResponderUnitType.None,
            AccountStatus.Pending,
            "Elena Reyes",
            "elena.reyes@resqtrack.gov.ph",
            govIdType: "postal",
            frontDataUrl: frontDataUrl,
            backDataUrl: backDataUrl);

        var claudeStub = new StubClaudeClient(_ =>
            new ClaudeMessageAttemptResult(
                Success: true,
                RawText: """
                    {
                      "isGenuineId": true,
                      "authenticityVerdict": "GENUINE_PHYSICAL_ID",
                      "authenticityReason": "Genuine PHLPost physical card confirmed.",
                      "frontSlotDetectedSide": "FRONT",
                      "backSlotDetectedSide": "BACK",
                      "detectedIdType": "postal",
                      "matchesSelectedIdType": true,
                      "areSidesIdentical": false,
                      "confidence": 0.95,
                      "fields": {
                        "FirstName": "ELENA",
                        "Surname": "REYES",
                        "IdNumber": "PRN-90210"
                      }
                    }
                    """,
                ModelUsed: "claude-sonnet-4-6",
                ErrorCode: null,
                ErrorMessage: null,
                HttpStatusCode: 200,
                UsedFallbackModel: false));

        IConfiguration config = BuildClaudeOnlyConfig();
        var evaluator = new SharedGovIdForensicsEvaluator(
            config,
            claudeStub,
            NullLogger<SharedGovIdForensicsEvaluator>.Instance,
            new StubRoboflowWorkflowStrategy());

        var strategy = new ClaudeAutoApproveGovIdStrategy(
            db,
            config,
            httpClientFactory: null,
            logger: NullLogger<ClaudeAutoApproveGovIdStrategy>.Instance,
            claudeMessagesClient: claudeStub,
            authenticityEvaluator: evaluator);

        StandbyGovIdApprovalResult result = await strategy.EvaluateAndApproveAsync(
            new StandbyGovIdApprovalRequest(
                UserId: user.Id,
                GovernmentIdType: "postal",
                FrontIdImageUrl: frontDataUrl,
                BackIdImageUrl: backDataUrl,
                FirstName: "Elena",
                LastName: "Reyes",
                ApplyToDatabase: true));

        User persistedUser = await db.Users.FirstAsync(u => u.Id == user.Id);
        AuditLog? audit = await db.AuditLogs.FirstOrDefaultAsync(a => a.Action == "ACCOUNT_AUTO_APPROVED_AI");

        Assert.True(result.Approved);
        Assert.Equal("Approved", result.DecisionStatus);
        Assert.Equal(AccountStatus.Verified, persistedUser.Status);
        Assert.True(persistedUser.AutoApprovedByAi);
        Assert.NotNull(persistedUser.AutoApprovedAtUtc);
        Assert.NotNull(audit);
        Assert.Equal(user.Id, audit!.ActorUserId);
    }

    [Fact]
    public async Task TriageService_VerifyReportAsync_WithAutoDispatchModeTrue_AutomaticallyAllocatesEligibleOnDutyUnit()
    {
        using var db = CreateInMemoryDbContext();
        User reporter = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, AccountStatus.Verified, "Reporter Seven", "rep7@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, AccountStatus.Verified, "Admin Seven", "adm7@resqtrack.gov.ph");
        Report report = await SeedReportAsync(db, reporter.Id, status: ReportStatus.Reported, recommendedAgency: "RHU");
        DutyUnit onDuty = await SeedDutyUnitAsync(db, "RHU-TRIAGE-01", ResponderUnitType.RHU, DutyStatus.OnDuty);

        db.Settings.Add(new Settings
        {
            Key = "autoDispatchMode",
            Value = "true",
            Category = "Dispatch",
            Description = "Enable standby auto-dispatch upon verification."
        });
        await db.SaveChangesAsync();

        var triageService = new TriageService(
            new ReportRepository(db),
            new DutyUnitRepository(db),
            new IncidentFixtureRepository(db),
            new AuditLogRepository(db),
            new UserRepository(db),
            alertRepo: null,
            standbyDispatchStrategy: new ClaudeAutoDispatchResponderStrategy(db),
            settingsRepo: new SettingsRepository(db));

        var (success, error) = await triageService.VerifyReportAsync(
            report.Id,
            admin.Id,
            new VerifyReportRequest(ReportStatus.Verified, AdminNote: "Verified for auto-dispatch"));

        Assert.True(success, error);

        Report persistedReport = await db.Reports.FirstAsync(r => r.Id == report.Id);
        DutyUnit persistedUnit = await db.DutyUnits.FirstAsync(u => u.Id == onDuty.Id);
        AuditLog? dispatchAudit = await db.AuditLogs.FirstOrDefaultAsync(a => a.Action == "UNIT_ALLOCATED_AUTO_DISPATCH");

        Assert.Equal(ReportStatus.Allocated, persistedReport.Status);
        Assert.NotNull(persistedReport.VerifiedAt);
        Assert.Equal(onDuty.Id, persistedReport.AllocatedUnitId);
        Assert.Equal(onDuty.UnitCode, persistedReport.AllocatedUnitCode);
        Assert.Equal(DutyStatus.Dispatched, persistedUnit.Status);
        Assert.NotNull(dispatchAudit);
    }

    [Fact]
    public async Task ReportService_CreateReportAsync_WithOnlineClaudeAutoApprovalAndAutoDispatchTrue_AutoVerifiesAndAllocatesOnDutyUnit()
    {
        using var db = CreateInMemoryDbContext();
        User reporter = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, AccountStatus.Verified, "Reporter Create", "rep_create@resqtrack.gov.ph");
        DutyUnit onDuty = await SeedDutyUnitAsync(db, "RHU-CREATE-01", ResponderUnitType.RHU, DutyStatus.OnDuty);

        db.Settings.Add(new Settings
        {
            Key = "autoDispatchMode",
            Value = "true",
            Category = "Dispatch",
            Description = "Enable standby auto-dispatch upon AI report approval."
        });
        await db.SaveChangesAsync();

        var claudeStub = new StubClaudeClient(_ =>
            new ClaudeMessageAttemptResult(
                Success: true,
                RawText: """
                    {
                      "isGenuineIncident": true,
                      "detectedCategory": "VehicularAccident",
                      "recommendedSeverity": "High",
                      "pointerIconType": "car-crash",
                      "situationDescription": "Two-vehicle roadway collision visible.",
                      "visibleHazards": "Damaged vehicles blocking lane.",
                      "uncertaintyNotes": "Cannot confirm number of injured occupants.",
                      "recommendedAgencyUnit": "RHU / PNP"
                    }
                    """,
                ModelUsed: "claude-haiku-4-5-20251001",
                ErrorCode: null,
                ErrorMessage: null,
                HttpStatusCode: 200,
                UsedFallbackModel: false));

        var dualStrategy = new DualStageIncidentSceneAiStrategy(
            new StubAccidentDetectionStrategy(),
            new ClaudeHaikuIncidentVisionStrategy(claudeStub, BuildClaudeOnlyConfig()),
            new ClaudeIncidentAutoApprovalStrategy());

        var reportService = new ReportService(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            incidentVisionStrategy: dualStrategy,
            incidentAutoApprovalStrategy: new ClaudeIncidentAutoApprovalStrategy(),
            db: db,
            closureAiStrategy: null,
            alertRepo: null,
            standbyDispatchStrategy: new ClaudeAutoDispatchResponderStrategy(db),
            settingsRepo: new SettingsRepository(db),
            configuration: BuildClaudeOnlyConfig());

        string tempDir = Path.Combine(Path.GetTempPath(), "resq_wave3_reports_" + Guid.NewGuid().ToString("N"));
        try
        {
            ReportResponse response = await reportService.CreateReportAsync(
                reporter.Id,
                new CreateReportRequest(
                    Title: "Highway Collision",
                    Note: "Two vehicles collided near crossing",
                    Category: IncidentCategory.VehicularAccident,
                    Severity: IncidentSeverity.High,
                    Latitude: 8.5142,
                    Longitude: 123.2862,
                    GpsAccuracyMeters: 10.0,
                    IsHardwareGeolocated: true,
                    IsBlurry: false,
                    RequiresManualVerification: true,
                    LocationLabel: "Katipunan Highway",
                    ImageDataUrl: TinyPngDataUrl),
                tempDir);

            Report persistedReport = await db.Reports.FirstAsync(r => r.Id == response.Id);
            DutyUnit persistedUnit = await db.DutyUnits.FirstAsync(u => u.Id == onDuty.Id);

            Assert.True(response.AiAutoApproved);
            Assert.Equal(ClaudeIncidentAutoApprovalStrategy.StatusAutoApproved, response.AiVerificationStatus);
            Assert.Equal(ReportStatus.Allocated, persistedReport.Status);
            Assert.NotNull(persistedReport.VerifiedAt);
            Assert.Equal(onDuty.Id, persistedReport.AllocatedUnitId);
            Assert.Equal(onDuty.UnitCode, persistedReport.AllocatedUnitCode);
            Assert.Equal(DutyStatus.Dispatched, persistedUnit.Status);
            Assert.Contains(db.AuditLogs, a => a.Action == "REPORT_AI_AUTO_APPROVED");
            Assert.Contains(db.AuditLogs, a => a.Action == "UNIT_ALLOCATED_AUTO_DISPATCH");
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
    public void PointerIcon_MapsAll17RadarCodesAndPreservesVehicularOnMinorInjury()
    {
        MethodInfo? normalizeMethod = typeof(ClaudeHaikuIncidentVisionStrategy)
            .GetMethod("NormalizeCategoryName", BindingFlags.NonPublic | BindingFlags.Static);
        Assert.NotNull(normalizeMethod);

        (string Code, string ExpectedPointerIcon, string ExpectedCategory)[] radarCases =
        [
            ("ROAD_RAGE", "crime", nameof(IncidentCategory.CrimeOrSecurity)),
            ("CARNAPPING_MOTORNAPPING", "crime", nameof(IncidentCategory.CrimeOrSecurity)),
            ("ROAD_CHECKPOINTS", "crime", nameof(IncidentCategory.CrimeOrSecurity)),
            ("SUICIDE", "crime", nameof(IncidentCategory.CrimeOrSecurity)),
            ("HOMICIDE", "crime", nameof(IncidentCategory.CrimeOrSecurity)),
            ("GENOCIDE", "crime", nameof(IncidentCategory.CrimeOrSecurity)),
            ("MINOR_INJURIES", "medical", nameof(IncidentCategory.MedicalEmergency)),
            ("FIRST_AIDING", "medical", nameof(IncidentCategory.MedicalEmergency)),
            ("HOSPITAL_EMERGENCY", "medical", nameof(IncidentCategory.MedicalEmergency)),
            ("CRITICAL_CONDITIONS", "medical", nameof(IncidentCategory.MedicalEmergency)),
            ("UNDER_MEDICAL_CARE", "medical", nameof(IncidentCategory.MedicalEmergency)),
            ("DEAD_BODY", "medical", nameof(IncidentCategory.MedicalEmergency)),
            ("ON_SAFE_HEALING", "medical", nameof(IncidentCategory.MedicalEmergency)),
            ("VEHICLE_4W_PLUS", "car-crash", nameof(IncidentCategory.VehicularAccident)),
            ("MOTOR_ACCIDENT", "car-crash", nameof(IncidentCategory.VehicularAccident)),
            ("MULTI_VEHICLE_ACCIDENT", "car-crash", nameof(IncidentCategory.VehicularAccident)),
            ("STRUCTURAL_FIRE", "fire", nameof(IncidentCategory.StructuralFire))
        ];

        Assert.Equal(17, radarCases.Length);

        foreach (var (code, expectedPointerIcon, expectedCategory) in radarCases)
        {
            string actualIcon = ClaudeHaikuIncidentVisionStrategy.MapCategoryToPointerIcon(code);
            string? actualNormalizedCategory = normalizeMethod.Invoke(null, [code]) as string;

            Assert.Equal(expectedPointerIcon, actualIcon);
            Assert.Equal(expectedCategory, actualNormalizedCategory);
        }

        string vehicularMinorInjuryIcon = ClaudeHaikuIncidentVisionStrategy.ResolveAccuratePointerIcon(
            "VehicularAccident",
            "Two-Motorcycle Collision with Minor Injury",
            "Minor abrasions");

        Assert.Equal("car-crash", vehicularMinorInjuryIcon);
    }

    [Fact]
    public async Task CreateReportAsync_LiveCamera_SyncsAiCategorySeverityAndMultiAgencyAutoDispatch()
    {
        using var db = CreateInMemoryDbContext();
        User reporter = await SeedUserAsync(
            db,
            UserRole.Civilian,
            ResponderUnitType.None,
            AccountStatus.Verified,
            "Live Camera Reporter",
            "livecam_joint@resqtrack.gov.ph");
        DutyUnit rhuUnit = await SeedDutyUnitAsync(db, "RHU-JOINT-01", ResponderUnitType.RHU, DutyStatus.OnDuty, 8.5142, 123.2862);
        DutyUnit fireUnit = await SeedDutyUnitAsync(db, "FIRE-JOINT-01", ResponderUnitType.FIRE, DutyStatus.OnDuty, 8.5150, 123.2870);

        db.Settings.Add(new Settings
        {
            Key = "autoDispatchMode",
            Value = "true",
            Category = "Dispatch",
            Description = "Enable standby auto-dispatch upon AI report approval."
        });
        await db.SaveChangesAsync();

        var claudeStub = new StubClaudeClient(_ =>
            new ClaudeMessageAttemptResult(
                Success: true,
                RawText: """
                    {
                      "isGenuineIncident": true,
                      "detectedCategory": "STRUCTURAL_FIRE",
                      "recommendedSeverity": "Critical",
                      "pointerIconType": "fire",
                      "situationDescription": "Active residential blaze with heavy smoke plume captured on live camera.",
                      "visibleHazards": "Open flames and dense smoke near adjacent structures.",
                      "uncertaintyNotes": "Interior occupancy not visible from street angle.",
                      "recommendedAgencyUnit": "FIRE (BFP)"
                    }
                    """,
                ModelUsed: "claude-haiku-4-5-20251001",
                ErrorCode: null,
                ErrorMessage: null,
                HttpStatusCode: 200,
                UsedFallbackModel: false));

        var dualStrategy = new DualStageIncidentSceneAiStrategy(
            new StubAccidentDetectionStrategy(),
            new ClaudeHaikuIncidentVisionStrategy(claudeStub, BuildClaudeOnlyConfig()),
            new ClaudeIncidentAutoApprovalStrategy());

        var reportService = new ReportService(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            incidentVisionStrategy: dualStrategy,
            incidentAutoApprovalStrategy: new ClaudeIncidentAutoApprovalStrategy(),
            db: db,
            closureAiStrategy: null,
            alertRepo: null,
            standbyDispatchStrategy: new ClaudeAutoDispatchResponderStrategy(db),
            settingsRepo: new SettingsRepository(db),
            configuration: BuildClaudeOnlyConfig());

        string tempDir = Path.Combine(Path.GetTempPath(), "resq_wave3_livecam_joint_" + Guid.NewGuid().ToString("N"));
        try
        {
            ReportResponse response = await reportService.CreateReportAsync(
                reporter.Id,
                new CreateReportRequest(
                    Title: "Live Camera Fire Scene",
                    Note: "Smoke and flames reported by bystander",
                    Category: IncidentCategory.VehicularAccident,
                    Severity: IncidentSeverity.Low,
                    Latitude: 8.5142,
                    Longitude: 123.2862,
                    GpsAccuracyMeters: 8.5,
                    IsHardwareGeolocated: true,
                    IsBlurry: false,
                    RequiresManualVerification: true,
                    LocationLabel: "Katipunan Poblacion",
                    ImageDataUrl: TinyPngDataUrl,
                    CaptureSource: "LIVE_CAMERA",
                    RequestedResponderAgencies: ["RHU", "FIRE"],
                    AutoSelectRespondersWithAi: true),
                tempDir);

            Report persistedReport = await db.Reports.FirstAsync(r => r.Id == response.Id);
            DutyUnit persistedRhu = await db.DutyUnits.FirstAsync(u => u.Id == rhuUnit.Id);
            DutyUnit persistedFire = await db.DutyUnits.FirstAsync(u => u.Id == fireUnit.Id);
            List<DispatchRequestRecord> dispatchRequests = await db.DispatchRequests
                .Where(d => d.IncidentId == response.Id)
                .ToListAsync();

            Assert.Equal(IncidentCategory.StructuralFire, response.Category);
            Assert.Equal(IncidentSeverity.Critical, response.Severity);
            Assert.Equal(IncidentCategory.StructuralFire, persistedReport.Category);
            Assert.Equal(IncidentSeverity.Critical, persistedReport.Severity);
            Assert.Equal("LIVE_CAMERA", persistedReport.CaptureSource);
            Assert.Equal("Joint Dispatch: RHU + FIRE", persistedReport.RecommendedAgencyUnit);
            Assert.Equal(ReportStatus.Allocated, persistedReport.Status);
            Assert.NotNull(persistedReport.AllocatedUnitId);
            Assert.Contains(persistedReport.AllocatedUnitId.Value, new[] { rhuUnit.Id, fireUnit.Id });
            Assert.Equal(DutyStatus.Dispatched, persistedRhu.Status);
            Assert.Equal(DutyStatus.Dispatched, persistedFire.Status);
            Assert.Equal(2, dispatchRequests.Count);
            Assert.Equal(1, dispatchRequests.Count(d => d.TargetUnit == "RHU"));
            Assert.Equal(1, dispatchRequests.Count(d => d.TargetUnit == "FIRE"));
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    // --- Test Stubs & Helpers ---

    private sealed record CapturedHttpCall(string Url, string Body);

    private sealed class RecordingHttpHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> responder) : HttpMessageHandler
    {
        public List<CapturedHttpCall> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            string body = request.Content != null ? await request.Content.ReadAsStringAsync(cancellationToken) : string.Empty;
            Requests.Add(new CapturedHttpCall(request.RequestUri?.AbsoluteUri ?? string.Empty, body));
            return await responder(request);
        }
    }

    private sealed class StubClaudeClient(Func<IReadOnlyDictionary<string, object>, ClaudeMessageAttemptResult> handler) : IClaudeMessagesClient
    {
        public int CallCount { get; private set; }
        public bool IsConfigured => true;
        public string PrimaryModel => "claude-sonnet-4-6";
        public string FallbackModel => "claude-sonnet-5-5";

        public Task<ClaudeMessageAttemptResult> SendMessagesAsync(
            IReadOnlyDictionary<string, object> payloadWithoutModel,
            CancellationToken ct = default,
            string? modelOverride = null)
        {
            CallCount++;
            return Task.FromResult(handler(payloadWithoutModel));
        }
    }

    private sealed class StubRoboflowWorkflowStrategy : IRoboflowWorkflowStrategy
    {
        public bool IsConfigured => false;
        public bool IsFaceWorkflowConfigured => false;
        public bool IsPhilippineIdWorkflowConfigured => false;

        public Task<RoboflowWorkflowDetectionResult> DetectFaceAsync(RoboflowWorkflowImageInput input, CancellationToken ct = default) =>
            Task.FromResult(new RoboflowWorkflowDetectionResult(
                false, false, false, 900, "FACE_DETECTION", RoboflowPretrainedDatasets.FaceDatasetSlug, "face", null, 0, null, "LOCAL_FALLBACK", "STUB", []));

        public Task<RoboflowWorkflowDetectionResult> DetectPhilippineIdAsync(RoboflowWorkflowImageInput input, CancellationToken ct = default) =>
            Task.FromResult(new RoboflowWorkflowDetectionResult(
                false, false, false, 900, "PHILIPPINE_ID_DETECTION", RoboflowPretrainedDatasets.PhilippineIdsDatasetSlug, RoboflowPretrainedDatasets.DefaultPhilippineIdClasses, null, 0, null, "LOCAL_FALLBACK", "STUB", []));

        public string GetPretrainedDatasetPromptContext(string taskType, string? selectedIdType = null, RoboflowWorkflowDetectionResult? workflowDetection = null) =>
            new RoboflowServerlessWorkflowStrategy().GetPretrainedDatasetPromptContext(taskType, selectedIdType, workflowDetection);
    }

    private sealed class StubAccidentDetectionStrategy : IRoboflowAccidentDetectionStrategy
    {
        public Task<RoboflowAccidentDetectionResult> DetectAccidentAsync(RoboflowAccidentDetectionInput input, CancellationToken ct = default) =>
            Task.FromResult(new RoboflowAccidentDetectionResult(
                ModelId: RoboflowServerlessAccidentDetectionStrategy.DefaultModelId,
                Prediction: "VehicularAccident",
                Confidence: 0.55,
                NeedsReview: true,
                AuthTransport: "LOCAL_FALLBACK_NO_API_KEY",
                RawJson: "{}"));
    }

    private sealed class ThrowingIdTokenCacheStrategy : IVerificationTokenCacheStrategy
    {
        public Task<TokenIssueResult> IssueIdTokenAsync(
            string imagePairSha256,
            string verdict,
            string providerUsed,
            string? modelUsed,
            string payloadJson,
            CancellationToken ct = default) =>
            throw new InvalidOperationException("Simulated token cache write failure.");

        public Task<TokenIssueResult> IssueFacialTokenAsync(
            string imagePairSha256,
            string idTokenString,
            double faceToIdSimilarity,
            string providerUsed,
            string? modelUsed,
            string payloadJson,
            CancellationToken ct = default) =>
            throw new NotSupportedException();

        public Task<TokenValidationResult> ValidateTokenAsync(
            string token,
            string expectedTokenType,
            CancellationToken ct = default) =>
            throw new NotSupportedException();

        public Task<(bool Success, string? ErrorCode, string? ErrorMessage, TokenValidationResult? IdResult, TokenValidationResult? FacialResult)> ValidateAndConsumePairAsync(
            string idToken,
            string facialToken,
            string expectedImagePairSha256,
            Guid? consumedByUserId,
            CancellationToken ct = default) =>
            throw new NotSupportedException();

        public string ComputeImagePairSha256(byte[]? frontBytes, byte[]? backBytes) =>
            SharedGovIdForensicsEvaluator.ComputeImagePairSha256(frontBytes, backBytes);
    }

    private sealed class DummyHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new();
    }
}
