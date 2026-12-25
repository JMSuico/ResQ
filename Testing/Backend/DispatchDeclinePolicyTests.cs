// [Layer: Testing/Backend]
// Responsibility: Verifies F1 dispatch decline policy strategy, description preservation, audit trail logging, wrong-agency detection, and controller authorization.
// Universal lambda expressions (=>). Zero emojis.

using System.Text.Json;
using Backend.Features.Api.Controllers;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.Interfaces;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Backend.Tests;

public class DispatchDeclinePolicyTests
{
    private static AppDbContext CreateInMemoryDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"DispatchDeclinePolicyTests_{Guid.NewGuid():N}")
            .Options);

    private static async Task<User> SeedUserAsync(
        AppDbContext db,
        UserRole role,
        ResponderUnitType unit,
        string email,
        string fullName)
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            Email = email,
            FullName = fullName,
            PasswordHash = "hash",
            PasswordSalt = "salt",
            Role = role,
            Unit = unit,
            Status = AccountStatus.Verified,
            FaceVerified = true
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static DispatchRequestsController BuildController(
        DispatchRequestService service,
        User actor)
    {
        var controller = new DispatchRequestsController(service)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };
        controller.HttpContext.Items["UserRole"] = actor.Role;
        controller.HttpContext.Items["UserId"] = actor.Id;
        controller.HttpContext.Items["UserUnit"] = actor.Unit;
        controller.HttpContext.Items["User"] = actor;
        return controller;
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("no")]
    [InlineData("1234")]
    [InlineData("<script>alert(1)</script>")]
    public async Task Decline_WithMissingOrShortReason_ThrowsArgumentException(string? invalidReason)
    {
        await using var db = CreateInMemoryDbContext();
        var admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.short@resqtrack.gov.ph", "Admin Command");
        var fireResponder = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.FIRE, "fire.short@resqtrack.gov.ph", "FO1 Cruz");
        var service = new DispatchRequestService(db, new AuditLogRepository(db), new UserRepository(db));

        DispatchRequestResponse created = await service.CreateAsync(
            new CreateDispatchRequest(
                Direction: "ADMIN_ORDER",
                TargetUnit: "FIRE",
                OriginUnit: "LDRRMO",
                Title: "Deploy Fire Truck Alpha",
                Description: "Two-story residential blaze near Barangay Dos market.",
                Severity: "Critical",
                Category: "StructuralFire",
                LocationLabel: "Barangay Dos, Katipunan",
                Latitude: 8.5147,
                Longitude: 123.2842),
            admin.Id,
            admin.FullName,
            "127.0.0.1");

        await Assert.ThrowsAsync<ArgumentException>(() =>
            service.UpdateStatusAsync(
                created.Id.ToString(),
                new UpdateDispatchStatusRequest("DECLINED", fireResponder.FullName, DeclineReason: invalidReason),
                fireResponder.Id,
                fireResponder.FullName,
                "FIRE"));

        DispatchRequestRecord? persisted = await db.DispatchRequests.FindAsync(created.Id);
        Assert.NotNull(persisted);
        Assert.Equal("PENDING", persisted!.Status);
        Assert.Null(persisted.DeclineReason);
        Assert.Null(persisted.DeclinedAtUtc);
    }

    [Fact]
    public async Task Decline_WithValidReason_PreservesDescription_PersistsFields_AndLogsAuditPayload()
    {
        await using var db = CreateInMemoryDbContext();
        var admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.valid@resqtrack.gov.ph", "Admin Command");
        var rhuResponder = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.RHU, "rhu.valid@resqtrack.gov.ph", "Nurse Santos");
        var auditRepo = new AuditLogRepository(db);
        var service = new DispatchRequestService(db, auditRepo, new UserRepository(db));

        const string originalDescription = "Original dispatch brief: multi-patient trauma at national highway junction.";
        const string declineReason = "Ambulance 01 currently transporting critical patient to Dipolog Medical Center.";

        DispatchRequestResponse created = await service.CreateAsync(
            new CreateDispatchRequest(
                Direction: "ADMIN_ORDER",
                TargetUnit: "RHU",
                OriginUnit: "LDRRMO",
                Title: "Deploy RHU Ambulance 01",
                Description: originalDescription,
                Severity: "High",
                Category: "MedicalEmergency",
                LocationLabel: "National Highway, Katipunan",
                Latitude: 8.5147,
                Longitude: 123.2842),
            admin.Id,
            admin.FullName,
            "127.0.0.1");

        var (success, error, notFound, updated) = await service.UpdateStatusAsync(
            created.Id.ToString(),
            new UpdateDispatchStatusRequest(
                Status: "DECLINED",
                RespondedByName: rhuResponder.FullName,
                Notes: "Legacy note field should not overwrite description",
                DeclineReason: declineReason,
                IsAutoDeclined: false),
            rhuResponder.Id,
            rhuResponder.FullName,
            "RHU");

        Assert.True(success, error);
        Assert.False(notFound);
        Assert.NotNull(updated);
        Assert.Equal("DECLINED", updated!.Status);
        Assert.Equal(originalDescription, updated.Description);
        Assert.Equal(declineReason, updated.DeclineReason);
        Assert.NotNull(updated.DeclinedAtUtc);
        Assert.False(updated.IsAutoDeclined);

        DispatchRequestRecord? persisted = await db.DispatchRequests.AsNoTracking().FirstOrDefaultAsync(d => d.Id == created.Id);
        Assert.NotNull(persisted);
        Assert.Equal(originalDescription, persisted!.Description);
        Assert.Equal(declineReason, persisted.DeclineReason);
        Assert.NotNull(persisted.DeclinedAtUtc);
        Assert.False(persisted.IsAutoDeclined);

        AuditLog? audit = await db.AuditLogs
            .AsNoTracking()
            .OrderByDescending(a => a.Timestamp)
            .FirstOrDefaultAsync(a => a.Action == "DISPATCH_REQUEST_STATUS_UPDATED");
        Assert.NotNull(audit);

        using JsonDocument payloadDoc = JsonDocument.Parse(audit!.Payload);
        Assert.Equal(declineReason, payloadDoc.RootElement.GetProperty("DeclineReason").GetString());
        Assert.False(payloadDoc.RootElement.GetProperty("IsAutoDeclined").GetBoolean());
        Assert.Equal("DECLINED", payloadDoc.RootElement.GetProperty("Status").GetString());
    }

    [Fact]
    public async Task WrongAgencyMismatch_EvaluatesTrue_AndAutoDeclinePopulatesRecommendedReason()
    {
        var policy = new DispatchDeclinePolicyStrategy();

        DispatchAgencyApplicabilityResult unitMismatch = policy.EvaluateApplicability("RHU", "FIRE", "StructuralFire");
        Assert.False(unitMismatch.IsApplicable);
        Assert.True(unitMismatch.IsWrongAgencyMismatch);
        Assert.Equal("RHU", unitMismatch.NormalizedCallerUnit);
        Assert.Equal("FIRE", unitMismatch.NormalizedTargetUnit);
        Assert.Contains("FIRE", unitMismatch.RecommendedReason, StringComparison.Ordinal);

        DispatchAgencyApplicabilityResult categoryMismatch = policy.EvaluateApplicability("RHU", "RHU", "StructuralFire");
        Assert.False(categoryMismatch.IsApplicable);
        Assert.True(categoryMismatch.IsWrongAgencyMismatch);
        Assert.Contains("FIRE", categoryMismatch.RecommendedReason, StringComparison.Ordinal);

        DispatchAgencyApplicabilityResult matchingFire = policy.EvaluateApplicability("BFP", "FIRE", "VehicularFire");
        Assert.True(matchingFire.IsApplicable);
        Assert.False(matchingFire.IsWrongAgencyMismatch);
        Assert.Equal("FIRE", matchingFire.NormalizedCallerUnit);

        DispatchAgencyApplicabilityResult multiUnitTraffic = policy.EvaluateApplicability("RHU", "RHU", "VehicularAccident");
        Assert.True(multiUnitTraffic.IsApplicable);
        Assert.False(multiUnitTraffic.IsWrongAgencyMismatch);

        await using var db = CreateInMemoryDbContext();
        var admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.mismatch@resqtrack.gov.ph", "Admin Command");
        var rhuResponder = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.RHU, "rhu.mismatch@resqtrack.gov.ph", "Dr. Reyes");
        var service = new DispatchRequestService(db, new AuditLogRepository(db), new UserRepository(db), declinePolicy: policy);

        DispatchRequestResponse fireOrder = await service.CreateAsync(
            new CreateDispatchRequest(
                Direction: "ADMIN_ORDER",
                TargetUnit: "FIRE",
                OriginUnit: "LDRRMO",
                Title: "Deploy Fire Suppression Crew",
                Description: "Active kitchen structure fire at Barangay Uno.",
                Severity: "Critical",
                Category: "StructuralFire",
                LocationLabel: "Barangay Uno, Katipunan",
                Latitude: 8.5147,
                Longitude: 123.2842),
            admin.Id,
            admin.FullName,
            "127.0.0.1");

        var (success, error, _, updated) = await service.UpdateStatusAsync(
            fireOrder.Id.ToString(),
            new UpdateDispatchStatusRequest(
                Status: "DECLINED",
                RespondedByName: rhuResponder.FullName,
                DeclineReason: null,
                IsAutoDeclined: true),
            rhuResponder.Id,
            rhuResponder.FullName,
            "RHU");

        Assert.True(success, error);
        Assert.NotNull(updated);
        Assert.Equal("DECLINED", updated!.Status);
        Assert.True(updated.IsAutoDeclined);
        Assert.Equal(unitMismatch.RecommendedReason, updated.DeclineReason);
        Assert.Equal("Active kitchen structure fire at Barangay Uno.", updated.Description);
    }

    [Fact]
    public void ValidateAndSanitizeReason_StripsScriptHtmlControlChars_AndEnforcesMaxLength500()
    {
        var policy = new DispatchDeclinePolicyStrategy();
        DispatchAgencyApplicabilityResult applicable = policy.EvaluateApplicability("FIRE", "FIRE", "StructuralFire");

        string dirtyInput = "   <script>alert('xss')</script><b>Pump truck</b>\u0000\u0007 under\t\nrepair   ";
        string sanitized = policy.ValidateAndSanitizeReason(dirtyInput, isAutoDeclined: false, applicable);

        Assert.Equal("Pump truck under repair", sanitized);
        Assert.DoesNotContain("<script>", sanitized, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("<b>", sanitized, StringComparison.OrdinalIgnoreCase);

        string htmlBloatedValid = $"<div>{new string('R', 500)}</div>   ";
        string trimmedTo500 = policy.ValidateAndSanitizeReason(htmlBloatedValid, isAutoDeclined: false, applicable);
        Assert.Equal(500, trimmedTo500.Length);

        string over500 = new string('X', 501);
        Assert.Throws<ArgumentException>(() =>
            policy.ValidateAndSanitizeReason(over500, isAutoDeclined: false, applicable));
    }

    [Fact]
    public async Task DispatchRequestsController_MapsMissingDeclineReasonTo400_AndBlocksCrossAgencyManualDecline()
    {
        await using var db = CreateInMemoryDbContext();
        var admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.ctrl@resqtrack.gov.ph", "Admin Command");
        var fireResponder = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.FIRE, "fire.ctrl@resqtrack.gov.ph", "FO2 Dela Cruz");
        var rhuResponder = await SeedUserAsync(db, UserRole.Responder, ResponderUnitType.RHU, "rhu.ctrl@resqtrack.gov.ph", "Nurse Lim");
        var service = new DispatchRequestService(db, new AuditLogRepository(db), new UserRepository(db));

        DispatchRequestResponse fireOrder = await service.CreateAsync(
            new CreateDispatchRequest(
                Direction: "ADMIN_ORDER",
                TargetUnit: "FIRE",
                OriginUnit: "LDRRMO",
                Title: "Fire Hydrant Standby",
                Description: "Standby order near warehouse",
                Severity: "High",
                Category: "StructuralFire",
                LocationLabel: "Katipunan",
                Latitude: 8.5147,
                Longitude: 123.2842),
            admin.Id,
            admin.FullName,
            "127.0.0.1");

        DispatchRequestsController fireController = BuildController(service, fireResponder);
        BadRequestObjectResult badReq = Assert.IsType<BadRequestObjectResult>(
            await fireController.UpdateStatusAsync(
                fireOrder.Id.ToString(),
                new UpdateDispatchStatusRequest("DECLINED", fireResponder.FullName, DeclineReason: "no"),
                CancellationToken.None));

        string badReqJson = JsonSerializer.Serialize(badReq.Value);
        Assert.Contains("DECLINE_REASON_REQUIRED", badReqJson, StringComparison.Ordinal);

        DispatchRequestsController rhuController = BuildController(service, rhuResponder);
        ObjectResult forbidden = Assert.IsType<ObjectResult>(
            await rhuController.UpdateStatusAsync(
                fireOrder.Id.ToString(),
                new UpdateDispatchStatusRequest("DECLINED", rhuResponder.FullName, DeclineReason: "Manual attempt on another agency order"),
                CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, forbidden.StatusCode);
    }

    [Fact]
    public async Task AdversarialEdgeCases_RegexMetacharactersUnicodeAndSingleRowLookup()
    {
        var policy = new DispatchDeclinePolicyStrategy();
        var applicable = policy.EvaluateApplicability("FIRE", "FIRE", "StructuralFire");

        string metacharUnicodeReason = "[Engine-01] (100% full) .*+\\b — Población Niño detour";
        string sanitized = policy.ValidateAndSanitizeReason(metacharUnicodeReason, isAutoDeclined: false, applicable);
        Assert.Equal(metacharUnicodeReason, sanitized);

        await using var db = CreateInMemoryDbContext();
        var admin = await SeedUserAsync(db, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO, "admin.lookup@resqtrack.gov.ph", "Admin Lookup");
        var service = new DispatchRequestService(db, new AuditLogRepository(db), new UserRepository(db));

        DispatchRequestResponse created = await service.CreateAsync(
            new CreateDispatchRequest(
                Direction: "ADMIN_ORDER",
                TargetUnit: "PNP",
                OriginUnit: "LDRRMO",
                Title: "Single-Row Lookup Order",
                Description: "Traffic reroute checkpoint",
                Severity: "Medium",
                Category: "VehicularAccident",
                LocationLabel: "Brgy. Poblacion",
                Latitude: 8.5147,
                Longitude: 123.2842),
            admin.Id,
            admin.FullName,
            "127.0.0.1");

        DispatchRequestResponse? byId = await service.GetByIdOrCodeAsync(created.Id.ToString());
        DispatchRequestResponse? byCode = await service.GetByIdOrCodeAsync(created.RequestCode.ToLowerInvariant());
        DispatchRequestResponse? missing = await service.GetByIdOrCodeAsync("   ");

        Assert.NotNull(byId);
        Assert.NotNull(byCode);
        Assert.Equal(created.Id, byId!.Id);
        Assert.Equal(created.RequestCode, byCode!.RequestCode);
        Assert.Null(missing);
    }
}
