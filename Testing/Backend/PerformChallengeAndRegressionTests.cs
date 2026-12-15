// [Layer: Testing/Backend]
// Responsibility: Wave 3 Perform-Challenge & Regression tests covering Biometric Encryption/Decryption & Layer 4 Cosine,
// 5-Min Timing Sync & Layer 3 / poseSamples support, Admin Investigation Status Strategy/Controller/Audit,
// Coordinate-to-Address Beacon Sync, XSS/Truncation Guards, Visibility Scope Isolation, and Manual-Only Responder Approval.
// Invariant: C# .NET 10, xUnit 2.9.3, universal lambda expressions (=>), real EF InMemory + Services + Controllers, zero emojis.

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
using Backend.Features.Services.Verification;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging.Abstractions;
using ResQTrack.Backend.Features.Services.Biometrics;
using ResQTrack.Backend.Features.Services.Standby;

namespace Backend.Tests;

public class PerformChallengeAndRegressionTests
{
    private const string TinyPngDataUrl =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

    private static AppDbContext CreateInMemoryDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"ResQTrack_Wave3_{Guid.NewGuid():N}")
            .Options);

    private static float[] CreateNormalized128DVector(int seed = 17)
    {
        var vec = new float[128];
        double sumSq = 0.0;
        for (int i = 0; i < 128; i++)
        {
            double val = Math.Sin((i + 1) * 0.37 + seed) + Math.Cos((i + 3) * 0.19 - seed * 0.5);
            vec[i] = (float)val;
            sumSq += val * val;
        }

        double norm = Math.Sqrt(sumSq);
        for (int i = 0; i < 128; i++)
        {
            vec[i] = (float)(vec[i] / norm);
        }

        return vec;
    }

    private static byte[] ToFloatBytes(float[] vector)
    {
        var bytes = new byte[vector.Length * sizeof(float)];
        Buffer.BlockCopy(vector, 0, bytes, 0, bytes.Length);
        return bytes;
    }

    private static async Task<User> SeedUserAsync(
        AppDbContext db,
        UserRole role,
        ResponderUnitType unit,
        string email,
        AccountStatus status = AccountStatus.Verified,
        string? fullName = null)
    {
        var (hash, salt) = ScryptPasswordHelper.HashPassword("StrongPass123!@#");
        var user = new User
        {
            Email = email,
            FullName = fullName ?? $"{role} Test User",
            DisplayName = fullName ?? $"{role} Test User",
            Role = role,
            Unit = unit,
            Status = status,
            FaceVerified = status == AccountStatus.Verified,
            PasswordHash = hash,
            PasswordSalt = salt
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static ReportService CreateReportService(
        AppDbContext db,
        IIncidentSceneAiAnalysisStrategy? visionStrategy = null,
        IIncidentAutoApprovalStrategy? autoApprovalStrategy = null,
        IIncidentClosureAiStrategy? closureAiStrategy = null) =>
        new(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            incidentVisionStrategy: visionStrategy,
            incidentAutoApprovalStrategy: autoApprovalStrategy,
            db: db,
            closureAiStrategy: closureAiStrategy);

    private static ReportsController CreateReportsController(
        ReportService reportService,
        AppDbContext db,
        string tempRoot,
        UserRole role,
        Guid userId,
        ResponderUnitType unit = ResponderUnitType.None,
        string? fullName = null)
    {
        var controller = new ReportsController(
            reportService,
            new TestWebHostEnvironment(tempRoot),
            new UserRepository(db));

        var httpContext = new DefaultHttpContext();
        httpContext.Items["UserRole"] = role;
        httpContext.Items["UserId"] = userId;
        httpContext.Items["UserUnit"] = unit;
        if (!string.IsNullOrWhiteSpace(fullName))
        {
            httpContext.Items["User"] = new User
            {
                Id = userId,
                Role = role,
                Unit = unit,
                FullName = fullName
            };
        }

        controller.ControllerContext = new ControllerContext { HttpContext = httpContext };
        return controller;
    }

    [Fact]
    public async Task BiometricEncryption_AndLayer4Cosine_DecryptsEncrypted128DTemplateAndPassesAllFiveLayers()
    {
        using var db = CreateInMemoryDbContext();
        User resident = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "bio.cosine@resqtrack.gov.ph");

        float[] enrolledVector = CreateNormalized128DVector(seed: 42);
        byte[] plainBytes = ToFloatBytes(enrolledVector);
        byte[] encryptedBytes = CaptureStorageHelper.EncryptBiometricTemplateBytes(plainBytes);

        // Must carry the AES-256-GCM "RQTE" header rather than raw plaintext floats
        Assert.True(encryptedBytes.Length > plainBytes.Length);
        Assert.Equal((byte)'R', encryptedBytes[0]);
        Assert.Equal((byte)'Q', encryptedBytes[1]);
        Assert.Equal((byte)'T', encryptedBytes[2]);
        Assert.Equal((byte)'E', encryptedBytes[3]);

        var enrollment = new BiometricEnrollment
        {
            UserId = resident.Id,
            EncryptedTemplateData = encryptedBytes,
            EnrollmentStatus = "ACTIVE",
            TrainingStatus = "READY",
            EnrolledAtUtc = DateTime.UtcNow.AddMinutes(-10),
            TrainingCompletedAtUtc = DateTime.UtcNow.AddMinutes(-5)
        };
        db.BiometricEnrollments.Add(enrollment);
        await db.SaveChangesAsync();

        // DescriptorVectorJson must decrypt back to the exact 128 floats (never AES-GCM header/ciphertext noise)
        string? decryptedJson = enrollment.DescriptorVectorJson;
        Assert.False(string.IsNullOrWhiteSpace(decryptedJson));
        float[]? roundTripped = JsonSerializer.Deserialize<float[]>(decryptedJson!);
        Assert.NotNull(roundTripped);
        Assert.Equal(128, roundTripped!.Length);
        for (int i = 0; i < 128; i++)
        {
            Assert.Equal(enrolledVector[i], roundTripped[i], precision: 5);
        }

        var strategy = new MultiLayerBiometricLoginStrategy(db);
        BiometricMultiLayerEvaluationResult eval = await strategy.ExecuteLayersAsync(new BiometricMultiLayerContext
        {
            Email = resident.Email,
            LiveDescriptorVector = enrolledVector,
            LivenessScore = 0.96,
            PortalOrigin = "ResponderCivilian"
        });

        Assert.True(eval.IsValidated, eval.FailureReason);
        Assert.Equal("SUCCESS_LOGIN", eval.ValidationVerdict);
        Assert.True(eval.CosineSimilarity >= 0.82, $"Expected cosine >= 0.82, actual {eval.CosineSimilarity:F4}");
        Assert.Equal(resident.Id, eval.MatchedUserId);
        Assert.Equal(5, eval.Layers.Count);
        Assert.All(eval.Layers, layer => Assert.True(layer.Passed, $"Layer {layer.LayerNumber} failed: {layer.Detail}"));
    }

    [Fact]
    public async Task BiometricTimingSync_Layer3AllowsElapsedLearning_RejectsFutureLearning_AndPromotesStatus()
    {
        using var db = CreateInMemoryDbContext();
        User elapsedUser = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "elapsed.bio@resqtrack.gov.ph");
        User pendingUser = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "pending.bio@resqtrack.gov.ph");

        float[] elapsedVec = CreateNormalized128DVector(seed: 101);
        float[] pendingVec = CreateNormalized128DVector(seed: 202);

        db.BiometricEnrollments.AddRange(
            new BiometricEnrollment
            {
                UserId = elapsedUser.Id,
                EncryptedTemplateData = CaptureStorageHelper.EncryptBiometricTemplateBytes(ToFloatBytes(elapsedVec)),
                EnrollmentStatus = "ACTIVE",
                TrainingStatus = "LEARNING",
                TrainingStartedAtUtc = DateTime.UtcNow.AddMinutes(-6),
                TrainingReadyTargetUtc = DateTime.UtcNow.AddSeconds(-2),
                TrainingNotes = "Queued for asynchronous multi-frame AI facial learning."
            },
            new BiometricEnrollment
            {
                UserId = pendingUser.Id,
                EncryptedTemplateData = CaptureStorageHelper.EncryptBiometricTemplateBytes(ToFloatBytes(pendingVec)),
                EnrollmentStatus = "ACTIVE",
                TrainingStatus = "LEARNING",
                TrainingStartedAtUtc = DateTime.UtcNow.AddMinutes(-2),
                TrainingReadyTargetUtc = DateTime.UtcNow.AddMinutes(3),
                TrainingNotes = "Queued for asynchronous multi-frame AI facial learning."
            });
        await db.SaveChangesAsync();

        var strategy = new MultiLayerBiometricLoginStrategy(db);

        // 1. Elapsed LEARNING enrollment passes Layer 3 immediately without waiting for background worker
        BiometricMultiLayerEvaluationResult elapsedEval = await strategy.ExecuteLayersAsync(new BiometricMultiLayerContext
        {
            Email = elapsedUser.Email,
            LiveDescriptorVector = elapsedVec,
            LivenessScore = 0.95,
            PortalOrigin = "ResponderCivilian"
        });

        Assert.True(elapsedEval.IsValidated, elapsedEval.FailureReason);
        Assert.Equal("SUCCESS_LOGIN", elapsedEval.ValidationVerdict);
        Assert.True(elapsedEval.Layers.Single(l => l.LayerNumber == 3).Passed);

        // 2. Non-elapsed LEARNING enrollment (+3 min remaining) is cleanly rejected at Layer 3
        BiometricMultiLayerEvaluationResult pendingEval = await strategy.ExecuteLayersAsync(new BiometricMultiLayerContext
        {
            Email = pendingUser.Email,
            LiveDescriptorVector = pendingVec,
            LivenessScore = 0.95,
            PortalOrigin = "ResponderCivilian"
        });

        Assert.False(pendingEval.IsValidated);
        Assert.Equal("INVALID", pendingEval.ValidationVerdict);
        BiometricLoginLayerResultDto pendingLayer3 = pendingEval.Layers.Single(l => l.LayerNumber == 3);
        Assert.Equal("DATABASE_TRAINED_KNOWLEDGE_LOOKUP", pendingLayer3.LayerCode);
        Assert.False(pendingLayer3.Passed);

        // 3. IdentityAiService.GetBiometricTrainingStatusAsync promotes elapsed usable LEARNING -> READY in DB
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>()).Build();
        var identityAiService = new IdentityAiService(
            new TestHttpClientFactory(),
            config,
            NullLogger<IdentityAiService>.Instance,
            db: db);

        BiometricTrainingStatusDto statusDto = await identityAiService.GetBiometricTrainingStatusAsync(elapsedUser.Email);

        Assert.True(statusDto.IsReady);
        Assert.True(statusDto.Ready);
        Assert.Equal("READY", statusDto.TrainingStatus);
        Assert.Equal("READY", statusDto.BiometricTrainingStatus);

        BiometricEnrollment persisted = await db.BiometricEnrollments
            .AsNoTracking()
            .FirstAsync(b => b.UserId == elapsedUser.Id);
        Assert.Equal("READY", persisted.TrainingStatus);
        Assert.NotNull(persisted.TrainingCompletedAtUtc);
    }

    [Fact]
    public void ClaudeCachedPoseIdentityStrategy_HasUsablePoseFrames_ParsesPoseSamplesArray()
    {
        string poseSamplesJson = JsonSerializer.Serialize(new
        {
            poseSamples = new[]
            {
                new { pose = "CENTER", frameDataUrl = TinyPngDataUrl }
            }
        });

        bool usable = ClaudeCachedPoseIdentityStrategy.HasUsablePoseFrames(poseSamplesJson);

        Assert.True(usable);
        Assert.False(ClaudeCachedPoseIdentityStrategy.HasUsablePoseFrames("{\"poseSamples\":[]}"));
    }

    [Fact]
    public async Task AuthController_BiometricLoginAsync_UnknownEmailReturns401WithLayer3Failed()
    {
        using var db = CreateInMemoryDbContext();
        var authService = new AuthService(
            new UserRepository(db),
            new SessionRepository(db),
            new AuditLogRepository(db),
            db: db);

        string tempRoot = Path.Combine(Path.GetTempPath(), $"resq_authctrl_{Guid.NewGuid():N}");
        var controller = new AuthController(authService, new TestWebHostEnvironment(tempRoot));
        controller.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() };

        IActionResult actionResult = await controller.BiometricLoginAsync(
            new BiometricLoginRequest(
                Email: "unknown.resident@resqtrack.gov.ph",
                LiveDescriptorVector: CreateNormalized128DVector(seed: 7),
                PortalOrigin: "ResponderCivilian",
                LivenessScore: 0.96),
            CancellationToken.None);

        ObjectResult objResult = Assert.IsType<ObjectResult>(actionResult);
        Assert.Equal(StatusCodes.Status401Unauthorized, objResult.StatusCode);

        BiometricLoginErrorResponse errorPayload = Assert.IsType<BiometricLoginErrorResponse>(objResult.Value);
        Assert.Equal("INVALID", errorPayload.ValidationVerdict);
        Assert.NotNull(errorPayload.ValidationLayers);
        Assert.NotEmpty(errorPayload.ValidationLayers!);

        BiometricLoginValidationLayerDto layer3 = Assert.Single(
            errorPayload.ValidationLayers!,
            l => l.LayerCode == "DATABASE_TRAINED_KNOWLEDGE_LOOKUP");
        Assert.False(layer3.Passed);
        Assert.Equal("FAILED", layer3.Status);
    }

    [Fact]
    public async Task ReportsController_UpdateInvestigationStatusAsync_EnforcesRbacAndValidatesEnum()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.inv@resqtrack.gov.ph");
        User responder = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.PNP, "pnp.inv@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.inv@resqtrack.gov.ph");

        var report = new Report
        {
            ReferenceCode = "RESQ-20261206-INV001",
            ReporterId = civilian.Id,
            ReporterName = civilian.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Highway Incident",
            Note = "Initial dispatch log",
            Category = IncidentCategory.VehicularAccident,
            Severity = IncidentSeverity.High,
            Status = ReportStatus.Verified,
            Latitude = 8.5140,
            Longitude = 123.2810,
            LocationLabel = "Katipunan Highway"
        };
        db.Reports.Add(report);
        await db.SaveChangesAsync();

        string tempRoot = Path.Combine(Path.GetTempPath(), $"resq_inv_rbac_{Guid.NewGuid():N}");
        ReportService service = CreateReportService(db);

        // Civilian -> 403 Forbidden
        ReportsController civController = CreateReportsController(service, db, tempRoot, UserRole.Civilian, civilian.Id);
        ObjectResult civResult = Assert.IsType<ObjectResult>(await civController.UpdateInvestigationStatusAsync(
            report.Id,
            new UpdateInvestigationStatusRequest(InvestigationStatus.ActiveCase, "Civilian attempt"),
            CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, civResult.StatusCode);

        // Responder -> 403 Forbidden
        ReportsController respController = CreateReportsController(service, db, tempRoot, UserRole.Responder, responder.Id, ResponderUnitType.PNP);
        ObjectResult respResult = Assert.IsType<ObjectResult>(await respController.UpdateInvestigationStatusAsync(
            report.Id,
            new UpdateInvestigationStatusRequest(InvestigationStatus.ActiveCase, "Responder attempt"),
            CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, respResult.StatusCode);

        // Admin + undefined enum (999) -> 400 BadRequest
        ReportsController adminController = CreateReportsController(service, db, tempRoot, UserRole.LDRRMO_Admin, admin.Id, ResponderUnitType.LDRRMO);
        BadRequestObjectResult badEnumResult = Assert.IsType<BadRequestObjectResult>(await adminController.UpdateInvestigationStatusAsync(
            report.Id,
            new UpdateInvestigationStatusRequest((InvestigationStatus)999, "Undefined status"),
            CancellationToken.None));
        Assert.Equal(StatusCodes.Status400BadRequest, badEnumResult.StatusCode);

        // Admin + valid enum -> 200 OK
        OkObjectResult okResult = Assert.IsType<OkObjectResult>(await adminController.UpdateInvestigationStatusAsync(
            report.Id,
            new UpdateInvestigationStatusRequest(InvestigationStatus.ActiveCase, "Admin escalation"),
            CancellationToken.None));
        Assert.Equal(StatusCodes.Status200OK, okResult.StatusCode);
    }

    [Fact]
    public async Task InvestigationStatus_AllThreeGroupsPersistCleanlyPreserveOperationalStatusAndWriteChainedAudit()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.grp@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.grp@resqtrack.gov.ph");

        var report = new Report
        {
            ReferenceCode = "RESQ-20261206-INVGRP",
            ReporterId = civilian.Id,
            ReporterName = civilian.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Municipal Junction Collision",
            Note = "Awaiting formal investigation tracking",
            Category = IncidentCategory.VehicularAccident,
            Severity = IncidentSeverity.Medium,
            Status = ReportStatus.InProgress,
            Latitude = 8.5142,
            Longitude = 123.2815,
            LocationLabel = "Katipunan Municipal Boulevard"
        };
        db.Reports.Add(report);
        await db.SaveChangesAsync();

        var strategy = new InvestigationStatusTransitionStrategy();
        var expectedGroups = new (InvestigationStatus Status, string Group, bool Terminal)[]
        {
            (InvestigationStatus.OngoingInvestigation, "Not Finished", false),
            (InvestigationStatus.OpenInvestigation, "Not Finished", false),
            (InvestigationStatus.PreliminaryInvestigation, "Not Finished", false),
            (InvestigationStatus.InactiveColdCase, "Not Finished", false),
            (InvestigationStatus.ActiveCase, "Under Investigation", false),
            (InvestigationStatus.PendingCase, "Under Investigation", false),
            (InvestigationStatus.ClosedCase, "Done", true),
            (InvestigationStatus.ResolvedCase, "Done", true),
            (InvestigationStatus.SolvedCleared, "Done", true),
            (InvestigationStatus.DismissedArchived, "Done", true)
        };

        ReportService service = CreateReportService(db);
        string previousAuditHash = new('0', 64);

        foreach (var (status, expectedGroup, expectedTerminal) in expectedGroups)
        {
            InvestigationStatusMetadata meta = strategy.Describe(status);
            Assert.Equal(expectedGroup, meta.CategoryGroup);
            Assert.Equal(expectedTerminal, meta.IsTerminalInvestigationState);

            var (success, notFound, error, updatedDto) = await service.UpdateInvestigationStatusAsync(
                report.Id,
                admin.Id,
                new UpdateInvestigationStatusRequest(status, $"Transition to {status}"),
                CancellationToken.None);

            Assert.True(success, error);
            Assert.False(notFound);
            Assert.NotNull(updatedDto);
            Assert.Equal(status, updatedDto!.InvestigationStatus);
            Assert.NotNull(updatedDto.InvestigationStatusUpdatedAt);
            Assert.Equal(ReportStatus.InProgress, updatedDto.Status);

            Report persistedReport = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report.Id);
            Assert.Equal(status, persistedReport.InvestigationStatus);
            Assert.Equal(ReportStatus.InProgress, persistedReport.Status);
            Assert.NotNull(persistedReport.InvestigationStatusUpdatedAt);

            AuditLog latestAudit = await db.AuditLogs
                .AsNoTracking()
                .OrderByDescending(a => a.Timestamp)
                .FirstAsync();
            Assert.Equal("REPORT_INVESTIGATION_STATUS_UPDATED", latestAudit.Action);
            Assert.Equal(previousAuditHash, latestAudit.PreviousHash);
            Assert.Contains($"NewStatus: {status}", latestAudit.Payload);
            Assert.Contains($"Group: {expectedGroup}", latestAudit.Payload);

            string recomputed = AuditHelper.ComputeChainedHash(
                latestAudit.PreviousHash,
                latestAudit.Timestamp,
                latestAudit.ActorUserId,
                latestAudit.Action,
                latestAudit.Payload);
            Assert.Equal(recomputed, latestAudit.CurrentHash);

            previousAuditHash = latestAudit.CurrentHash;
        }
    }

    [Fact]
    public async Task ReportService_RecordDistressBeaconAsync_UpdatesCoordinatesAndReplacesStaleLocationLabel()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.beacon@resqtrack.gov.ph");

        var report = new Report
        {
            ReferenceCode = "RESQ-20261206-BEACON",
            ReporterId = civilian.Id,
            ReporterName = civilian.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Live Distress Ping",
            Note = "Moving resident distress beacon",
            Category = IncidentCategory.MedicalEmergency,
            Severity = IncidentSeverity.Critical,
            Status = ReportStatus.Verified,
            Latitude = 8.4901,
            Longitude = 123.2602,
            LocationLabel = "New Tambo, Katipunan, Zamboanga del Norte"
        };
        db.Reports.Add(report);
        await db.SaveChangesAsync();

        ReportService service = CreateReportService(db);
        const string updatedAddress = "Katipunan Municipal Boulevard, Barangay Uno (Poblacion), Katipunan, Zamboanga del Norte";

        bool recorded = await service.RecordDistressBeaconAsync(
            report.Id,
            new DistressBeaconRequest(
                Latitude: 8.5142,
                Longitude: 123.2815,
                GpsAccuracyMeters: 4.5,
                Timestamp: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                LocationLabel: updatedAddress),
            CancellationToken.None);

        Assert.True(recorded);

        Report persisted = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report.Id);
        Assert.Equal(8.5142, persisted.Latitude, precision: 6);
        Assert.Equal(123.2815, persisted.Longitude, precision: 6);
        Assert.Equal(8.5142, persisted.CurrentLatitude!.Value, precision: 6);
        Assert.Equal(123.2815, persisted.CurrentLongitude!.Value, precision: 6);
        Assert.Equal(updatedAddress, persisted.LocationLabel);
        Assert.Equal(1, persisted.BeaconCount);
        Assert.NotNull(persisted.LastBeaconAt);
    }

    [Fact]
    public async Task AdversarialInputs_SanitizeAndTruncate_OnUpdateInvestigationStatusAndDistressBeacon()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.xss@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.xss@resqtrack.gov.ph");

        var report = new Report
        {
            ReferenceCode = "RESQ-20261206-XSS001",
            ReporterId = civilian.Id,
            ReporterName = civilian.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Sanitization Guard Check",
            Note = "Adversarial input test",
            Category = IncidentCategory.CrimeOrSecurity,
            Severity = IncidentSeverity.Medium,
            Status = ReportStatus.Reported,
            Latitude = 8.5100,
            Longitude = 123.2800,
            LocationLabel = "Barangay Dos, Katipunan"
        };
        db.Reports.Add(report);
        await db.SaveChangesAsync();

        ReportService service = CreateReportService(db);

        // 1. UpdateInvestigationStatusAsync with XSS script payload in AdminNote
        var (xssOk, _, xssErr, _) = await service.UpdateInvestigationStatusAsync(
            report.Id,
            admin.Id,
            new UpdateInvestigationStatusRequest(
                InvestigationStatus.PreliminaryInvestigation,
                "<script>alert('xss')</script>Verified field unit briefing"),
            CancellationToken.None);
        Assert.True(xssOk, xssErr);

        AuditLog xssAudit = await db.AuditLogs.AsNoTracking().OrderByDescending(a => a.Timestamp).FirstAsync();
        Assert.DoesNotContain("<script", xssAudit.Payload, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("alert('xss')", xssAudit.Payload, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("Verified field unit briefing", xssAudit.Payload);

        // 2. UpdateInvestigationStatusAsync with null and whitespace-only AdminNote
        var (nullOk, _, nullErr, _) = await service.UpdateInvestigationStatusAsync(
            report.Id,
            admin.Id,
            new UpdateInvestigationStatusRequest(InvestigationStatus.PendingCase, null),
            CancellationToken.None);
        Assert.True(nullOk, nullErr);

        var (emptyOk, _, emptyErr, _) = await service.UpdateInvestigationStatusAsync(
            report.Id,
            admin.Id,
            new UpdateInvestigationStatusRequest(InvestigationStatus.OpenInvestigation, "   "),
            CancellationToken.None);
        Assert.True(emptyOk, emptyErr);

        AuditLog emptyAudit = await db.AuditLogs.AsNoTracking().OrderByDescending(a => a.Timestamp).FirstAsync();
        Assert.Contains("Note: None", emptyAudit.Payload);

        // 3. RecordDistressBeaconAsync with XSS + multiline + >255 char LocationLabel
        string longAdversarialLabel = "<script>fetch('http://evil.local')</script>Katipunan\r\nBoulevard\t" + new string('Z', 320);
        bool beaconSaved = await service.RecordDistressBeaconAsync(
            report.Id,
            new DistressBeaconRequest(8.5150, 123.2820, LocationLabel: longAdversarialLabel),
            CancellationToken.None);
        Assert.True(beaconSaved);

        Report persisted = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report.Id);
        Assert.DoesNotContain("<script", persisted.LocationLabel, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("fetch(", persisted.LocationLabel, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\r", persisted.LocationLabel);
        Assert.DoesNotContain("\n", persisted.LocationLabel);
        Assert.DoesNotContain("\t", persisted.LocationLabel);
        Assert.True(persisted.LocationLabel.Length <= 255, $"Expected <= 255 chars, got {persisted.LocationLabel.Length}");
        Assert.StartsWith("Katipunan Boulevard", persisted.LocationLabel);
    }

    [Fact]
    public async Task ResponderVisibilityScope_EnforcesStrictAgencyIsolationAndCivilianAllRespondersRule()
    {
        using var db = CreateInMemoryDbContext();
        User reporterA = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "reporter.a@resqtrack.gov.ph");
        User reporterB = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "reporter.b@resqtrack.gov.ph");

        var rPnp = new Report
        {
            ReferenceCode = "RESQ-SCOPE-PNP",
            ReporterId = reporterA.Id,
            ReporterName = reporterA.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Sector Patrol Alert",
            Note = "Unusual disturbance",
            Category = IncidentCategory.CrimeOrSecurity,
            Severity = IncidentSeverity.Medium,
            Status = ReportStatus.Verified,
            VisibilityScope = ResponderVisibilityScope.PnpOnly,
            LocationLabel = "Barangay Uno"
        };
        var rMedic = new Report
        {
            ReferenceCode = "RESQ-SCOPE-MED",
            ReporterId = reporterA.Id,
            ReporterName = reporterA.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Clinic Assistance",
            Note = "Patient transport requested",
            Category = IncidentCategory.MedicalEmergency,
            Severity = IncidentSeverity.High,
            Status = ReportStatus.Verified,
            VisibilityScope = ResponderVisibilityScope.MedicOnly,
            LocationLabel = "Barangay Dos"
        };
        var rFire = new Report
        {
            ReferenceCode = "RESQ-SCOPE-FIRE",
            ReporterId = reporterA.Id,
            ReporterName = reporterA.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Brush Ignition",
            Note = "Containment required",
            Category = IncidentCategory.StructuralFire,
            Severity = IncidentSeverity.High,
            Status = ReportStatus.Verified,
            VisibilityScope = ResponderVisibilityScope.FireOnly,
            LocationLabel = "Barangay Tres"
        };
        var rPnpMedic = new Report
        {
            ReferenceCode = "RESQ-SCOPE-PM",
            ReporterId = reporterA.Id,
            ReporterName = reporterA.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Roadway Incident",
            Note = "Two-agency coordination",
            Category = IncidentCategory.VehicularAccident,
            Severity = IncidentSeverity.High,
            Status = ReportStatus.Verified,
            VisibilityScope = ResponderVisibilityScope.PnpAndMedic,
            LocationLabel = "Barangay Cuatro"
        };
        var rAll = new Report
        {
            ReferenceCode = "RESQ-SCOPE-ALL",
            ReporterId = reporterA.Id,
            ReporterName = reporterA.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Major Highway Pileup",
            Note = "All emergency units required",
            Category = IncidentCategory.VehicularAccident,
            Severity = IncidentSeverity.Critical,
            Status = ReportStatus.Verified,
            VisibilityScope = ResponderVisibilityScope.AllResponders,
            LocationLabel = "National Highway"
        };

        db.Reports.AddRange(rPnp, rMedic, rFire, rPnpMedic, rAll);
        await db.SaveChangesAsync();

        ReportService service = CreateReportService(db);

        List<Guid> pnpIds = (await service.GetScopedReportsForResponderAsync(ResponderUnitType.PNP)).Select(r => r.Id).ToList();
        Assert.Contains(rPnp.Id, pnpIds);
        Assert.Contains(rPnpMedic.Id, pnpIds);
        Assert.Contains(rAll.Id, pnpIds);
        Assert.DoesNotContain(rMedic.Id, pnpIds);
        Assert.DoesNotContain(rFire.Id, pnpIds);

        List<Guid> medicIds = (await service.GetScopedReportsForResponderAsync(ResponderUnitType.RHU)).Select(r => r.Id).ToList();
        Assert.Contains(rMedic.Id, medicIds);
        Assert.Contains(rPnpMedic.Id, medicIds);
        Assert.Contains(rAll.Id, medicIds);
        Assert.DoesNotContain(rPnp.Id, medicIds);
        Assert.DoesNotContain(rFire.Id, medicIds);

        List<Guid> fireIds = (await service.GetScopedReportsForResponderAsync(ResponderUnitType.FIRE)).Select(r => r.Id).ToList();
        Assert.Contains(rFire.Id, fireIds);
        Assert.Contains(rAll.Id, fireIds);
        Assert.DoesNotContain(rPnp.Id, fireIds);
        Assert.DoesNotContain(rMedic.Id, fireIds);
        Assert.DoesNotContain(rPnpMedic.Id, fireIds);

        Assert.Empty(await service.GetScopedReportsForResponderAsync(ResponderUnitType.None));

        // Unrelated civilian sees ONLY AllResponders public incidents (never another civilian's scoped reports)
        List<Guid> otherCivIds = (await service.GetReportsForCivilianAsync(reporterB.Id)).Select(r => r.Id).ToList();
        Assert.Single(otherCivIds);
        Assert.Equal(rAll.Id, otherCivIds[0]);

        // Original reporter sees all 5 of their own reports
        List<Guid> ownCivIds = (await service.GetReportsForCivilianAsync(reporterA.Id)).Select(r => r.Id).ToList();
        Assert.Equal(5, ownCivIds.Count);
    }

    [Fact]
    public async Task ResponderReportsAndClosures_RequireManualAdminApproval_NeverAutoApproved()
    {
        using var db = CreateInMemoryDbContext();
        User responder = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.PNP, "pnp.manual@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.manual@resqtrack.gov.ph");

        var onlineSceneVision = new AlwaysGenuineOnlineVisionStrategy();
        var autoApprovalStrategy = new ClaudeIncidentAutoApprovalStrategy();
        var alwaysApproveClosureAi = new AlwaysAutoApproveClosureAiStrategy();

        ReportService service = CreateReportService(
            db,
            visionStrategy: onlineSceneVision,
            autoApprovalStrategy: autoApprovalStrategy,
            closureAiStrategy: alwaysApproveClosureAi);

        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_resp_manual_{Guid.NewGuid():N}");
        try
        {
            // 1. Responder-submitted report must NEVER be auto-approved even with online genuine AI vision
            ReportResponse created = await service.CreateReportAsync(
                responder.Id,
                new CreateReportRequest(
                    Title: "Highway Collision Field Report",
                    Note: "Filed directly by responding PNP patrol",
                    Category: IncidentCategory.VehicularAccident,
                    Severity: IncidentSeverity.High,
                    Latitude: 8.5142,
                    Longitude: 123.2815,
                    GpsAccuracyMeters: 4.0,
                    IsHardwareGeolocated: true,
                    IsBlurry: false,
                    RequiresManualVerification: false,
                    LocationLabel: "Katipunan Boulevard",
                    ImageDataUrl: TinyPngDataUrl),
                tempDir);

            Assert.Equal(ReportStatus.Reported, created.Status);
            Assert.True(created.RequiresManualVerification);
            Assert.False(created.AiAutoApproved);
            Assert.Equal("AWAITING_ADMIN_MANUAL_APPROVAL", created.AiVerificationStatus);

            // 2. Triggering AutoApprovePendingReportWithAiAsync on a responder report must fail closed
            AiAutoApproveReportResult autoApproveAttempt = await service.AutoApprovePendingReportWithAiAsync(
                created.Id,
                admin.Id,
                CancellationToken.None);

            Assert.False(autoApproveAttempt.AutoApproved);
            Assert.Equal(ReportStatus.Reported, autoApproveAttempt.Status);
            Assert.Equal("ADMIN_MANUAL_APPROVAL_REQUIRED", autoApproveAttempt.AiVerificationStatus);

            // 3. Responder-submitted closure evidence must NEVER auto-resolve even with TriggerAiAutoApprove=true
            var (closureOk, _, _, closureErr, closureResult) = await service.SubmitClosureEvidenceAsync(
                created.Id,
                new SubmitClosureEvidenceRequest(
                    ImageDataUrl: TinyPngDataUrl,
                    Notes: "Scene cleared by patrol unit",
                    RequestedOutcome: "Resolved",
                    TriggerAiAutoApprove: true),
                responder.Id,
                UserRole.Responder,
                ResponderUnitType.PNP,
                responder.FullName,
                tempDir,
                CancellationToken.None);

            Assert.True(closureOk, closureErr);
            Assert.NotNull(closureResult);
            Assert.False(closureResult!.AutoApproved);
            Assert.Equal(ReportStatus.InProgress, closureResult.ReportStatus);
            Assert.Equal("AWAITING_ADMIN_MANUAL_APPROVAL", closureResult.ApprovalMode);
            Assert.True(closureResult.Report.RequiresManualVerification);

            // 4. Only LDRRMO_Admin manual approval transitions closure to Resolved
            var (approveOk, _, approveForbidden, approveErr, approveResult) = await service.ApproveClosureAsync(
                created.Id,
                new ApproveClosureRequest(UseAi: false, TargetStatus: ReportStatus.Resolved, AdminNote: "Verified by LDRRMO Command"),
                admin.Id,
                UserRole.LDRRMO_Admin,
                admin.FullName,
                CancellationToken.None);

            Assert.True(approveOk, approveErr);
            Assert.False(approveForbidden);
            Assert.NotNull(approveResult);
            Assert.Equal(ReportStatus.Resolved, approveResult!.ReportStatus);
            Assert.Equal("ADMIN_MANUAL_APPROVED_CLOSURE", approveResult.ApprovalMode);
            Assert.False(approveResult.Report.RequiresManualVerification);
        }
        finally
        {
            if (Directory.Exists(tempDir))
            {
                Directory.Delete(tempDir, recursive: true);
            }
        }
    }

    private static TriageService CreateTriageService(AppDbContext db) =>
        new(
            new ReportRepository(db),
            new DutyUnitRepository(db),
            new IncidentFixtureRepository(db),
            new AuditLogRepository(db),
            new UserRepository(db),
            alertRepo: new AlertRepository(db),
            db: db);

    private static IncidentsController CreateIncidentsController(
        TriageService triageService,
        ReportService reportService,
        UserRole role,
        Guid userId,
        ResponderUnitType unit = ResponderUnitType.None)
    {
        var controller = new IncidentsController(triageService, reportService);
        var httpContext = new DefaultHttpContext();
        httpContext.Items["UserRole"] = role;
        httpContext.Items["UserId"] = userId;
        httpContext.Items["UserUnit"] = unit;
        controller.ControllerContext = new ControllerContext { HttpContext = httpContext };
        return controller;
    }

    private static StandbyAiController CreateStandbyAiController(
        AppDbContext db,
        UserRole role,
        Guid userId)
    {
        IConfiguration config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Claude:StandbyAutoDispatchRespondersEnabled"] = "true"
            })
            .Build();
        var controller = new StandbyAiController(
            config,
            new ClaudeAutoApproveGovIdStrategy(db, config),
            new ClaudeAutoDispatchResponderStrategy(db));
        var httpContext = new DefaultHttpContext();
        httpContext.Items["UserRole"] = role;
        httpContext.Items["UserId"] = userId;
        controller.ControllerContext = new ControllerContext { HttpContext = httpContext };
        return controller;
    }

    private static async Task<DutyUnit> SeedDutyUnitAsync(
        AppDbContext db,
        string unitCode,
        string unitName,
        ResponderUnitType agency,
        DutyStatus status = DutyStatus.OnDuty,
        double lat = 8.5140,
        double lng = 123.2850)
    {
        var unit = new DutyUnit
        {
            UnitCode = unitCode,
            UnitName = unitName,
            Agency = agency,
            CommanderName = $"{unitCode} Commander",
            Status = status,
            BaseLatitude = lat,
            BaseLongitude = lng
        };
        db.DutyUnits.Add(unit);
        await db.SaveChangesAsync();
        return unit;
    }

    private static async Task<Report> SeedVerifiedReportAsync(
        AppDbContext db,
        User reporter,
        string referenceCode,
        string? recommendedAgencyUnit = null)
    {
        var report = new Report
        {
            ReferenceCode = referenceCode,
            ReporterId = reporter.Id,
            ReporterName = reporter.FullName,
            ReporterRole = UserRole.Civilian,
            Title = $"Incident {referenceCode}",
            Note = "Multi-unit dispatch verification report",
            Category = IncidentCategory.VehicularAccident,
            Severity = IncidentSeverity.High,
            Status = ReportStatus.Verified,
            VerifiedAt = DateTime.UtcNow,
            Latitude = 8.5142,
            Longitude = 123.2855,
            LocationLabel = "Katipunan National Highway",
            RecommendedAgencyUnit = recommendedAgencyUnit
        };
        db.Reports.Add(report);
        await db.SaveChangesAsync();
        return report;
    }

    [Fact]
    public async Task ClaudeAutoDispatch_TwoPnpAndTwoMedics_CreatesFourDistinctDispatchRecords_AndHydratesDispatchedUnits()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.multi4@resqtrack.gov.ph");
        DutyUnit pnp1 = await SeedDutyUnitAsync(db, "PNP-ALPHA-1", "PNP Patrol Alpha 1", ResponderUnitType.PNP, DutyStatus.OnDuty, 8.5141, 123.2851);
        DutyUnit pnp2 = await SeedDutyUnitAsync(db, "PNP-BRAVO-2", "PNP Patrol Bravo 2", ResponderUnitType.PNP, DutyStatus.OnDuty, 8.5145, 123.2854);
        DutyUnit rhu1 = await SeedDutyUnitAsync(db, "RHU-MED-1", "RHU Ambulance 1", ResponderUnitType.RHU, DutyStatus.OnDuty, 8.5143, 123.2852);
        DutyUnit rhu2 = await SeedDutyUnitAsync(db, "RHU-MED-2", "RHU Ambulance 2", ResponderUnitType.RHU, DutyStatus.OnDuty, 8.5147, 123.2858);
        Report report = await SeedVerifiedReportAsync(db, civilian, "RESQ-AUTO-4UNITS");

        var strategy = new ClaudeAutoDispatchResponderStrategy(db);
        StandbyAutoDispatchResult dispatchResult = await strategy.SelectAndDispatchOptimalUnitAsync(
            new StandbyAutoDispatchRequest(
                IncidentId: 1,
                IncidentLat: report.Latitude,
                IncidentLng: report.Longitude,
                IncidentType: report.Category.ToString(),
                Severity: report.Severity.ToString(),
                ApplyDispatch: true,
                TargetReportId: report.Id,
                RequestedUnitIds: [pnp1.Id, pnp2.Id, rhu1.Id, rhu2.Id]),
            CancellationToken.None);

        Assert.True(dispatchResult.Success);
        Assert.NotNull(dispatchResult.DispatchedUnits);
        Assert.Equal(4, dispatchResult.DispatchedUnits!.Count);

        List<DispatchRequestRecord> activeDispatches = (await db.DispatchRequests
            .AsNoTracking()
            .Where(d => d.IncidentId == report.Id && d.AllocatedUnitId != null)
            .ToListAsync())
            .Where(d => !DispatchAllocationHelper.IsTerminalDispatchStatus(d.Status))
            .ToList();

        Assert.Equal(4, activeDispatches.Count);
        Guid[] expectedUnitIds = [pnp1.Id, pnp2.Id, rhu1.Id, rhu2.Id];
        List<Guid> distinctAllocatedUnitIds = activeDispatches.Select(d => d.AllocatedUnitId!.Value).Distinct().ToList();
        Assert.Equal(4, distinctAllocatedUnitIds.Count);
        Assert.All(expectedUnitIds, id => Assert.Contains(id, distinctAllocatedUnitIds));

        List<DutyUnit> persistedUnits = await db.DutyUnits
            .AsNoTracking()
            .Where(u => expectedUnitIds.Contains(u.Id))
            .ToListAsync();
        Assert.Equal(4, persistedUnits.Count);
        Assert.All(persistedUnits, u => Assert.Equal(DutyStatus.Dispatched, u.Status));

        Report persistedReport = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report.Id);
        Assert.Equal(ResponderVisibilityScope.PnpAndMedic, persistedReport.VisibilityScope);
        Assert.Equal(ReportStatus.Allocated, persistedReport.Status);

        ReportService reportService = CreateReportService(db);
        List<ReportResponse> allReports = await reportService.GetAllReportsAsync(CancellationToken.None);
        ReportResponse hydratedReport = Assert.Single(allReports, r => r.Id == report.Id);
        Assert.NotNull(hydratedReport.DispatchedUnits);
        Assert.Equal(4, hydratedReport.DispatchedUnits!.Count);

        List<DispatchedUnitSummaryDto> dispatchedUnits = await reportService.GetDispatchedUnitsAsync(report.Id, CancellationToken.None);
        Assert.Equal(4, dispatchedUnits.Count);
        Assert.Equal(4, dispatchedUnits.Select(u => u.UnitId).Distinct().Count());
    }

    [Fact]
    public async Task ModifyDeployAsync_ReducesTwoPnpAndTwoMedics_ToOnePnpAndOneMedic_ReleasesCancelledAndReanchorsPrimary()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.mod4to2@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.mod4to2@resqtrack.gov.ph");
        DutyUnit pnp1 = await SeedDutyUnitAsync(db, "PNP-MOD-1", "PNP Unit 1", ResponderUnitType.PNP);
        DutyUnit pnp2 = await SeedDutyUnitAsync(db, "PNP-MOD-2", "PNP Unit 2", ResponderUnitType.PNP);
        DutyUnit rhu1 = await SeedDutyUnitAsync(db, "RHU-MOD-1", "RHU Unit 1", ResponderUnitType.RHU);
        DutyUnit rhu2 = await SeedDutyUnitAsync(db, "RHU-MOD-2", "RHU Unit 2", ResponderUnitType.RHU);
        Report report = await SeedVerifiedReportAsync(db, civilian, "RESQ-MOD-4TO2");

        TriageService triageService = CreateTriageService(db);
        var (allocOk, allocErr) = await triageService.AllocateUnitsAsync(
            report.Id,
            admin.Id,
            [pnp1.Id, pnp2.Id, rhu1.Id, rhu2.Id],
            append: true,
            CancellationToken.None);
        Assert.True(allocOk, allocErr);

        Report allocatedBefore = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report.Id);
        Assert.Equal(pnp1.Id, allocatedBefore.AllocatedUnitId);

        var (success, notFound, error, result) = await triageService.ModifyDeployAsync(
            report.Id,
            admin.Id,
            new ModifyDeployRequest(
                CancelUnitIds: [pnp1.Id, rhu1.Id],
                Reason: "Reassigning 1 PNP and 1 Medic to secondary sector"),
            CancellationToken.None);

        Assert.True(success, error);
        Assert.False(notFound);
        Assert.NotNull(result);
        Assert.True(result!.Success);
        Assert.Equal(2, result.ActiveDispatchedUnits.Count);
        Assert.Contains(pnp2.Id, result.ActiveDispatchedUnits.Select(u => u.UnitId));
        Assert.Contains(rhu2.Id, result.ActiveDispatchedUnits.Select(u => u.UnitId));
        Assert.Contains(pnp1.Id, result.ReleasedToOnDutyUnitIds);
        Assert.Contains(rhu1.Id, result.ReleasedToOnDutyUnitIds);

        DutyUnit persistedPnp1 = await db.DutyUnits.AsNoTracking().FirstAsync(u => u.Id == pnp1.Id);
        DutyUnit persistedRhu1 = await db.DutyUnits.AsNoTracking().FirstAsync(u => u.Id == rhu1.Id);
        DutyUnit persistedPnp2 = await db.DutyUnits.AsNoTracking().FirstAsync(u => u.Id == pnp2.Id);
        DutyUnit persistedRhu2 = await db.DutyUnits.AsNoTracking().FirstAsync(u => u.Id == rhu2.Id);
        Assert.Equal(DutyStatus.OnDuty, persistedPnp1.Status);
        Assert.Equal(DutyStatus.OnDuty, persistedRhu1.Status);
        Assert.Equal(DutyStatus.Dispatched, persistedPnp2.Status);
        Assert.Equal(DutyStatus.Dispatched, persistedRhu2.Status);

        Report persistedReport = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report.Id);
        Assert.NotNull(persistedReport.AllocatedUnitId);
        Assert.NotEqual(pnp1.Id, persistedReport.AllocatedUnitId!.Value);
        Assert.Contains(persistedReport.AllocatedUnitId.Value, new[] { pnp2.Id, rhu2.Id });
        Assert.Equal(ReportStatus.Allocated, persistedReport.Status);
        Assert.Equal(ResponderVisibilityScope.PnpAndMedic, persistedReport.VisibilityScope);

        bool hasDeployModifiedAudit = await db.AuditLogs
            .AsNoTracking()
            .AnyAsync(a => a.Action == "DEPLOY_MODIFIED" && a.Payload.Contains(report.Id.ToString()));
        Assert.True(hasDeployModifiedAudit);
    }

    [Fact]
    public async Task ModifyDeployAsync_CancelsAllRemainingUnits_RespectsCrossIncidentOccupancy_AndUpdatesAgencyVisibility()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.cancelall@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.cancelall@resqtrack.gov.ph");
        DutyUnit pnp1 = await SeedDutyUnitAsync(db, "PNP-CASE-1", "PNP Case Unit", ResponderUnitType.PNP);
        DutyUnit rhu1 = await SeedDutyUnitAsync(db, "RHU-CASE-1", "RHU Shared Unit", ResponderUnitType.RHU);
        DutyUnit pnpSolo = await SeedDutyUnitAsync(db, "PNP-SOLO-2", "PNP Solo Unit", ResponderUnitType.PNP);

        Report report1 = await SeedVerifiedReportAsync(db, civilian, "RESQ-CASE-R1", "Joint Dispatch: Medic (RHU) + PNP / Traffic");
        Report report2 = await SeedVerifiedReportAsync(db, civilian, "RESQ-CASE-R2");
        Report report3 = await SeedVerifiedReportAsync(db, civilian, "RESQ-CASE-R3", "PNP / Traffic");

        TriageService triageService = CreateTriageService(db);
        Assert.True((await triageService.AllocateUnitsAsync(report1.Id, admin.Id, [pnp1.Id, rhu1.Id], append: true)).Success);
        Assert.True((await triageService.AllocateUnitAsync(report2.Id, admin.Id, rhu1.Id)).Success);
        Assert.True((await triageService.AllocateUnitAsync(report3.Id, admin.Id, pnpSolo.Id)).Success);

        // Case A: Cancelling only PNP when PNP+Medic are deployed shrinks VisibilityScope to MedicOnly and clears "PNP" from RecommendedAgencyUnit
        var (caseAOk, _, caseAErr, caseAResult) = await triageService.ModifyDeployAsync(
            report1.Id,
            admin.Id,
            new ModifyDeployRequest(CancelUnitIds: [pnp1.Id], Reason: "PNP stood down; medic remains"),
            CancellationToken.None);

        Assert.True(caseAOk, caseAErr);
        Assert.NotNull(caseAResult);
        Report afterCaseA = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report1.Id);
        Assert.Equal(ResponderVisibilityScope.MedicOnly, afterCaseA.VisibilityScope);
        Assert.DoesNotContain("PNP", afterCaseA.RecommendedAgencyUnit ?? string.Empty, StringComparison.OrdinalIgnoreCase);
        Assert.Equal(DutyStatus.OnDuty, (await db.DutyUnits.AsNoTracking().FirstAsync(u => u.Id == pnp1.Id)).Status);

        // Case B1: Cancelling rhu1 on report1 while rhu1 is still actively deployed on report2 leaves DutyStatus.Dispatched
        var (caseB1Ok, _, caseB1Err, caseB1Result) = await triageService.ModifyDeployAsync(
            report1.Id,
            admin.Id,
            new ModifyDeployRequest(CancelUnitIds: [rhu1.Id], Reason: "Cancel report1 deployment while rhu1 remains on report2"),
            CancellationToken.None);

        Assert.True(caseB1Ok, caseB1Err);
        Assert.NotNull(caseB1Result);
        Assert.Empty(caseB1Result!.ActiveDispatchedUnits);
        Assert.DoesNotContain(rhu1.Id, caseB1Result.ReleasedToOnDutyUnitIds);
        Assert.Equal(DutyStatus.Dispatched, (await db.DutyUnits.AsNoTracking().FirstAsync(u => u.Id == rhu1.Id)).Status);

        Report report1AfterClear = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report1.Id);
        Assert.Null(report1AfterClear.AllocatedUnitId);
        Assert.Equal(ReportStatus.Verified, report1AfterClear.Status);
        Assert.Equal(ResponderVisibilityScope.UnassignedOrAdminOnly, report1AfterClear.VisibilityScope);

        // Case B2: Cancelling an unoccupied last unit releases it to DutyStatus.OnDuty and resets report state
        var (caseB2Ok, _, caseB2Err, caseB2Result) = await triageService.ModifyDeployAsync(
            report3.Id,
            admin.Id,
            new ModifyDeployRequest(CancelUnitIds: [pnpSolo.Id], Reason: "All units recalled"),
            CancellationToken.None);

        Assert.True(caseB2Ok, caseB2Err);
        Assert.NotNull(caseB2Result);
        Assert.Empty(caseB2Result!.ActiveDispatchedUnits);
        Assert.Contains(pnpSolo.Id, caseB2Result.ReleasedToOnDutyUnitIds);
        Assert.Equal(DutyStatus.OnDuty, (await db.DutyUnits.AsNoTracking().FirstAsync(u => u.Id == pnpSolo.Id)).Status);

        Report report3AfterClear = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report3.Id);
        Assert.Null(report3AfterClear.AllocatedUnitId);
        Assert.Equal(ReportStatus.Verified, report3AfterClear.Status);
        Assert.Equal(ResponderVisibilityScope.UnassignedOrAdminOnly, report3AfterClear.VisibilityScope);
    }

    [Fact]
    public async Task ModifyDeploy_And_StandbyAutoDispatch_EnforceAdminOnlyRbac()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.rbac@resqtrack.gov.ph");
        User responder = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.PNP, "pnp.rbac@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.rbac@resqtrack.gov.ph");
        DutyUnit pnp1 = await SeedDutyUnitAsync(db, "PNP-RBAC-1", "PNP RBAC Patrol", ResponderUnitType.PNP);
        Report report = await SeedVerifiedReportAsync(db, civilian, "RESQ-RBAC-DEPLOY");

        TriageService triageService = CreateTriageService(db);
        ReportService reportService = CreateReportService(db);
        var modifyRequest = new ModifyDeployRequest(AddUnitIds: [pnp1.Id], Reason: "RBAC check");

        IncidentsController civIncidents = CreateIncidentsController(triageService, reportService, UserRole.Civilian, civilian.Id);
        ObjectResult civModifyResult = Assert.IsType<ObjectResult>(
            await civIncidents.ModifyDeployAsync(report.Id, modifyRequest, CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, civModifyResult.StatusCode);

        IncidentsController respIncidents = CreateIncidentsController(triageService, reportService, UserRole.Responder, responder.Id, ResponderUnitType.PNP);
        ObjectResult respModifyResult = Assert.IsType<ObjectResult>(
            await respIncidents.ModifyDeployAsync(report.Id, modifyRequest, CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, respModifyResult.StatusCode);

        IncidentsController adminIncidents = CreateIncidentsController(triageService, reportService, UserRole.LDRRMO_Admin, admin.Id, ResponderUnitType.LDRRMO);
        OkObjectResult adminModifyResult = Assert.IsType<OkObjectResult>(
            await adminIncidents.ModifyDeployAsync(report.Id, modifyRequest, CancellationToken.None));
        Assert.Equal(StatusCodes.Status200OK, adminModifyResult.StatusCode);

        StandbyAiController civStandby = CreateStandbyAiController(db, UserRole.Civilian, civilian.Id);
        ObjectResult civAutoDispatchResult = Assert.IsType<ObjectResult>(
            await civStandby.AutoDispatchResponderAsync(
                new StandbyAutoDispatchRequest(
                    IncidentId: 1,
                    IncidentLat: report.Latitude,
                    IncidentLng: report.Longitude,
                    IncidentType: report.Category.ToString(),
                    Severity: report.Severity.ToString(),
                    ApplyDispatch: true,
                    TargetReportId: report.Id),
                CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, civAutoDispatchResult.StatusCode);
    }

    [Fact]
    public void OpenLocationCodeHelper_EncodesDecodesShortensAndRecoversOfficialVectors_WithExactCoordinateMatch()
    {
        // 1. Katipunan reference center
        const double katipunanLat = 8.5147;
        const double katipunanLng = 123.2842;
        string katipunanFull = OpenLocationCodeHelper.Encode(katipunanLat, katipunanLng);
        Assert.Equal("6QW5G77M+VMP", katipunanFull);
        Assert.Equal("G77M+VMP", OpenLocationCodeHelper.Shorten(katipunanFull, katipunanLat, katipunanLng));
        Assert.Equal("6QW5G77M+VMP", OpenLocationCodeHelper.RecoverNearest("G77M+VMP", katipunanLat, katipunanLng));
        Assert.True(OpenLocationCodeHelper.MatchesCoordinates(katipunanFull, katipunanLat, katipunanLng));
        Assert.True(OpenLocationCodeHelper.MatchesCoordinates("G77M+VMP", katipunanLat, katipunanLng, katipunanLat, katipunanLng));
        Assert.False(OpenLocationCodeHelper.MatchesCoordinates(katipunanFull, 8.5247, katipunanLng));

        // 2. Poblacion sample coordinates + strict area containment
        const double poblacionLat = 8.510451;
        const double poblacionLng = 123.279993;
        string poblacionFull = OpenLocationCodeHelper.Encode(poblacionLat, poblacionLng);
        Assert.Equal("6QW5G76H+5XQ", poblacionFull);
        Assert.Equal("G76H+5XQ", OpenLocationCodeHelper.Shorten(poblacionFull, katipunanLat, katipunanLng));
        PlusCodeArea poblacionArea = OpenLocationCodeHelper.Decode(poblacionFull);
        Assert.Equal(11, poblacionArea.CodeLength);
        Assert.True(
            poblacionArea.SouthLatitude <= poblacionLat && poblacionLat < poblacionArea.NorthLatitude,
            $"Expected latitude {poblacionLat} in [{poblacionArea.SouthLatitude}, {poblacionArea.NorthLatitude}).");
        Assert.True(
            poblacionArea.WestLongitude <= poblacionLng && poblacionLng < poblacionArea.EastLongitude,
            $"Expected longitude {poblacionLng} in [{poblacionArea.WestLongitude}, {poblacionArea.EastLongitude}).");

        // 3. Global official OLC reference vectors & boundary conditions
        Assert.Equal("8FVC9G8F+6XQ", OpenLocationCodeHelper.Encode(47.365590, 8.524997)); // Zurich
        string dublinFull = OpenLocationCodeHelper.Encode(53.339688, -6.236688); // Dublin
        Assert.Equal("9C5M8QQ7+V8F", dublinFull);
        Assert.Equal("9C5M8QQ7+V8F", OpenLocationCodeHelper.Shorten(dublinFull, katipunanLat, katipunanLng));
        Assert.Equal("CFX2X2X2+X2R", OpenLocationCodeHelper.Encode(90.0, 0.0)); // North Pole
        Assert.Equal(
            OpenLocationCodeHelper.Encode(0.0, 180.0),
            OpenLocationCodeHelper.Encode(0.0, -180.0)); // Antimeridian wrap

        // 4. FormatWithPlusCode formatting & idempotency
        const string baseBarangayLabel = "Barangay Uno (Poblacion), Katipunan, Zamboanga del Norte";
        string formatted = OpenLocationCodeHelper.FormatWithPlusCode(poblacionLat, poblacionLng, baseBarangayLabel);
        Assert.Equal($"G76H+5XQ, {baseBarangayLabel}", formatted);
        Assert.Equal(formatted, OpenLocationCodeHelper.FormatWithPlusCode(poblacionLat, poblacionLng, formatted));
    }

    [Fact]
    public async Task PlusCodeLabels_PreservePlusSignAcrossSanitizerCreateReportBeaconAndBlankDispatchFallback()
    {
        // 1. InputSanitizer preserves '+' verbatim
        const string expectedCleanLabel = "G76H+5XQ, Barangay Uno (Poblacion), Katipunan, Zamboanga del Norte";
        Assert.Equal(expectedCleanLabel, InputSanitizer.Sanitize(expectedCleanLabel));

        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.pluscode@resqtrack.gov.ph");
        ReportService reportService = CreateReportService(db);

        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_pluscode_{Guid.NewGuid():N}");
        try
        {
            // 2. ReportService.CreateReportAsync preserves '+' even with <script> / CRLF injection attempts
            const string createInjectionLabel =
                "<script>alert('xss')</script>G76H+5XQ, Barangay Uno (Poblacion)\r\nKatipunan, Zamboanga del Norte";
            ReportResponse created = await reportService.CreateReportAsync(
                civilian.Id,
                new CreateReportRequest(
                    Title: "Plus Code Sanitization Incident",
                    Note: "Verifying Plus Code preservation on create",
                    Category: IncidentCategory.MedicalEmergency,
                    Severity: IncidentSeverity.High,
                    Latitude: 8.510451,
                    Longitude: 123.279993,
                    GpsAccuracyMeters: 5.0,
                    IsHardwareGeolocated: true,
                    IsBlurry: false,
                    RequiresManualVerification: false,
                    LocationLabel: createInjectionLabel,
                    ImageDataUrl: TinyPngDataUrl),
                tempDir);

            Assert.DoesNotContain("<script", created.LocationLabel, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("G76H+5XQ", created.LocationLabel, StringComparison.Ordinal);

            // 3. ReportService.RecordDistressBeaconAsync preserves '+' and collapses CRLF without stripping '+'
            const string beaconInjectionLabel =
                "<script>fetch('http://evil.local')</script>G77M+VMP, Katipunan Municipal Hall\r\nZamboanga del Norte";
            bool beaconSaved = await reportService.RecordDistressBeaconAsync(
                created.Id,
                new DistressBeaconRequest(
                    Latitude: 8.5147,
                    Longitude: 123.2842,
                    GpsAccuracyMeters: 4.0,
                    Timestamp: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    LocationLabel: beaconInjectionLabel),
                CancellationToken.None);

            Assert.True(beaconSaved);
            Report persistedReport = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == created.Id);
            Assert.DoesNotContain("<script", persistedReport.LocationLabel, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("\r", persistedReport.LocationLabel, StringComparison.Ordinal);
            Assert.DoesNotContain("\n", persistedReport.LocationLabel, StringComparison.Ordinal);
            Assert.Equal("G77M+VMP, Katipunan Municipal Hall Zamboanga del Norte", persistedReport.LocationLabel);

            // 4. DispatchRequestService.CreateAsync falls back to coordinate-matched Plus Code when LocationLabel is null or blank
            var dispatchService = new DispatchRequestService(
                db,
                new AuditLogRepository(db),
                new UserRepository(db),
                new ReportRepository(db),
                new DutyUnitRepository(db));

            const string expectedFallbackLabel = "G76H+5XQ, Katipunan, Zamboanga del Norte (7109)";
            DispatchRequestResponse nullFallback = await dispatchService.CreateAsync(
                new CreateDispatchRequest(
                    Direction: "MEDIC_REQUEST",
                    TargetUnit: "LDRRMO",
                    OriginUnit: "RHU",
                    Title: "Blank Location Dispatch Fallback (Null)",
                    Severity: "High",
                    LocationLabel: null,
                    Latitude: 8.510451,
                    Longitude: 123.279993),
                civilian.Id,
                civilian.FullName,
                "127.0.0.1",
                CancellationToken.None);

            DispatchRequestResponse blankFallback = await dispatchService.CreateAsync(
                new CreateDispatchRequest(
                    Direction: "MEDIC_REQUEST",
                    TargetUnit: "LDRRMO",
                    OriginUnit: "RHU",
                    Title: "Blank Location Dispatch Fallback (Whitespace)",
                    Severity: "High",
                    LocationLabel: "   ",
                    Latitude: 8.510451,
                    Longitude: 123.279993),
                civilian.Id,
                civilian.FullName,
                "127.0.0.1",
                CancellationToken.None);

            Assert.Equal(expectedFallbackLabel, nullFallback.LocationLabel);
            Assert.Equal(expectedFallbackLabel, blankFallback.LocationLabel);
            Assert.True(OpenLocationCodeHelper.MatchesCoordinates(
                nullFallback.LocationLabel,
                8.510451,
                123.279993,
                OpenLocationCodeHelper.KatipunanReferenceLatitude,
                OpenLocationCodeHelper.KatipunanReferenceLongitude));

            DispatchRequestRecord persistedDispatch = await db.DispatchRequests
                .AsNoTracking()
                .FirstAsync(d => d.Id == nullFallback.Id);
            Assert.Equal(expectedFallbackLabel, persistedDispatch.LocationLabel);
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
    public async Task ReportRepository_GetVisibleToResponderAsync_IncludesMultiUnitDeployedIncidentsAndExcludesWarningRecords()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.vis@resqtrack.gov.ph");
        DutyUnit pnpUnit = await SeedDutyUnitAsync(db, "PNP-01", "PNP Patrol Unit 1", ResponderUnitType.PNP);
        DutyUnit rhuUnit = await SeedDutyUnitAsync(db, "RHU-01", "RHU Ambulance Unit 1", ResponderUnitType.RHU);

        var deployedReport = new Report
        {
            ReferenceCode = "RESQ-VIS-001",
            ReporterId = civilian.Id,
            ReporterName = civilian.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Multi-unit highway collision",
            Note = "Two vehicles blocking lane",
            Category = IncidentCategory.VehicularAccident,
            Severity = IncidentSeverity.High,
            Status = ReportStatus.Allocated,
            AllocatedUnitId = pnpUnit.Id,
            AllocatedUnitCode = pnpUnit.UnitCode,
            VisibilityScope = ResponderVisibilityScope.PnpOnly,
            Latitude = 8.5142,
            Longitude = 123.2855,
            LocationLabel = "G77M+VMP, Katipunan"
        };
        var warningReport = new Report
        {
            ReferenceCode = "WRN-20261208-ABCD",
            ReporterId = civilian.Id,
            ReporterName = civilian.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Warning: Non-Incident Image Detected",
            Note = "Selfie blocked before dispatch",
            Category = IncidentCategory.CrimeOrSecurity,
            Severity = IncidentSeverity.Low,
            Status = ReportStatus.Rejected,
            PointerIconType = "non-incident",
            VisibilityScope = ResponderVisibilityScope.UnassignedOrAdminOnly,
            Latitude = 0,
            Longitude = 0,
            LocationLabel = "Pre-Submit AI Triage Guard"
        };
        db.Reports.AddRange(deployedReport, warningReport);
        db.DispatchRequests.Add(new DispatchRequestRecord
        {
            RequestCode = "DSP-VIS-RHU1",
            Direction = "ADMIN_DEPLOY",
            TargetUnit = "RHU",
            OriginUnit = "LDRRMO",
            Title = deployedReport.Title,
            Description = deployedReport.Note,
            Severity = "High",
            Status = "DEPLOY",
            LocationLabel = deployedReport.LocationLabel,
            Latitude = deployedReport.Latitude,
            Longitude = deployedReport.Longitude,
            RequestedByName = "LDRRMO Admin",
            IncidentId = deployedReport.Id,
            AllocatedUnitId = rhuUnit.Id
        });
        await db.SaveChangesAsync();

        var repo = new ReportRepository(db);
        List<Report> rhuVisible = await repo.GetVisibleToResponderAsync(ResponderUnitType.RHU, CancellationToken.None);
        List<Report> pnpVisible = await repo.GetVisibleToResponderAsync(ResponderUnitType.PNP, CancellationToken.None);
        List<Report> civilianVisible = await repo.GetVisibleToCivilianAsync(civilian.Id, CancellationToken.None);

        Assert.Contains(rhuVisible, r => r.Id == deployedReport.Id);
        Assert.DoesNotContain(rhuVisible, r => r.Id == warningReport.Id || r.ReferenceCode.StartsWith("WRN-", StringComparison.OrdinalIgnoreCase));

        Assert.Contains(pnpVisible, r => r.Id == deployedReport.Id);
        Assert.DoesNotContain(pnpVisible, r => r.Id == warningReport.Id || r.ReferenceCode.StartsWith("WRN-", StringComparison.OrdinalIgnoreCase));

        Assert.Contains(civilianVisible, r => r.Id == warningReport.Id);
    }

    [Fact]
    public async Task TriageService_ModifyDeployAsync_SupportsThreeAgenciesWithin50CharLimitAndRejectsLdrrmo()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.3ag@resqtrack.gov.ph");
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.3ag@resqtrack.gov.ph");
        DutyUnit rhuUnit = await SeedDutyUnitAsync(db, "RHU-3AG-1", "RHU Medic Unit", ResponderUnitType.RHU);
        DutyUnit fireUnit = await SeedDutyUnitAsync(db, "FIRE-3AG-1", "BFP Fire Truck", ResponderUnitType.FIRE);
        DutyUnit pnpUnit = await SeedDutyUnitAsync(db, "PNP-3AG-1", "PNP Patrol Unit", ResponderUnitType.PNP);
        DutyUnit ldrrmoUnit = await SeedDutyUnitAsync(db, "LDRRMO-HQ-1", "LDRRMO Command Desk", ResponderUnitType.LDRRMO);
        Report report = await SeedVerifiedReportAsync(db, civilian, "RESQ-3AG-001");

        TriageService triageService = CreateTriageService(db);

        var (addSuccess, addNotFound, addError, addResult) = await triageService.ModifyDeployAsync(
            report.Id,
            admin.Id,
            new ModifyDeployRequest(
                AddUnitIds: [rhuUnit.Id, fireUnit.Id, pnpUnit.Id],
                Reason: "Flaming vehicle requires Fire + Medic + Police"),
            CancellationToken.None);

        Assert.True(addSuccess, addError);
        Assert.False(addNotFound);
        Assert.NotNull(addResult);
        Assert.Equal(3, addResult!.ActiveDispatchedUnits.Count);

        Report persistedReport = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report.Id);
        Assert.NotNull(persistedReport.RecommendedAgencyUnit);
        Assert.True(persistedReport.RecommendedAgencyUnit!.Length <= 50);
        Assert.Equal("Joint Dispatch: RHU + FIRE + PNP", persistedReport.RecommendedAgencyUnit);
        Assert.Equal(ResponderVisibilityScope.AllResponders, persistedReport.VisibilityScope);

        var (ldrrmoSuccess, _, ldrrmoError, _) = await triageService.ModifyDeployAsync(
            report.Id,
            admin.Id,
            new ModifyDeployRequest(
                AddUnitIds: [ldrrmoUnit.Id],
                Reason: "Attempt invalid command unit deployment"),
            CancellationToken.None);

        Assert.False(ldrrmoSuccess);
        Assert.Contains("LDRRMO", ldrrmoError ?? string.Empty, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task RespondersServiceAndAutoDispatch_NeverExposeOrDeployLdrrmoAndSupportMultiAgencyTags()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.multi.tag@resqtrack.gov.ph");
        await SeedDutyUnitAsync(db, "RHU-TAG-1", "RHU Ambulance", ResponderUnitType.RHU, DutyStatus.OnDuty, 8.5141, 123.2851);
        await SeedDutyUnitAsync(db, "FIRE-TAG-1", "BFP Fire Engine", ResponderUnitType.FIRE, DutyStatus.OnDuty, 8.5142, 123.2852);
        await SeedDutyUnitAsync(db, "PNP-TAG-1", "PNP Patrol", ResponderUnitType.PNP, DutyStatus.OnDuty, 8.5143, 123.2853);
        await SeedDutyUnitAsync(db, "LDRRMO-HQ-ONLY", "LDRRMO Command Center", ResponderUnitType.LDRRMO, DutyStatus.OnDuty, 8.5144, 123.2854);
        Report report = await SeedVerifiedReportAsync(db, civilian, "RESQ-MULTITAG-1");

        var respondersService = new RespondersService(
            new DutyUnitRepository(db),
            new IncidentFixtureRepository(db),
            new AuditLogRepository(db),
            db);

        List<DutyUnitResponse> roster = await respondersService.GetRosterAsync(null, CancellationToken.None);
        Assert.Equal(3, roster.Count);
        Assert.DoesNotContain(roster, u => u.Agency == ResponderUnitType.LDRRMO);
        Assert.Contains(roster, u => u.Agency == ResponderUnitType.RHU);
        Assert.Contains(roster, u => u.Agency == ResponderUnitType.FIRE);
        Assert.Contains(roster, u => u.Agency == ResponderUnitType.PNP);

        var strategy = new ClaudeAutoDispatchResponderStrategy(db);
        StandbyAutoDispatchResult dispatchResult = await strategy.SelectAndDispatchOptimalUnitAsync(
            new StandbyAutoDispatchRequest(
                IncidentId: 1,
                IncidentLat: report.Latitude,
                IncidentLng: report.Longitude,
                IncidentType: IncidentCategory.StructuralFire.ToString(),
                Severity: IncidentSeverity.Critical.ToString(),
                ApplyDispatch: true,
                TargetReportId: report.Id,
                RequestedAgencies: ["FIRE", "RHU", "PNP", "LDRRMO"]),
            CancellationToken.None);

        Assert.True(dispatchResult.Success);
        Assert.NotNull(dispatchResult.DispatchedUnits);
        Assert.DoesNotContain(dispatchResult.DispatchedUnits!, u => string.Equals(u.AgencyType, "LDRRMO", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(dispatchResult.DispatchedUnits!, u => string.Equals(u.AgencyType, "FIRE", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(dispatchResult.DispatchedUnits!, u => string.Equals(u.AgencyType, "RHU", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(dispatchResult.DispatchedUnits!, u => string.Equals(u.AgencyType, "PNP", StringComparison.OrdinalIgnoreCase));

        ReportService reportService = CreateReportService(
            db,
            visionStrategy: new FlamingCarMultiAgencyVisionStrategy());
        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_flamingcar_{Guid.NewGuid():N}");
        try
        {
            ReportResponse created = await reportService.CreateReportAsync(
                civilian.Id,
                new CreateReportRequest(
                    Title: "Flaming vehicle beside highway store",
                    Note: "Car engulfed in flames with injured driver",
                    Category: IncidentCategory.StructuralFire,
                    Severity: IncidentSeverity.Critical,
                    Latitude: 8.5145,
                    Longitude: 123.2856,
                    GpsAccuracyMeters: 4.5,
                    IsHardwareGeolocated: true,
                    IsBlurry: false,
                    RequiresManualVerification: false,
                    LocationLabel: "G77M+R64, Katipunan",
                    ImageDataUrl: TinyPngDataUrl),
                tempDir);

            Assert.Equal(ResponderVisibilityScope.AllResponders, created.VisibilityScope);
            Assert.NotNull(created.InvolvedAgencies);
            Assert.Contains("FIRE", created.InvolvedAgencies!);
            Assert.Contains("RHU", created.InvolvedAgencies!);
            Assert.Contains("PNP", created.InvolvedAgencies!);
            Assert.DoesNotContain("LDRRMO", created.InvolvedAgencies!);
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
    public async Task DualStageIncidentSceneAiStrategy_BlurryProceedsToManualReviewWhileSelfieTriggersNonIncidentRejection()
    {
        var blurryStrategy = new DualStageIncidentSceneAiStrategy(
            new StubRoboflowDetectionStrategy("non-accident", 0.42, true),
            new StubClaudeVisionStrategy(
                new ClaudeIncidentVisionResult(
                    ModelUsed: "claude-sonnet-4-6",
                    IsGenuineIncident: false,
                    DetectedCategory: "NonIncident",
                    RecommendedSeverity: "Medium",
                    PointerIconType: "alert",
                    SituationDescription: "Severe motion blur obscures road frame.",
                    VisibleHazards: string.Empty,
                    UncertaintyNotes: "Motion blur too high for automated decision.",
                    RecommendedAgencyUnit: "RHU (Medic) + PNP",
                    RanOnline: true,
                    RecommendedAgencies: ["RHU", "PNP"],
                    IsBlurryDetected: true)),
            new ClaudeIncidentAutoApprovalStrategy());

        IncidentImageAiAnalysisResponseDto blurryResult = await blurryStrategy.AnalyzeAsync(
            new AnalyzeIncidentImageRequest(
                ImageDataUrl: TinyPngDataUrl,
                TitleHint: "Road collision",
                NoteHint: "Blurry dashcam shot",
                CategoryHint: "VehicularAccident",
                IsBlurry: true),
            CancellationToken.None);

        Assert.True(blurryResult.IsBlurryImage);
        Assert.False(blurryResult.IsNonIncidentRejection);
        Assert.Equal(ClaudeIncidentAutoApprovalStrategy.StatusPendingManualReview, blurryResult.AiVerificationStatus);
        Assert.False(blurryResult.AutoApproveEligible);

        var selfieStrategy = new DualStageIncidentSceneAiStrategy(
            new StubRoboflowDetectionStrategy("non-accident", 0.94, false),
            new StubClaudeVisionStrategy(
                new ClaudeIncidentVisionResult(
                    ModelUsed: "claude-sonnet-4-6",
                    IsGenuineIncident: false,
                    DetectedCategory: "NonIncident",
                    RecommendedSeverity: "Low",
                    PointerIconType: "non-incident",
                    SituationDescription: "Smiling selfie groupie indoors with peace signs.",
                    VisibleHazards: string.Empty,
                    UncertaintyNotes: string.Empty,
                    RecommendedAgencyUnit: "LDRRMO Triage (Non-Incident)",
                    RanOnline: true,
                    RecommendedAgencies: [],
                    IsBlurryDetected: false)),
            new ClaudeIncidentAutoApprovalStrategy());

        IncidentImageAiAnalysisResponseDto selfieResult = await selfieStrategy.AnalyzeAsync(
            new AnalyzeIncidentImageRequest(
                ImageDataUrl: TinyPngDataUrl,
                TitleHint: "Test upload",
                NoteHint: "Groupie selfie photo",
                CategoryHint: null,
                IsBlurry: false),
            CancellationToken.None);

        Assert.False(selfieResult.IsBlurryImage);
        Assert.True(selfieResult.IsNonIncidentRejection);
        Assert.Equal("non-incident", selfieResult.PointerIconType);
        Assert.Empty(selfieResult.RecommendedAgencies ?? []);
        Assert.False(string.IsNullOrWhiteSpace(selfieResult.NonIncidentReason));
    }

    [Fact]
    public async Task AlertsController_SendNonIncidentWarning_HandlesAdminReportRejectionAndCivilianPreSubmitWarning()
    {
        using var db = CreateInMemoryDbContext();
        User admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.warn@resqtrack.gov.ph");
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.warn1@resqtrack.gov.ph");
        User otherCivilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.warn2@resqtrack.gov.ph");
        DutyUnit pnpUnit = await SeedDutyUnitAsync(db, "PNP-WARN-1", "PNP Warn Unit", ResponderUnitType.PNP, DutyStatus.Dispatched);

        var report = new Report
        {
            ReferenceCode = "RESQ-WARN-CASE1",
            ReporterId = civilian.Id,
            ReporterName = civilian.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Uploaded selfie check",
            Note = "Reported photo under review",
            Category = IncidentCategory.CrimeOrSecurity,
            Severity = IncidentSeverity.Low,
            Status = ReportStatus.Allocated,
            AllocatedUnitId = pnpUnit.Id,
            AllocatedUnitCode = pnpUnit.UnitCode,
            VisibilityScope = ResponderVisibilityScope.PnpOnly,
            Latitude = 8.5142,
            Longitude = 123.2855,
            LocationLabel = "G77M+VMP, Katipunan"
        };
        db.Reports.Add(report);
        db.DispatchRequests.Add(new DispatchRequestRecord
        {
            RequestCode = "DSP-WARN-001",
            Direction = "ADMIN_DEPLOY",
            TargetUnit = "PNP",
            OriginUnit = "LDRRMO",
            Title = report.Title,
            Description = report.Note,
            Severity = "Low",
            Status = "DEPLOY",
            LocationLabel = report.LocationLabel,
            Latitude = report.Latitude,
            Longitude = report.Longitude,
            RequestedByName = admin.FullName,
            IncidentId = report.Id,
            AllocatedUnitId = pnpUnit.Id
        });
        db.AlertReadStates.Add(new AlertReadState
        {
            UserId = civilian.Id,
            ReportId = report.Id,
            IsRead = true,
            ReadAt = DateTime.UtcNow.AddMinutes(-5)
        });
        await db.SaveChangesAsync();

        var alertService = new AlertService(
            new AlertRepository(db),
            new ReportRepository(db),
            new AuditLogRepository(db),
            new UserRepository(db),
            env: null,
            db: db);
        var controller = new AlertsController(alertService);

        void SetCaller(User caller)
        {
            var httpContext = new DefaultHttpContext();
            httpContext.Items["UserId"] = caller.Id;
            httpContext.Items["UserRole"] = caller.Role;
            httpContext.Items["UserUnit"] = caller.Unit;
            controller.ControllerContext = new ControllerContext { HttpContext = httpContext };
        }

        // Case C: Civilian attempting to send warning against an existing report gets 403 Forbidden
        SetCaller(civilian);
        IActionResult forbiddenRes = await controller.SendNonIncidentWarningAsync(
            new CivilianNonIncidentWarningRequest(ReportId: report.Id, Reason: "Selfie"),
            CancellationToken.None);
        ObjectResult forbiddenObj = Assert.IsType<ObjectResult>(forbiddenRes);
        Assert.Equal(StatusCodes.Status403Forbidden, forbiddenObj.StatusCode);

        // Case A: Admin issues non-incident warning on existing report -> rejects, closes, releases unit, resets unread alert
        SetCaller(admin);
        IActionResult adminOk = await controller.SendNonIncidentWarningAsync(
            new CivilianNonIncidentWarningRequest(ReportId: report.Id, Reason: "Selfie image submitted"),
            CancellationToken.None);
        Assert.IsType<OkObjectResult>(adminOk);

        Report rejectedReport = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == report.Id);
        Assert.Equal(ReportStatus.Rejected, rejectedReport.Status);
        Assert.NotNull(rejectedReport.ClosedAt);
        Assert.Equal("non-incident", rejectedReport.PointerIconType);

        DispatchRequestRecord closedDispatch = await db.DispatchRequests.AsNoTracking().FirstAsync(d => d.IncidentId == report.Id);
        Assert.Equal("CLOSED", closedDispatch.Status);

        DutyUnit releasedUnit = await db.DutyUnits.AsNoTracking().FirstAsync(u => u.Id == pnpUnit.Id);
        Assert.Equal(DutyStatus.OnDuty, releasedUnit.Status);

        List<AlertResponse> civilianAlerts = await alertService.GetAlertsAsync(civilian.Id, CancellationToken.None);
        AlertResponse warningAlert = Assert.Single(civilianAlerts, a => a.ReportId == report.Id);
        Assert.True(warningAlert.IsNonIncidentWarning);
        Assert.False(warningAlert.IsRead);

        // Case B: Civilian pre-submit selfie block creates WRN- alert for owning civilian only, excluded from GetAllReportsAsync
        SetCaller(civilian);
        IActionResult preSubmitOk = await controller.SendNonIncidentWarningAsync(
            new CivilianNonIncidentWarningRequest(ReportId: null, Reason: "Groupie photo blocked before submit"),
            CancellationToken.None);
        Assert.IsType<OkObjectResult>(preSubmitOk);

        List<AlertResponse> updatedCivilianAlerts = await alertService.GetAlertsAsync(civilian.Id, CancellationToken.None);
        Assert.Contains(updatedCivilianAlerts, a => a.ReferenceCode.StartsWith("WRN-", StringComparison.OrdinalIgnoreCase) && a.IsNonIncidentWarning);

        List<AlertResponse> otherAlerts = await alertService.GetAlertsAsync(otherCivilian.Id, CancellationToken.None);
        Assert.DoesNotContain(otherAlerts, a => a.ReferenceCode.StartsWith("WRN-", StringComparison.OrdinalIgnoreCase));

        List<ReportResponse> mapReports = await CreateReportService(db).GetAllReportsAsync(CancellationToken.None);
        Assert.DoesNotContain(mapReports, r => r.ReferenceCode.StartsWith("WRN-", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void SharedGovIdForensicsEvaluator_ApplyPhilippineAddressFallback_ParsesRoxasDriverLicenseAddressWithoutKatipunanOrManukanFallback()
    {
        var (street1, brgy1, city1, prov1) = SharedGovIdForensicsEvaluator.ApplyPhilippineAddressFallback(
            address: "PUROK 4, LOWER IRINGAN, ROXAS, ZAMBOANGA DEL NORTE, 7102",
            street: null,
            barangay: null,
            cityOrMunicipality: null,
            province: null);

        Assert.Equal("PUROK 4", street1);
        Assert.Equal("LOWER IRINGAN", brgy1);
        Assert.Equal("ROXAS", city1);
        Assert.Equal("ZAMBOANGA DEL NORTE", prov1);

        var (street2, brgy2, city2, prov2) = SharedGovIdForensicsEvaluator.ApplyPhilippineAddressFallback(
            address: "-, -, POBLACION, ROXAS, ZAMBOANGA DEL NORTE",
            street: null,
            barangay: null,
            cityOrMunicipality: null,
            province: null);

        Assert.Null(street2);
        Assert.Equal("POBLACION", brgy2);
        Assert.Equal("ROXAS", city2);
        Assert.Equal("ZAMBOANGA DEL NORTE", prov2);
    }

    [Fact]
    public async Task BiometricTrainingBackgroundService_ExtractPoseFrames_AcceptsArrayAndImageDataUrl_AndPromotesUsableFailedRowToReady()
    {
        using var db = CreateInMemoryDbContext();
        User resident = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.RHU, "rhu.arrayframe@resqtrack.gov.ph");

        string rootArrayPoseFrames = JsonSerializer.Serialize(new object[]
        {
            new { pose = "CENTER", imageDataUrl = TinyPngDataUrl },
            new { pose = "LEFT", imageDataUrl = TinyPngDataUrl }
        });

        var extracted = BiometricTrainingBackgroundService.ExtractPoseFrames(rootArrayPoseFrames);
        Assert.NotEmpty(extracted);
        Assert.Contains(extracted, f => f.PoseKey == "CENTER");

        float[] enrolledVec = CreateNormalized128DVector(seed: 77);
        var enrollment = new BiometricEnrollment
        {
            UserId = resident.Id,
            EncryptedTemplateData = CaptureStorageHelper.EncryptBiometricTemplateBytes(ToFloatBytes(enrolledVec)),
            PoseFramesJson = rootArrayPoseFrames,
            EnrollmentStatus = "ACTIVE",
            TrainingStatus = "FAILED",
            TrainingStartedAtUtc = DateTime.UtcNow.AddSeconds(-10),
            TrainingReadyTargetUtc = DateTime.UtcNow.AddSeconds(50),
            TrainingNotes = "Legacy false-failed row prior to array parser fix."
        };
        db.BiometricEnrollments.Add(enrollment);
        await db.SaveChangesAsync();

        await BiometricTrainingBackgroundService.ProcessEnrollmentAsync(db, enrollment.Id, CancellationToken.None);

        BiometricEnrollment updated = await db.BiometricEnrollments.AsNoTracking().FirstAsync(b => b.Id == enrollment.Id);
        Assert.Equal("READY", updated.TrainingStatus);
        Assert.NotNull(updated.TrainingCompletedAtUtc);
        Assert.True(updated.TrainedFrameCount >= 1);
    }

    [Fact]
    public async Task BiometricOneMinuteWindow_TrainingStatusAndLayer3Diagnostics_ReportWithinOneMinuteAndSurfaceClearFailureReasons()
    {
        using var db = CreateInMemoryDbContext();
        User learningUser = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.RHU, "rhu.learning1m@resqtrack.gov.ph");
        User failedUser = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.failed@resqtrack.gov.ph");
        User pendingUser = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.pending@resqtrack.gov.ph", status: AccountStatus.Pending);

        float[] vec1 = CreateNormalized128DVector(seed: 11);
        float[] vec2 = CreateNormalized128DVector(seed: 22);
        db.BiometricEnrollments.AddRange(
            new BiometricEnrollment
            {
                UserId = learningUser.Id,
                EncryptedTemplateData = CaptureStorageHelper.EncryptBiometricTemplateBytes(ToFloatBytes(vec1)),
                EnrollmentStatus = "ACTIVE",
                TrainingStatus = "LEARNING",
                TrainingStartedAtUtc = DateTime.UtcNow,
                TrainingReadyTargetUtc = DateTime.UtcNow.AddSeconds(45)
            },
            new BiometricEnrollment
            {
                UserId = failedUser.Id,
                EncryptedTemplateData = [],
                EnrollmentStatus = "ACTIVE",
                TrainingStatus = "FAILED",
                TrainingNotes = "Zero valid pose frames."
            },
            new BiometricEnrollment
            {
                UserId = pendingUser.Id,
                EncryptedTemplateData = CaptureStorageHelper.EncryptBiometricTemplateBytes(ToFloatBytes(vec2)),
                EnrollmentStatus = "ACTIVE",
                TrainingStatus = "READY"
            });
        await db.SaveChangesAsync();

        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>()).Build();
        var identityAiService = new IdentityAiService(
            new TestHttpClientFactory(),
            config,
            NullLogger<IdentityAiService>.Instance,
            db: db);

        BiometricTrainingStatusDto statusDto = await identityAiService.GetBiometricTrainingStatusAsync(learningUser.Email);
        Assert.False(statusDto.IsReady);
        Assert.Equal("LEARNING", statusDto.TrainingStatus);
        Assert.InRange(statusDto.RemainingSeconds, 1, 60);
        Assert.Contains("1 minute", statusDto.Message, StringComparison.OrdinalIgnoreCase);

        var strategy = new MultiLayerBiometricLoginStrategy(db);

        BiometricMultiLayerEvaluationResult failedEval = await strategy.ExecuteLayersAsync(new BiometricMultiLayerContext
        {
            Email = failedUser.Email,
            LiveDescriptorVector = vec1,
            LivenessScore = 0.95,
            PortalOrigin = "ResponderCivilian"
        });
        Assert.False(failedEval.IsValidated);
        Assert.Contains("failed", failedEval.FailureReason, StringComparison.OrdinalIgnoreCase);

        BiometricMultiLayerEvaluationResult pendingEval = await strategy.ExecuteLayersAsync(new BiometricMultiLayerContext
        {
            Email = pendingUser.Email,
            LiveDescriptorVector = vec2,
            LivenessScore = 0.95,
            PortalOrigin = "ResponderCivilian"
        });
        Assert.False(pendingEval.IsValidated);
        Assert.Contains("pending", pendingEval.FailureReason, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task AuthService_RegisterWithPoseFrames_CreatesReadyBiometricEnrollmentImmediately()
    {
        using var db = CreateInMemoryDbContext();
        var authService = new AuthService(
            new UserRepository(db),
            new SessionRepository(db),
            new AuditLogRepository(db),
            db: db);

        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_poseimm_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);
        try
        {
            string poseFrames = JsonSerializer.Serialize(new
            {
                bestFrames = new Dictionary<string, string> { ["CENTER"] = TinyPngDataUrl }
            });
            var request = new RegisterRequest(
                Email: "poseimm.rhu@resqtrack.gov.ph",
                Password: "StrongPassword123!@#",
                FullName: "Rhu Art Medic",
                ConfirmPassword: "StrongPassword123!@#",
                DisplayName: "rhu_art",
                GovernmentIdType: "drivers",
                Role: UserRole.Responder,
                Unit: ResponderUnitType.RHU,
                ConsentAccepted: true,
                IdCaptureDataUrl: TinyPngDataUrl,
                IdBackCaptureDataUrl: TinyPngDataUrl,
                FaceCaptureDataUrl: TinyPngDataUrl,
                PoseFramesJson: poseFrames,
                MinImageDimension: 1);

            var (success, error, statusCode, _, user, response) = await authService.RegisterWithDetailsAsync(request, tempDir);

            Assert.True(success, error);
            Assert.Equal(201, statusCode);
            Assert.NotNull(user);
            Assert.NotNull(response);
            Assert.Equal("READY", response!.BiometricTrainingStatus);
            Assert.True(response.TrainedFrameCount >= 1);

            BiometricEnrollment enrollment = await db.BiometricEnrollments
                .AsNoTracking()
                .FirstAsync(b => b.UserId == user!.Id);
            Assert.Equal("ACTIVE", enrollment.EnrollmentStatus);
            Assert.Equal("READY", enrollment.TrainingStatus);
            Assert.NotNull(enrollment.PoseFramesJson);
            Assert.Contains("CENTER", enrollment.PoseFramesJson!, StringComparison.Ordinal);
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
    public async Task MultiLayerBiometricLoginStrategy_LegacyUserWithoutEnrollmentRow_UsesSavedFaceCapturePathFallbackSafely()
    {
        using var db = CreateInMemoryDbContext();
        string tempDir = Path.Combine(Path.GetTempPath(), $"resq_facefallback_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);
        string savedFacePath = Path.Combine(tempDir, "rhu_art_face.png");
        try
        {
            byte[] pngBytes = Convert.FromBase64String(TinyPngDataUrl["data:image/png;base64,".Length..]);
            await File.WriteAllBytesAsync(savedFacePath, pngBytes);

            User legacyUser = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.RHU, "legacy.face@resqtrack.gov.ph");
            legacyUser.FaceCapturePath = savedFacePath;
            User missingFileUser = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.RHU, "missing.face@resqtrack.gov.ph");
            missingFileUser.FaceCapturePath = Path.Combine(tempDir, "nonexistent_face.png");
            await db.SaveChangesAsync();

            Assert.Equal(0, await db.BiometricEnrollments.CountAsync());

            var strategy = new MultiLayerBiometricLoginStrategy(db);

            BiometricMultiLayerEvaluationResult fallbackEval = await strategy.ExecuteLayersAsync(new BiometricMultiLayerContext
            {
                Email = legacyUser.Email,
                LiveDescriptorVector = CreateNormalized128DVector(seed: 31),
                LiveCaptureBase64 = TinyPngDataUrl,
                LivenessScore = 0.96,
                PortalOrigin = "ResponderCivilian"
            });

            BiometricLoginLayerResultDto fallbackLayer3 = fallbackEval.Layers.Single(l => l.LayerCode == "DATABASE_TRAINED_KNOWLEDGE_LOOKUP");
            Assert.True(fallbackLayer3.Passed, fallbackLayer3.Detail);

            BiometricMultiLayerEvaluationResult missingEval = await strategy.ExecuteLayersAsync(new BiometricMultiLayerContext
            {
                Email = missingFileUser.Email,
                LiveDescriptorVector = CreateNormalized128DVector(seed: 31),
                LiveCaptureBase64 = TinyPngDataUrl,
                LivenessScore = 0.96,
                PortalOrigin = "ResponderCivilian"
            });

            BiometricLoginLayerResultDto missingLayer3 = missingEval.Layers.Single(l => l.LayerCode == "DATABASE_TRAINED_KNOWLEDGE_LOOKUP");
            Assert.False(missingLayer3.Passed);
            Assert.Contains("No active biometric enrollment found", missingEval.FailureReason, StringComparison.OrdinalIgnoreCase);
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
    public async Task RespondersService_GetRosterAsync_AutoSeedsDefaultFieldUnitsWhenDutyUnitsEmpty()
    {
        using var db = CreateInMemoryDbContext();
        Assert.Equal(0, await db.DutyUnits.CountAsync());

        var respondersService = new RespondersService(
            new DutyUnitRepository(db),
            new IncidentFixtureRepository(db),
            new AuditLogRepository(db),
            db);

        List<DutyUnitResponse> roster = await respondersService.GetRosterAsync(null, CancellationToken.None);

        Assert.Equal(4, roster.Count);
        Assert.Contains(roster, u => u.Agency == ResponderUnitType.RHU);
        Assert.Contains(roster, u => u.Agency == ResponderUnitType.FIRE);
        Assert.Contains(roster, u => u.Agency == ResponderUnitType.PNP);
        Assert.DoesNotContain(roster, u => u.Agency == ResponderUnitType.None);
        Assert.Equal(4, await db.DutyUnits.CountAsync());
    }

    [Fact]
    public async Task ReportService_CreateReportAsync_PreservesOptionalReporterContactNumberForRespondersAndAdmin()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.contact@resqtrack.gov.ph");
        string uploadsRoot = Path.Combine(Path.GetTempPath(), $"resq_contact_{Guid.NewGuid():N}");
        Directory.CreateDirectory(uploadsRoot);
        try
        {
            ReportService service = CreateReportService(db, visionStrategy: new FlamingCarMultiAgencyVisionStrategy());
            CreateReportRequest request = new(
                Title: "Highway collision with optional phone",
                Note: "Civilian shared mobile number for callback",
                Category: IncidentCategory.VehicularAccident,
                Severity: IncidentSeverity.High,
                Latitude: 8.510423,
                Longitude: 123.280023,
                GpsAccuracyMeters: 5.0,
                IsHardwareGeolocated: true,
                IsBlurry: false,
                RequiresManualVerification: false,
                LocationLabel: "Katipunan Highway",
                ImageDataUrl: TinyPngDataUrl,
                ReporterContactNumber: "09171234567",
                RequestedResponderAgencies: ["PNP", "RHU"],
                VisibilityScope: ResponderVisibilityScope.PnpAndMedic);

            ReportResponse created = await service.CreateReportAsync(civilian.Id, request, uploadsRoot, CancellationToken.None);
            Assert.Equal("09171234567", created.ReporterContactNumber);

            List<ReportResponse> adminReports = await service.GetAllReportsAsync(CancellationToken.None);
            ReportResponse adminReport = Assert.Single(adminReports);
            Assert.Equal("09171234567", adminReport.ReporterContactNumber);

            List<ReportResponse> pnpReports = await service.GetScopedReportsForResponderAsync(ResponderUnitType.PNP, CancellationToken.None);
            ReportResponse responderReport = Assert.Single(pnpReports);
            Assert.Equal("09171234567", responderReport.ReporterContactNumber);
        }
        finally
        {
            if (Directory.Exists(uploadsRoot))
            {
                Directory.Delete(uploadsRoot, recursive: true);
            }
        }
    }

    [Fact]
    public async Task MultiLayerBiometricLoginStrategy_HybridBorderlineLighting_UsesStrongCosineFallbackWhileBlockingSpoofAndDifferentPerson()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.hybrid.biometric@resqtrack.gov.ph");
        float[] enrolledVector = CreateNormalized128DVector(seed: 42);
        string poseFramesJson = JsonSerializer.Serialize(new[]
        {
            new { pose = "CENTER", imageDataUrl = TinyPngDataUrl }
        });

        db.BiometricEnrollments.Add(new BiometricEnrollment
        {
            UserId = civilian.Id,
            EncryptedTemplateData = CaptureStorageHelper.EncryptBiometricTemplateBytes(ToFloatBytes(enrolledVector)),
            PoseFramesJson = poseFramesJson,
            EnrollmentStatus = "ACTIVE",
            TrainingStatus = "READY",
            TrainingStartedAtUtc = DateTime.UtcNow.AddSeconds(-5),
            TrainingCompletedAtUtc = DateTime.UtcNow,
            TrainedFrameCount = 1
        });
        await db.SaveChangesAsync();

        var borderlineLightingStrategy = new MultiLayerBiometricLoginStrategy(
            db,
            claudeBiometricStrategy: new StubClaudeBiometricStrategy(
                new ClaudeBiometricIdentityResult(
                    SamePerson: false,
                    IsLiveHuman: true,
                    Similarity: 0.62,
                    ModelUsed: "claude-haiku-4-5",
                    Reason: "Glare across cheek lighting")));

        BiometricMultiLayerEvaluationResult lightingEval = await borderlineLightingStrategy.ExecuteLayersAsync(new BiometricMultiLayerContext
        {
            Email = civilian.Email,
            LiveDescriptorVector = enrolledVector,
            LiveCaptureBase64 = TinyPngDataUrl,
            LivenessScore = 0.96,
            PortalOrigin = "ResponderCivilian"
        });
        Assert.True(lightingEval.IsValidated, lightingEval.FailureReason);

        var spoofStrategy = new MultiLayerBiometricLoginStrategy(
            db,
            claudeBiometricStrategy: new StubClaudeBiometricStrategy(
                new ClaudeBiometricIdentityResult(
                    SamePerson: false,
                    IsLiveHuman: false,
                    Similarity: 0.90,
                    ModelUsed: "claude-haiku-4-5",
                    Reason: "Screen bezel reflection detected",
                    ErrorCode: "LIVENESS_SPOOF_REJECTED")));

        BiometricMultiLayerEvaluationResult spoofEval = await spoofStrategy.ExecuteLayersAsync(new BiometricMultiLayerContext
        {
            Email = civilian.Email,
            LiveDescriptorVector = enrolledVector,
            LiveCaptureBase64 = TinyPngDataUrl,
            LivenessScore = 0.96,
            PortalOrigin = "ResponderCivilian"
        });
        Assert.False(spoofEval.IsValidated);

        var impostorStrategy = new MultiLayerBiometricLoginStrategy(
            db,
            claudeBiometricStrategy: new StubClaudeBiometricStrategy(
                new ClaudeBiometricIdentityResult(
                    SamePerson: false,
                    IsLiveHuman: true,
                    Similarity: 0.15,
                    ModelUsed: "claude-haiku-4-5",
                    Reason: "Different facial bone structure")));

        BiometricMultiLayerEvaluationResult impostorEval = await impostorStrategy.ExecuteLayersAsync(new BiometricMultiLayerContext
        {
            Email = civilian.Email,
            LiveDescriptorVector = enrolledVector,
            LiveCaptureBase64 = TinyPngDataUrl,
            LivenessScore = 0.96,
            PortalOrigin = "ResponderCivilian"
        });
        Assert.False(impostorEval.IsValidated);
    }

    [Fact]
    public async Task RespondersController_BlotterEndpoints_AllowPnpAndAdminOnly_BlockFireAndMedic()
    {
        using var db = CreateInMemoryDbContext();
        User pnpUser = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.PNP, "pnp.blotter@resqtrack.gov.ph");
        User fireUser = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.FIRE, "fire.blotter@resqtrack.gov.ph");
        User rhuUser = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.RHU, "rhu.blotter@resqtrack.gov.ph");

        var service = new RespondersService(
            new DutyUnitRepository(db),
            new IncidentFixtureRepository(db),
            new AuditLogRepository(db),
            db);

        RespondersController BuildControllerForUser(User u) =>
            new(service, new UserRepository(db))
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext
                    {
                        Items =
                        {
                            ["UserId"] = u.Id,
                            ["UserRole"] = u.Role,
                            ["UserUnit"] = u.Unit,
                            ["User"] = u
                        }
                    }
                }
            };

        CreateBlotterRequest payload = new(
            ReportId: null,
            IncidentClassification: "Suspect Trying to Escape / Fleeing",
            ComplainantName: "Citizen Witness",
            ComplainantContact: "09171112233",
            ComplainantAddress: "Barangay Uno",
            SuspectName: "Alias Cardo",
            SuspectDescription: "Red jacket, fleeing north",
            Witnesses: null,
            NarrativeStatement: "Suspect fled on foot toward public market.",
            IncidentLocation: "Katipunan Public Market",
            IncidentDateTime: DateTime.UtcNow,
            InvestigatingOfficerName: "P/Cpl. Santos",
            InvestigatingOfficerBadge: "PNP-9012",
            Station: "Katipunan Municipal Police Station",
            IsSuspectEscaping: true);

        ObjectResult firePost = Assert.IsType<ObjectResult>(await BuildControllerForUser(fireUser).FileBlotterAsync(payload, CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, firePost.StatusCode);

        ObjectResult fireGet = Assert.IsType<ObjectResult>(await BuildControllerForUser(fireUser).GetBlotterEntriesAsync(null, CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, fireGet.StatusCode);

        ObjectResult rhuPost = Assert.IsType<ObjectResult>(await BuildControllerForUser(rhuUser).FileBlotterAsync(payload, CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, rhuPost.StatusCode);

        ObjectResult rhuGet = Assert.IsType<ObjectResult>(await BuildControllerForUser(rhuUser).GetBlotterEntriesAsync(null, CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, rhuGet.StatusCode);

        OkObjectResult pnpPost = Assert.IsType<OkObjectResult>(await BuildControllerForUser(pnpUser).FileBlotterAsync(payload, CancellationToken.None));
        Assert.Equal(StatusCodes.Status200OK, pnpPost.StatusCode);

        OkObjectResult pnpGet = Assert.IsType<OkObjectResult>(await BuildControllerForUser(pnpUser).GetBlotterEntriesAsync(null, CancellationToken.None));
        Assert.Equal(StatusCodes.Status200OK, pnpGet.StatusCode);
    }

    [Fact]
    public async Task RespondersService_FileBlotterWithEscapingSuspect_JoinsSubmittedReportsForPnpAndAdminOnly()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.escape@resqtrack.gov.ph");
        User pnpUser = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.PNP, "pnp.escape@resqtrack.gov.ph");

        var baseReport = new Report
        {
            Id = Guid.NewGuid(),
            ReferenceCode = "RESQ-20261211-BLT1",
            ReporterId = civilian.Id,
            ReporterName = civilian.FullName,
            ReporterRole = UserRole.Civilian,
            Title = "Multi-agency road incident",
            Note = "Initial dispatch report",
            Category = IncidentCategory.VehicularAccident,
            Severity = IncidentSeverity.High,
            Status = ReportStatus.Verified,
            VisibilityScope = ResponderVisibilityScope.AllResponders,
            LocationLabel = "Barangay Dos"
        };
        await db.Reports.AddAsync(baseReport);
        await db.SaveChangesAsync();

        var respondersService = new RespondersService(
            new DutyUnitRepository(db),
            new IncidentFixtureRepository(db),
            new AuditLogRepository(db),
            db);

        var blotterRes = await respondersService.FileBlotterAsync(
            new CreateBlotterRequest(
                ReportId: baseReport.Id,
                IncidentClassification: "Suspect Trying to Escape / Fleeing",
                ComplainantName: civilian.FullName,
                ComplainantContact: "09170001122",
                ComplainantAddress: "Barangay Dos",
                SuspectName: "Unknown Driver",
                SuspectDescription: "Black motorcycle without plate",
                Witnesses: "Barangay Tanod",
                NarrativeStatement: "Driver fled scene during PNP arrival.",
                IncidentLocation: "Barangay Dos Highway",
                IncidentDateTime: DateTime.UtcNow,
                InvestigatingOfficerName: "P/Cpl. Cruz",
                InvestigatingOfficerBadge: "PNP-4410",
                Station: "Katipunan Municipal Police Station",
                IsSuspectEscaping: true),
            pnpUser.Id);

        Assert.True(blotterRes.Success, blotterRes.Error);
        Assert.NotNull(blotterRes.Blotter);
        Assert.True(blotterRes.Blotter!.IsSuspectEscaping);

        ReportService reportService = CreateReportService(db);

        List<ReportResponse> adminReports = await reportService.GetAllReportsAsync();
        Assert.Equal(2, adminReports.Count);
        ReportResponse adminBase = adminReports.Single(r => r.Id == baseReport.Id);
        Assert.NotNull(adminBase.PoliceBlotters);
        Assert.Single(adminBase.PoliceBlotters!);
        ReportResponse adminEscapeAlert = adminReports.Single(r => r.ReferenceCode.StartsWith("BLT-", StringComparison.OrdinalIgnoreCase));
        Assert.Contains("[SUSPECT ESCAPING]", adminEscapeAlert.Title);
        Assert.Equal(IncidentSeverity.Critical, adminEscapeAlert.Severity);
        Assert.Equal(ResponderVisibilityScope.PnpOnly, adminEscapeAlert.VisibilityScope);
        Assert.NotNull(adminEscapeAlert.PoliceBlotters);

        List<ReportResponse> pnpReports = await reportService.GetScopedReportsForResponderAsync(ResponderUnitType.PNP);
        Assert.Equal(2, pnpReports.Count);
        Assert.All(pnpReports, r => Assert.NotNull(r.PoliceBlotters));

        List<ReportResponse> fireReports = await reportService.GetScopedReportsForResponderAsync(ResponderUnitType.FIRE);
        Assert.Single(fireReports);
        Assert.Null(fireReports[0].PoliceBlotters);

        List<ReportResponse> rhuReports = await reportService.GetScopedReportsForResponderAsync(ResponderUnitType.RHU);
        Assert.Single(rhuReports);
        Assert.Null(rhuReports[0].PoliceBlotters);

        List<ReportResponse> civReports = await reportService.GetReportsForCivilianAsync(civilian.Id);
        Assert.Single(civReports);
        Assert.Null(civReports[0].PoliceBlotters);
    }

    [Fact]
    public async Task BackendLocationAccuracy_CreateReportBeaconAndEscapingBlotter_ReconcilePlusCodesAndRejectNullIsland()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, UserRole.Civilian, ResponderUnitType.None, "civ.locfix@resqtrack.gov.ph");
        User pnpUser = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.PNP, "pnp.locfix@resqtrack.gov.ph");
        string uploadsRoot = Path.Combine(Path.GetTempPath(), $"resq_locfix_{Guid.NewGuid():N}");
        Directory.CreateDirectory(uploadsRoot);

        try
        {
            ReportService reportService = CreateReportService(db);

            // 1. Null Island (0, 0) without Plus Code must fail closed
            await Assert.ThrowsAsync<ArgumentException>(() => reportService.CreateReportAsync(
                civilian.Id,
                new CreateReportRequest(
                    Title: "Invalid zero coordinate incident",
                    Note: "Missing GPS",
                    Category: IncidentCategory.VehicularAccident,
                    Severity: IncidentSeverity.High,
                    Latitude: 0.0,
                    Longitude: 0.0,
                    GpsAccuracyMeters: null,
                    IsHardwareGeolocated: false,
                    IsBlurry: false,
                    RequiresManualVerification: false,
                    LocationLabel: "Barangay Uno",
                    ImageDataUrl: null),
                uploadsRoot));

            // 2. Stale leading Plus Code must be replaced cleanly with the accurate Plus Code for submitted GPS
            const double trueLat = 8.5198;
            const double trueLng = 123.2914;
            string expectedShortCode = OpenLocationCodeHelper.Shorten(
                OpenLocationCodeHelper.Encode(trueLat, trueLng, 11),
                OpenLocationCodeHelper.KatipunanReferenceLatitude,
                OpenLocationCodeHelper.KatipunanReferenceLongitude);

            ReportResponse created = await reportService.CreateReportAsync(
                civilian.Id,
                new CreateReportRequest(
                    Title: "Highway incident with stale Plus Code",
                    Note: "Real GPS moved",
                    Category: IncidentCategory.VehicularAccident,
                    Severity: IncidentSeverity.High,
                    Latitude: trueLat,
                    Longitude: trueLng,
                    GpsAccuracyMeters: 5.0,
                    IsHardwareGeolocated: true,
                    IsBlurry: false,
                    RequiresManualVerification: false,
                    LocationLabel: "G76J+526, Barangay Uno, Katipunan",
                    ImageDataUrl: null),
                uploadsRoot);

            Assert.StartsWith(expectedShortCode, created.LocationLabel, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("G76J+526", created.LocationLabel, StringComparison.OrdinalIgnoreCase);

            // 3. Distress beacon (0, 0) glitch must be rejected without corrupting saved coordinates
            bool invalidBeaconAccepted = await reportService.RecordDistressBeaconAsync(
                created.Id,
                new DistressBeaconRequest(Latitude: 0.0, Longitude: 0.0, GpsAccuracyMeters: 12.0));
            Assert.False(invalidBeaconAccepted);

            Report unchangedReport = await db.Reports.AsNoTracking().FirstAsync(r => r.Id == created.Id);
            Assert.Equal(trueLat, unchangedReport.Latitude, precision: 4);
            Assert.Equal(trueLng, unchangedReport.Longitude, precision: 4);

            // 4. Linked escaping-suspect blotter inherits exact report coordinates
            var respondersService = new RespondersService(
                new DutyUnitRepository(db),
                new IncidentFixtureRepository(db),
                new AuditLogRepository(db),
                db);

            var blotterResult = await respondersService.FileBlotterAsync(
                new CreateBlotterRequest(
                    ReportId: created.Id,
                    IncidentClassification: "Suspect Trying to Escape / Fleeing",
                    ComplainantName: civilian.FullName,
                    ComplainantContact: null,
                    ComplainantAddress: "Barangay Uno",
                    SuspectName: "Fleeing Driver",
                    SuspectDescription: "Blue shirt",
                    Witnesses: null,
                    NarrativeStatement: "Suspect ran east from collision.",
                    IncidentLocation: "Barangay Uno, Katipunan",
                    IncidentDateTime: DateTime.UtcNow,
                    InvestigatingOfficerName: "P/Cpl. Reyes",
                    InvestigatingOfficerBadge: "PNP-7701",
                    Station: "Katipunan Municipal Police Station",
                    IsSuspectEscaping: true),
                pnpUser.Id);
            Assert.True(blotterResult.Success, blotterResult.Error);

            Report escapeReport = await db.Reports.AsNoTracking()
                .FirstAsync(r => r.ReferenceCode.StartsWith("BLT-"));
            Assert.Equal(trueLat, escapeReport.Latitude, precision: 4);
            Assert.Equal(trueLng, escapeReport.Longitude, precision: 4);
        }
        finally
        {
            if (Directory.Exists(uploadsRoot))
            {
                Directory.Delete(uploadsRoot, recursive: true);
            }
        }
    }

    private sealed class StubClaudeBiometricStrategy(ClaudeBiometricIdentityResult result) : IClaudeBiometricIdentityStrategy
    {
        public bool IsConfigured => true;

        public Task<ClaudeBiometricIdentityResult> VerifyLiveAgainstCachedPosesAsync(
            ClaudeBiometricIdentityInput input,
            CancellationToken ct = default) =>
            Task.FromResult(result);
    }

    private sealed class FlamingCarMultiAgencyVisionStrategy : IIncidentSceneAiAnalysisStrategy
    {
        public Task<IncidentImageAiAnalysisResponseDto> AnalyzeAsync(
            AnalyzeIncidentImageRequest request,
            CancellationToken ct = default) =>
            Task.FromResult(new IncidentImageAiAnalysisResponseDto(
                RoboflowModelId: "accident-and-non-accident-label-image-dataset/14",
                RoboflowPrediction: "Accident",
                RoboflowConfidence: 0.97,
                RoboflowNeedsReview: false,
                RoboflowAuthTransport: "Authorization: Bearer (header)",
                ClaudeModelUsed: "claude-sonnet-4-6",
                IsGenuineIncident: true,
                DetectedCategory: "StructuralFire",
                RecommendedSeverity: "Critical",
                PointerIconType: "fire",
                SituationDescription: "Flaming vehicle blocking intersection with injured occupant.",
                VisibleHazards: "Active flames, smoke, traffic obstruction",
                UncertaintyNotes: string.Empty,
                VerificationStatus: "AI_AUTO_APPROVED",
                RecommendedAgencyUnit: "Joint Dispatch: RHU + FIRE + PNP",
                AutoApproveEligible: true,
                AiVerificationStatus: "AI_AUTO_APPROVED",
                ClaudeRanOnline: true,
                RecommendedAgencies: ["FIRE", "RHU", "PNP"]));
    }

    private sealed class StubRoboflowDetectionStrategy(
        string prediction,
        double confidence,
        bool needsReview) : IRoboflowAccidentDetectionStrategy
    {
        public Task<RoboflowAccidentDetectionResult> DetectAccidentAsync(
            RoboflowAccidentDetectionInput input,
            CancellationToken ct = default) =>
            Task.FromResult(new RoboflowAccidentDetectionResult(
                ModelId: "accident-and-non-accident-label-image-dataset/14",
                Prediction: prediction,
                Confidence: confidence,
                NeedsReview: needsReview,
                AuthTransport: "Authorization: Bearer (header)",
                RawJson: "{}"));
    }

    private sealed class StubClaudeVisionStrategy(
        ClaudeIncidentVisionResult result) : IClaudeIncidentVisionStrategy
    {
        public Task<ClaudeIncidentVisionResult> AnalyzeIncidentSceneAsync(
            ClaudeIncidentVisionInput input,
            CancellationToken ct = default) =>
            Task.FromResult(result);
    }

    private sealed class AlwaysGenuineOnlineVisionStrategy : IIncidentSceneAiAnalysisStrategy
    {
        public Task<IncidentImageAiAnalysisResponseDto> AnalyzeAsync(
            AnalyzeIncidentImageRequest request,
            CancellationToken ct = default) =>
            Task.FromResult(new IncidentImageAiAnalysisResponseDto(
                RoboflowModelId: "accident-and-non-accident-label-image-dataset/14",
                RoboflowPrediction: "Accident",
                RoboflowConfidence: 0.96,
                RoboflowNeedsReview: false,
                RoboflowAuthTransport: "Authorization: Bearer (header)",
                ClaudeModelUsed: "claude-haiku-4-5-20251001",
                IsGenuineIncident: true,
                DetectedCategory: "VehicularAccident",
                RecommendedSeverity: "High",
                PointerIconType: "car-crash",
                SituationDescription: "Confirmed two-vehicle collision on paved roadway.",
                VisibleHazards: "Traffic obstruction",
                UncertaintyNotes: string.Empty,
                VerificationStatus: "AI_AUTO_APPROVED",
                RecommendedAgencyUnit: "PNP (Police Traffic)",
                AutoApproveEligible: true,
                AiVerificationStatus: "AI_AUTO_APPROVED",
                ClaudeRanOnline: true));
    }

    private sealed class AlwaysAutoApproveClosureAiStrategy : IIncidentClosureAiStrategy
    {
        public Task<IncidentClosureAiEvaluation> EvaluateClosureEvidenceAsync(
            IncidentClosureAiInput input,
            CancellationToken ct = default) =>
            Task.FromResult(new IncidentClosureAiEvaluation(
                Verdict: "Done",
                EvidenceCategory: "FieldClosureEvidence",
                AutoApproved: true,
                Confidence: 0.99,
                Reasoning: "Scene cleared.",
                ModelUsed: "claude-haiku-4-5-20251001",
                RanOnline: true));
    }

    private sealed class TestHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new();
    }

    private sealed class TestWebHostEnvironment(string contentRootPath) : IWebHostEnvironment
    {
        public string ApplicationName { get; set; } = "Backend.Tests";
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string WebRootPath { get; set; } = contentRootPath;
        public string EnvironmentName { get; set; } = "Testing";
        public string ContentRootPath { get; set; } = contentRootPath;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}
