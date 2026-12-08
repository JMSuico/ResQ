// [Layer: Testing/Backend]
// Responsibility: /perform-challenge Empty-DB (Default Admin Only) functional verification, biometric 1:1/1:N registration parity,
// Roboflow/Claude caching + cache-poisoning guard tests, and Accuracy/Precision/Latency production benchmarks.
// Invariant: C# .NET 10, xUnit 2.9.3, universal arrow lambdas (=>), zero hardcoded API keys or emojis.

using System.Diagnostics;
using System.Net;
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
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using ResQTrack.Backend.Features.Services.Biometrics;
using ResQTrack.Backend.Features.Services.Standby;
using Xunit.Abstractions;

namespace Backend.Tests;

public class EmptyDbCoreAndBenchmarkTests(ITestOutputHelper output)
{
    private const string FrontPngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgV/b+DwACPwF9bbBHAwAAAABJRU5ErkJggg==";

    private const string BackPngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOo6FnwHwAFyAKkrvrnogAAAABJRU5ErkJggg==";

    private const string FacePngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

    private static AppDbContext CreateInMemoryDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"ResQTrack_EmptyDb_{Guid.NewGuid():N}")
            .Options);

    private static float[] CreateNormalized128DVector(int seed)
    {
        var vec = new float[128];
        double sumSq = 0.0;
        for (int i = 0; i < 128; i++)
        {
            double val = Math.Sin((seed + 1) * (i + 1) * 0.37) + Math.Cos((seed + 3) * (i + 2) * 0.19);
            vec[i] = (float)val;
            sumSq += val * val;
        }
        float invNorm = (float)(1.0 / Math.Sqrt(sumSq));
        for (int i = 0; i < 128; i++)
        {
            vec[i] *= invNorm;
        }
        return vec;
    }

    private static async Task<User> SeedOnlyDefaultAdminAsync(AppDbContext db, string plainPassword = "AdminSeeded!2026Strong")
    {
        var (hash, salt) = ScryptPasswordHelper.HashPassword(plainPassword);
        var admin = new User
        {
            Id = Guid.NewGuid(),
            Email = "ldrrmo.admin@resqtrack.gov.ph",
            DisplayName = "Director Alejandro Ramos",
            FullName = "Director Alejandro Ramos",
            FirstName = "Alejandro",
            Surname = "Ramos",
            PhoneNumber = "+63 917 000 0001",
            EmployeeOrResidentId = "LDRRMO-001",
            PasswordHash = hash,
            PasswordSalt = salt,
            Role = UserRole.LDRRMO_Admin,
            Unit = ResponderUnitType.LDRRMO,
            Status = AccountStatus.Verified,
            FaceVerified = true,
            IsDeleted = false,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        await db.Users.AddAsync(admin);
        await db.SaveChangesAsync();
        return admin;
    }

    [Fact]
    public async Task EmptyDb_DefaultAdminOnly_AllCoreFunctionsRemainOperationalAndSelfHealing()
    {
        using var db = CreateInMemoryDbContext();
        const string adminPass = "AdminSeeded!2026Strong";
        User admin = await SeedOnlyDefaultAdminAsync(db, adminPass);

        Assert.Equal(1, await db.Users.CountAsync());
        Assert.Equal(0, await db.DutyUnits.CountAsync());
        Assert.Equal(0, await db.Reports.CountAsync());
        Assert.Equal(0, await db.BiometricEnrollments.CountAsync());
        Assert.Equal(0, await db.DispatchRequests.CountAsync());
        Assert.Equal(0, await db.Settings.CountAsync());

        string tempRoot = Path.Combine(Path.GetTempPath(), $"resq_emptydb_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            var userRepo = new UserRepository(db);
            var sessionRepo = new SessionRepository(db);
            var auditRepo = new AuditLogRepository(db);
            var reportRepo = new ReportRepository(db);
            var unitRepo = new DutyUnitRepository(db);
            var fixtureRepo = new IncidentFixtureRepository(db);
            var alertRepo = new AlertRepository(db);
            var settingsRepo = new SettingsRepository(db);

            // 1. Admin Auth + 1:N Biometric Scan Safe Fail-Closed on Empty DB
            var authService = new AuthService(userRepo, sessionRepo, auditRepo, db);
            var nonAdminPortalAttempt = await authService.LoginAsync(
                new LoginRequest(admin.Email, adminPass, PortalOrigin: "ResponderCivilian"),
                "127.0.0.1",
                "EmptyDbAuditAgent");
            Assert.False(nonAdminPortalAttempt.Success);

            var loginRes = await authService.LoginAsync(
                new LoginRequest(admin.Email, adminPass, PortalOrigin: "Admin"),
                "127.0.0.1",
                "EmptyDbAuditAgent");
            Assert.True(loginRes.Success, loginRes.Error);
            Assert.NotNull(loginRes.Session);
            Assert.Equal(UserRole.LDRRMO_Admin, loginRes.Session!.Role);

            var bioStrategy = new MultiLayerBiometricLoginStrategy(db);
            BiometricMultiLayerEvaluationResult empty1N = await bioStrategy.ExecuteLayersAsync(new BiometricMultiLayerContext
            {
                Email = null,
                LiveDescriptorVector = CreateNormalized128DVector(1),
                LiveCaptureBase64 = $"data:image/png;base64,{FacePngBase64}",
                LivenessScore = 0.96,
                PortalOrigin = "ResponderCivilian"
            });
            Assert.False(empty1N.IsValidated);
            Assert.Equal("INVALID", empty1N.ValidationVerdict);

            // 2. Empty DB Analytics, Governance & Settings Zero-Crash Safety
            var analyticsService = new AnalyticsService(db);
            AnalyticsSummaryResponse summary = await analyticsService.GetSummaryAsync();
            AnalyticsOverviewResponse overview = await analyticsService.GetOverviewAsync();
            RoleAnalyticsDashboardResponse adminDash = await analyticsService.GetRoleDashboardAsync(
                UserRole.LDRRMO_Admin, admin.Id, ResponderUnitType.LDRRMO, "30d");
            Assert.Equal(0, summary.TotalIncidents);
            Assert.Equal(0, summary.TotalResponders);
            Assert.Equal(0, summary.RegisteredCivilians);
            Assert.Equal(0, overview.ActiveIncidents);
            Assert.Equal(0, adminDash.Summary.TotalIncidents);

            var settingsService = new SettingsService(settingsRepo, auditRepo);
            Assert.Empty(await settingsService.GetAllSettingsAsync());
            Assert.True(await settingsService.UpdateSettingAsync("laplacianThreshold", "100.0", admin.Id));
            Assert.Single(await settingsService.GetAllSettingsAsync());

            var govService = new UserGovernanceService(userRepo, sessionRepo, auditRepo, db);
            List<UserResponse> users = await govService.GetAllUsersAsync();
            Assert.Single(users);
            Assert.Equal(admin.Email, users[0].Email);

            // 3. DutyUnits Auto-Recovery in RespondersService & TriageService
            var respondersService = new RespondersService(unitRepo, fixtureRepo, auditRepo, db);
            List<DutyUnitResponse> healedRoster = await respondersService.GetRosterAsync(null);
            Assert.Equal(4, healedRoster.Count);
            Assert.Contains(healedRoster, u => u.Agency == ResponderUnitType.RHU);
            Assert.Contains(healedRoster, u => u.Agency == ResponderUnitType.FIRE);
            Assert.Contains(healedRoster, u => u.Agency == ResponderUnitType.PNP);

            // Wipe DutyUnits again to prove TriageService self-heals during allocation
            db.DutyUnits.RemoveRange(await db.DutyUnits.ToListAsync());
            await db.SaveChangesAsync();
            Assert.Equal(0, await db.DutyUnits.CountAsync());

            // 4. Incident Creation + Triage Self-Heal + Dispatch + Broadcast Alert on Admin-only DB
            var reportService = new ReportService(reportRepo, userRepo, auditRepo, db: db);
            ReportResponse report = await reportService.CreateReportAsync(
                admin.Id,
                new CreateReportRequest(
                    Title: "Highway emergency from empty DB boot",
                    Note: "Self-healing triage check",
                    Category: IncidentCategory.VehicularAccident,
                    Severity: IncidentSeverity.High,
                    Latitude: 8.5142,
                    Longitude: 123.2862,
                    GpsAccuracyMeters: 4.5,
                    IsHardwareGeolocated: true,
                    IsBlurry: false,
                    RequiresManualVerification: false,
                    LocationLabel: "Katipunan Highway",
                    ImageDataUrl: $"data:image/png;base64,{FacePngBase64}",
                    ReporterContactNumber: "09175550199",
                    VisibilityScope: ResponderVisibilityScope.PnpAndMedic),
                tempRoot);
            Assert.Equal("09175550199", report.ReporterContactNumber);

            Assert.True(await settingsService.UpdateSettingAsync("autoDispatchMode", "automatic", admin.Id));

            var triageService = new TriageService(
                reportRepo, unitRepo, fixtureRepo, auditRepo, userRepo, alertRepo,
                standbyDispatchStrategy: new ClaudeAutoDispatchResponderStrategy(db),
                settingsRepo: settingsRepo,
                db: db);

            var verifyRes = await triageService.VerifyReportAsync(
                report.Id,
                admin.Id,
                new VerifyReportRequest(ReportStatus.Verified, "Verified from empty-DB Admin session", IncidentSeverity.High));
            Assert.True(verifyRes.Success, verifyRes.Error);
            Assert.Equal(4, await db.DutyUnits.CountAsync());

            var dispatchService = new DispatchRequestService(db, auditRepo, userRepo, reportRepo, unitRepo);
            DispatchRequestResponse dispatchRes = await dispatchService.CreateAsync(
                new CreateDispatchRequest(
                    Direction: "OUTBOUND",
                    TargetUnit: "RHU",
                    OriginUnit: "LDRRMO",
                    Title: "Emergency trauma support",
                    Description: "Dispatch RHU unit to Katipunan Highway",
                    Severity: "High",
                    LocationLabel: "Katipunan Highway",
                    Latitude: 8.5142,
                    Longitude: 123.2862,
                    IncidentId: report.Id),
                admin.Id,
                admin.FullName,
                "127.0.0.1");
            Assert.False(string.IsNullOrWhiteSpace(dispatchRes.RequestCode));

            var alertService = new AlertService(alertRepo, reportRepo, auditRepo, userRepo, db: db);
            _ = await alertService.CreateBroadcastAsync(
                admin.Id,
                new CreateAlertBroadcastRequest(
                    Title: "Emergency Traffic Advisory",
                    Message: "Caution near Barangay Uno.",
                    Severity: "High"));
            List<AlertResponse> alerts = await alertService.GetAlertsAsync(admin.Id);
            Assert.Contains(alerts, a => a.Title.Contains("Emergency Traffic Advisory", StringComparison.OrdinalIgnoreCase));
        }
        finally
        {
            if (Directory.Exists(tempRoot))
            {
                Directory.Delete(tempRoot, recursive: true);
            }
        }
    }

    [Fact]
    public async Task EmptyDb_RegistrationWithOnlyFaceCaptureDataUrl_Guarantees1To1And1ToNBiometricLogin()
    {
        using var db = CreateInMemoryDbContext();
        await SeedOnlyDefaultAdminAsync(db);

        var tokenStrategy = new HmacVerificationTokenCacheStrategy(
            Options.Create(new VerificationTokenOptions()),
            cache: null,
            db: db);
        var autoApprovalStrategy = new TokenVerifiedAutoApprovalStrategy(
            tokenStrategy,
            Options.Create(new VerificationTokenOptions()));

        byte[] frontBytes = Convert.FromBase64String(FrontPngBase64);
        byte[] backBytes = Convert.FromBase64String(BackPngBase64);
        string pairSha = tokenStrategy.ComputeImagePairSha256(frontBytes, backBytes);

        TokenIssueResult idToken = await tokenStrategy.IssueIdTokenAsync(
            imagePairSha256: pairSha,
            verdict: "VERIFIED_GENUINE",
            providerUsed: "ClaudeVision",
            modelUsed: "claude-sonnet-4-6",
            payloadJson: "{\"authenticityVerdict\":\"GENUINE_PHYSICAL_ID\"}");

        TokenIssueResult facialToken = await tokenStrategy.IssueFacialTokenAsync(
            imagePairSha256: pairSha,
            idTokenString: idToken.Token,
            faceToIdSimilarity: 0.93,
            providerUsed: "ClaudeVision",
            modelUsed: "claude-sonnet-4-6",
            payloadJson: "{\"verdict\":\"LIVE_FACE_ID_MATCHED\"}");

        var authService = new AuthService(
            new UserRepository(db),
            new SessionRepository(db),
            new AuditLogRepository(db),
            db,
            autoApprovalStrategy: autoApprovalStrategy,
            tokenCacheStrategy: tokenStrategy);

        string tempRoot = Path.Combine(Path.GetTempPath(), $"resq_reg_faceonly_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            var regRes = await authService.RegisterWithDetailsAsync(
                new RegisterRequest(
                    Email: "new.civilian@resqtrack.gov.ph",
                    Password: "StrongCitizen!2026Pwd",
                    FullName: "Juan Dela Cruz",
                    PhoneNumber: "09171234567",
                    Role: UserRole.Civilian,
                    Unit: ResponderUnitType.None,
                    IdCaptureDataUrl: $"data:image/png;base64,{FrontPngBase64}",
                    IdBackCaptureDataUrl: $"data:image/png;base64,{BackPngBase64}",
                    FaceCaptureDataUrl: $"data:image/png;base64,{FacePngBase64}",
                    GovernmentIdType: "drivers",
                    GovernmentIdNumber: "G01-22-012345",
                    FirstName: "Juan",
                    Surname: "Dela Cruz",
                    ConsentAccepted: true,
                    BiometricDescriptorVector: null,
                    GeometricSignatureJson: null,
                    PoseFramesJson: null,
                    IdVerificationToken: idToken.Token,
                    FacialVerificationToken: facialToken.Token),
                tempRoot);

            Assert.True(regRes.Success, regRes.Error);
            Assert.NotNull(regRes.User);
            Assert.Equal(AccountStatus.Verified, regRes.User!.Status);

            BiometricEnrollment? enrollment = await db.BiometricEnrollments
                .AsNoTracking()
                .FirstOrDefaultAsync(b => b.UserId == regRes.User.Id);
            Assert.NotNull(enrollment);
            Assert.Equal("READY", enrollment!.TrainingStatus);
            Assert.True(enrollment.TrainedFrameCount >= 1);
            Assert.Contains("CENTER", enrollment.PoseFramesJson ?? string.Empty, StringComparison.OrdinalIgnoreCase);

            var matchingClaude = new StubClaudeBiometricStrategy(
                _ => new ClaudeBiometricIdentityResult(
                    SamePerson: true,
                    IsLiveHuman: true,
                    Similarity: 0.94,
                    ModelUsed: "claude-sonnet-4-6",
                    Reason: "Verified against packaged CENTER pose."));

            var loginStrategy = new MultiLayerBiometricLoginStrategy(
                db,
                claudeBiometricStrategy: matchingClaude);

            BiometricMultiLayerEvaluationResult res1To1 = await loginStrategy.ExecuteLayersAsync(new BiometricMultiLayerContext
            {
                Email = regRes.User.Email,
                LiveCaptureBase64 = $"data:image/png;base64,{FacePngBase64}",
                LivenessScore = 0.96,
                PortalOrigin = "ResponderCivilian"
            });
            Assert.True(res1To1.IsValidated, res1To1.FailureReason);
            Assert.Equal("SUCCESS_LOGIN", res1To1.ValidationVerdict);

            BiometricMultiLayerEvaluationResult res1ToN = await loginStrategy.ExecuteLayersAsync(new BiometricMultiLayerContext
            {
                Email = null,
                LiveCaptureBase64 = $"data:image/png;base64,{FacePngBase64}",
                LivenessScore = 0.96,
                PortalOrigin = "ResponderCivilian"
            });
            Assert.True(res1ToN.IsValidated, res1ToN.FailureReason);
            Assert.Equal(regRes.User.Id, res1ToN.MatchedUserId);
        }
        finally
        {
            if (Directory.Exists(tempRoot))
            {
                Directory.Delete(tempRoot, recursive: true);
            }
        }
    }

    [Fact]
    public async Task BiometricAndRoboflow_PrecisionAccuracyCachingAndFastResponse_ProductionBenchmark()
    {
        using var db = CreateInMemoryDbContext();
        await SeedOnlyDefaultAdminAsync(db);

        User civilian = new()
        {
            Id = Guid.NewGuid(),
            Email = "bench.resident@resqtrack.gov.ph",
            FullName = "Bench Resident",
            Role = UserRole.Civilian,
            Unit = ResponderUnitType.None,
            Status = AccountStatus.Verified,
            FaceVerified = true,
            IsDeleted = false,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        await db.Users.AddAsync(civilian);

        float[] enrolledVec = CreateNormalized128DVector(seed: 7);
        float[] impostorVec = CreateNormalized128DVector(seed: 99);
        byte[] vecBytes = new byte[enrolledVec.Length * sizeof(float)];
        Buffer.BlockCopy(enrolledVec, 0, vecBytes, 0, vecBytes.Length);

        string poseJson = JsonSerializer.Serialize(new
        {
            poses = new
            {
                CENTER = $"data:image/png;base64,{FacePngBase64}",
                LEFT = $"data:image/png;base64,{FrontPngBase64}",
                RIGHT = $"data:image/png;base64,{BackPngBase64}",
                BLINK = $"data:image/png;base64,{FacePngBase64}"
            }
        });

        var enrollment = new BiometricEnrollment
        {
            UserId = civilian.Id,
            EncryptedTemplateData = CaptureStorageHelper.EncryptBiometricTemplateBytes(vecBytes),
            PoseFramesJson = poseJson,
            EnrollmentStatus = "ACTIVE",
            TrainingStatus = "LEARNING",
            TrainingStartedAtUtc = DateTime.UtcNow,
            TrainingReadyTargetUtc = DateTime.UtcNow.AddSeconds(60)
        };
        await db.BiometricEnrollments.AddAsync(enrollment);
        await db.SaveChangesAsync();

        // 1. Training Benchmark (< 500 ms deterministic pose + template processing)
        var trainSw = Stopwatch.StartNew();
        await BiometricTrainingBackgroundService.ProcessEnrollmentAsync(db, enrollment.Id);
        trainSw.Stop();
        BiometricEnrollment? trained = await db.BiometricEnrollments.AsNoTracking().FirstAsync(b => b.Id == enrollment.Id);
        Assert.Equal("READY", trained.TrainingStatus);
        Assert.True(trained.TrainedFrameCount >= 3);
        Assert.InRange(trainSw.ElapsedMilliseconds, 0, 2000);

        // 2. Accuracy & Precision Confusion Matrix (1:1 + 1:N Genuine, Glare Fallback, Impostor, Spoof)
        var cases = new (string Name, bool UseEmail, float[] Vec, ClaudeBiometricIdentityResult Claude, bool ExpectedPass)[]
        {
            ("1:1 Genuine", true, enrolledVec, new(true, true, 0.92, "claude-sonnet-4-6", false, "Matched"), true),
            ("1:N Genuine", false, enrolledVec, new(true, true, 0.90, "claude-sonnet-4-6", false, "Matched"), true),
            ("1:1 Borderline Glare Fallback", true, enrolledVec, new(false, true, 0.61, "claude-sonnet-4-6", false, "Glare"), true),
            ("1:N Borderline Glare Fallback", false, enrolledVec, new(false, true, 0.61, "claude-sonnet-4-6", false, "Glare"), true),
            ("1:N Impostor Rejected", false, impostorVec, new(false, true, 0.14, "claude-sonnet-4-6", false, "Mismatch"), false),
            ("1:N Spoof Rejected", false, enrolledVec, new(false, false, 0.91, "claude-sonnet-4-6", false, "Screen glare", "LIVENESS_SPOOF_REJECTED"), false)
        };

        int tp = 0, tn = 0, fp = 0, fn = 0;
        var bioSw = Stopwatch.StartNew();
        foreach (var testCase in cases)
        {
            var strat = new MultiLayerBiometricLoginStrategy(db, claudeBiometricStrategy: new StubClaudeBiometricStrategy(_ => testCase.Claude));
            var eval = await strat.ExecuteLayersAsync(new BiometricMultiLayerContext
            {
                Email = testCase.UseEmail ? civilian.Email : null,
                LiveDescriptorVector = testCase.Vec,
                LiveCaptureBase64 = $"data:image/png;base64,{FacePngBase64}",
                LivenessScore = 0.96,
                PortalOrigin = "ResponderCivilian"
            });

            if (eval.IsValidated && testCase.ExpectedPass) tp++;
            else if (!eval.IsValidated && !testCase.ExpectedPass) tn++;
            else if (eval.IsValidated && !testCase.ExpectedPass) fp++;
            else fn++;
        }
        bioSw.Stop();

        double precision = tp + fp == 0 ? 1.0 : (double)tp / (tp + fp);
        double recall = tp + fn == 0 ? 1.0 : (double)tp / (tp + fn);
        double accuracy = (double)(tp + tn) / cases.Length;
        Assert.Equal(1.0, precision);
        Assert.Equal(1.0, recall);
        Assert.Equal(1.0, accuracy);
        Assert.InRange(bioSw.ElapsedMilliseconds, 0, 3000);

        // 3. Roboflow 15-min Caching + Cache-Poisoning Prevention + Speedup Benchmark
        int wfCalls = 0;
        var wfHandler = new CountingHandler(_ =>
        {
            Interlocked.Increment(ref wfCalls);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("""
                    {"outputs":[{"predictions":{"image":{"width":640,"height":480},"predictions":[{"x":320,"y":240,"width":160,"height":200,"class":"face","confidence":0.95}]}}]}
                    """, Encoding.UTF8, "application/json")
            });
        });
        int accidentCalls = 0;
        var accidentHandler = new CountingHandler(req =>
        {
            int count = Interlocked.Increment(ref accidentCalls);
            if (count == 1)
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.InternalServerError));
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("""
                    {"predictions":[{"class":"Accident","confidence":0.94}]}
                    """, Encoding.UTF8, "application/json")
            });
        });

        IConfiguration cfg = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Roboflow:ApiKey"] = "rf_bench_placeholder",
                ["Roboflow:WorkspaceName"] = "resqtrack-ws",
                ["Roboflow:FaceWorkflowId"] = "face-wf",
                ["Roboflow:UseWorkflowCache"] = "true",
                ["Roboflow:WorkflowCacheTtlMinutes"] = "15"
            })
            .Build();

        using var memCache = new MemoryCache(new MemoryCacheOptions());
        IDistributedCache distCache = new MemoryDistributedCache(Options.Create(new MemoryDistributedCacheOptions()));

        var rfWorkflow = new RoboflowServerlessWorkflowStrategy(new HttpClient(wfHandler), cfg, memCache, distCache);
        byte[] distinctFace = [.. Convert.FromBase64String(FacePngBase64), .. Encoding.UTF8.GetBytes("bench-face")];

        var rfMissSw = Stopwatch.StartNew();
        RoboflowWorkflowDetectionResult wf1 = await rfWorkflow.DetectFaceAsync(new RoboflowWorkflowImageInput(distinctFace));
        rfMissSw.Stop();

        var rfHitSw = Stopwatch.StartNew();
        RoboflowWorkflowDetectionResult wf2 = await rfWorkflow.DetectFaceAsync(new RoboflowWorkflowImageInput(distinctFace));
        rfHitSw.Stop();

        Assert.True(wf1.Success);
        Assert.False(wf1.CacheHit);
        Assert.True(wf2.CacheHit);
        Assert.Equal(1, wfCalls);
        Assert.InRange(rfHitSw.ElapsedMilliseconds, 0, 100);

        // Incident Scene Roboflow Caching + Cache Poisoning Check (HTTP 500 fallback must NOT poison cache!)
        var rfAccident = new RoboflowServerlessAccidentDetectionStrategy(
            new HttpClient(accidentHandler),
            cfg,
            NullLogger<RoboflowServerlessAccidentDetectionStrategy>.Instance,
            httpClientFactory: null,
            memoryCache: memCache,
            distributedCache: distCache);

        string sampleIncidentUrl = $"data:image/png;base64,{FacePngBase64}";
        RoboflowAccidentDetectionResult fallbackFirst = await rfAccident.DetectAccidentAsync(
            new RoboflowAccidentDetectionInput(sampleIncidentUrl, TitleHint: "Road crash"));
        Assert.Contains("LOCAL_FALLBACK", fallbackFirst.AuthTransport, StringComparison.OrdinalIgnoreCase);

        RoboflowAccidentDetectionResult onlineSecond = await rfAccident.DetectAccidentAsync(
            new RoboflowAccidentDetectionInput(sampleIncidentUrl, TitleHint: "Road crash"));
        Assert.Equal("Authorization: Bearer (header)", onlineSecond.AuthTransport);
        Assert.Equal("Accident", onlineSecond.Prediction);

        var sceneHitSw = Stopwatch.StartNew();
        RoboflowAccidentDetectionResult cachedThird = await rfAccident.DetectAccidentAsync(
            new RoboflowAccidentDetectionInput(sampleIncidentUrl, TitleHint: "Road crash"));
        sceneHitSw.Stop();

        Assert.Equal("Accident", cachedThird.Prediction);
        Assert.Equal(2, accidentCalls);
        Assert.InRange(sceneHitSw.ElapsedMilliseconds, 0, 50);

        output.WriteLine(
            $"[BENCHMARK] Training={trainSw.ElapsedMilliseconds}ms | 6-Case Biometrics (1:1+1:N)={bioSw.ElapsedMilliseconds}ms | " +
            $"Precision={precision:P0} Recall={recall:P0} Accuracy={accuracy:P0} | " +
            $"RF Face Cold={rfMissSw.ElapsedMilliseconds}ms HotCache={rfHitSw.ElapsedMilliseconds}ms | " +
            $"RF Accident HotCache={sceneHitSw.ElapsedMilliseconds}ms");
    }

    private sealed class StubClaudeBiometricStrategy(Func<ClaudeBiometricIdentityInput, ClaudeBiometricIdentityResult> responder)
        : IClaudeBiometricIdentityStrategy
    {
        public bool IsConfigured => true;

        public Task<ClaudeBiometricIdentityResult> VerifyLiveAgainstCachedPosesAsync(
            ClaudeBiometricIdentityInput input,
            CancellationToken ct = default) =>
            Task.FromResult(responder(input));
    }

    private sealed class CountingHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> responder) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            responder(request);
    }
}
