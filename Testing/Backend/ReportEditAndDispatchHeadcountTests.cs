// [Layer: Testing/Backend]
// Responsibility: TDD regression suite for Submitted Report Edit (Strategy-governed) and Numeric Dispatch Responder Headcounts.
// Universal lambda expressions (=>). Zero hardcoded API keys. Zero emojis.

using Backend.Features.Api.Controllers;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Services.Implementations;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using ResQTrack.Backend.Features.Services.Standby;

namespace Backend.Tests;

public class ReportEditAndDispatchHeadcountTests
{
    private sealed class StubWebHostEnvironment : IWebHostEnvironment
    {
        public string ApplicationName { get; set; } = "Backend.Tests";
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string WebRootPath { get; set; } = Path.GetTempPath();
        public string EnvironmentName { get; set; } = "Testing";
        public string ContentRootPath { get; set; } = Path.GetTempPath();
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    private static AppDbContext CreateInMemoryDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"ResQTrack_EditDispatch_{Guid.NewGuid():N}")
            .Options);

    private static async Task<User> SeedUserAsync(
        AppDbContext db,
        string email,
        UserRole role = UserRole.Civilian,
        ResponderUnitType unit = ResponderUnitType.None)
    {
        var (hash, salt) = ScryptPasswordHelper.HashPassword("StrongPass123!@#");
        var user = new User
        {
            Email = email,
            FullName = $"{role} {unit}".Trim(),
            Role = role,
            Unit = unit,
            Status = AccountStatus.Verified,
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
        UserRole reporterRole = UserRole.Civilian,
        ReportStatus status = ReportStatus.Reported,
        string refCode = "RESQ-EDIT-001")
    {
        var report = new Report
        {
            ReferenceCode = refCode,
            ReporterId = reporterId,
            ReporterName = "Reporter",
            ReporterRole = reporterRole,
            Title = "Initial Collision Title",
            Note = "Initial scene note",
            Category = IncidentCategory.VehicularAccident,
            Severity = IncidentSeverity.Medium,
            Status = status,
            Latitude = 8.5147,
            Longitude = 123.2842,
            LocationLabel = "Katipunan Crossing",
            ReporterContactNumber = "09170000001",
            CreatedAt = DateTime.UtcNow.AddMinutes(-5)
        };
        db.Reports.Add(report);
        await db.SaveChangesAsync();
        return report;
    }

    [Fact]
    public async Task UpdateReportAsync_AllowsOwnerPendingReported_CivilianAndResponder_WithAuditAndImmutableFieldsPreserved()
    {
        using var db = CreateInMemoryDbContext();
        User civilian = await SeedUserAsync(db, "civ.edit@resqtrack.gov.ph", UserRole.Civilian);
        User responder = await SeedUserAsync(db, "resp.edit@resqtrack.gov.ph", UserRole.Responder, ResponderUnitType.PNP);

        Report civReport = await SeedReportAsync(db, civilian.Id, UserRole.Civilian, ReportStatus.Reported, "RESQ-EDIT-CIV");
        Report respReport = await SeedReportAsync(db, responder.Id, UserRole.Responder, ReportStatus.Reported, "RESQ-EDIT-RESP");

        var service = new ReportService(new ReportRepository(db), new UserRepository(db), new AuditLogRepository(db), db: db);

        var (civOk, civNotFound, civForbidden, civConflict, civErr, civUpdated) = await service.UpdateReportAsync(
            civReport.Id,
            new UpdateReportRequest(
                Title: "Updated Highway Collision",
                Note: "Two motorcycles and a tricycle involved",
                Category: IncidentCategory.MedicalEmergency,
                Severity: IncidentSeverity.High,
                LocationLabel: "Poblacion Boulevard",
                ReporterContactNumber: "09171112222",
                EditReason: "Clarified vehicles and exact street"),
            civilian.Id,
            UserRole.Civilian);

        Assert.True(civOk, civErr);
        Assert.False(civNotFound);
        Assert.False(civForbidden);
        Assert.False(civConflict);
        Assert.NotNull(civUpdated);
        Assert.Equal("Updated Highway Collision", civUpdated!.Title);
        Assert.Equal(IncidentCategory.MedicalEmergency, civUpdated.Category);
        Assert.Equal(IncidentSeverity.High, civUpdated.Severity);
        Assert.Equal("Poblacion Boulevard", civUpdated.LocationLabel);
        Assert.Equal("09171112222", civUpdated.ReporterContactNumber);
        Assert.Equal(1, civUpdated.EditCount);
        Assert.NotNull(civUpdated.LastEditedAtUtc);
        Assert.Equal("RESQ-EDIT-CIV", civUpdated.ReferenceCode);
        Assert.Equal(ReportStatus.Reported, civUpdated.Status);
        Assert.Equal(civilian.Id, civUpdated.ReporterId);

        var (respOk, _, respForbidden, respConflict, respErr, respUpdated) = await service.UpdateReportAsync(
            respReport.Id,
            new UpdateReportRequest(
                Title: "Updated PNP Field Log",
                Note: "Traffic rerouted via market road",
                EditReason: "Added traffic note"),
            responder.Id,
            UserRole.Responder);

        Assert.True(respOk, respErr);
        Assert.False(respForbidden);
        Assert.False(respConflict);
        Assert.NotNull(respUpdated);
        Assert.Equal(1, respUpdated!.EditCount);
        Assert.Equal(2, await db.AuditLogs.CountAsync(a => a.Action == "REPORT_EDITED"));
    }

    [Fact]
    public async Task UpdateReportAsync_BlocksOtherReporterAndNonPendingReporter_AndAllowsAdminUntilTerminal()
    {
        using var db = CreateInMemoryDbContext();
        User owner = await SeedUserAsync(db, "owner.edit@resqtrack.gov.ph", UserRole.Civilian);
        User stranger = await SeedUserAsync(db, "stranger.edit@resqtrack.gov.ph", UserRole.Civilian);
        User admin = await SeedUserAsync(db, "admin.edit@resqtrack.gov.ph", UserRole.LDRRMO_Admin);

        Report verifiedReport = await SeedReportAsync(db, owner.Id, UserRole.Civilian, ReportStatus.Verified, "RESQ-EDIT-VER");
        Report closedReport = await SeedReportAsync(db, owner.Id, UserRole.Civilian, ReportStatus.Closed, "RESQ-EDIT-CLS");

        var service = new ReportService(new ReportRepository(db), new UserRepository(db), new AuditLogRepository(db), db: db);

        var (strangerOk, _, strangerForbidden, _, _, _) = await service.UpdateReportAsync(
            verifiedReport.Id,
            new UpdateReportRequest("Tampered Title"),
            stranger.Id,
            UserRole.Civilian);
        Assert.False(strangerOk);
        Assert.True(strangerForbidden);

        var (ownerVerifiedOk, _, ownerVerifiedForbidden, _, _, _) = await service.UpdateReportAsync(
            verifiedReport.Id,
            new UpdateReportRequest("Late Owner Edit"),
            owner.Id,
            UserRole.Civilian);
        Assert.False(ownerVerifiedOk);
        Assert.True(ownerVerifiedForbidden);

        var (adminVerifiedOk, _, adminForbidden, adminConflict, adminErr, adminUpdated) = await service.UpdateReportAsync(
            verifiedReport.Id,
            new UpdateReportRequest("Admin Corrected Title", Severity: IncidentSeverity.Critical),
            admin.Id,
            UserRole.LDRRMO_Admin);
        Assert.True(adminVerifiedOk, adminErr);
        Assert.False(adminForbidden);
        Assert.False(adminConflict);
        Assert.Equal("Admin Corrected Title", adminUpdated!.Title);
        Assert.Equal(IncidentSeverity.Critical, adminUpdated.Severity);

        var (closedOk, _, _, closedConflict, _, _) = await service.UpdateReportAsync(
            closedReport.Id,
            new UpdateReportRequest("Terminal Edit Attempt"),
            admin.Id,
            UserRole.LDRRMO_Admin);
        Assert.False(closedOk);
        Assert.True(closedConflict);
    }

    [Fact]
    public async Task ReportsController_UpdateReportAsync_MapsHttpStatusCodesCorrectly()
    {
        using var db = CreateInMemoryDbContext();
        User owner = await SeedUserAsync(db, "ctrl.owner@resqtrack.gov.ph", UserRole.Civilian);
        User stranger = await SeedUserAsync(db, "ctrl.stranger@resqtrack.gov.ph", UserRole.Civilian);
        User admin = await SeedUserAsync(db, "ctrl.admin@resqtrack.gov.ph", UserRole.LDRRMO_Admin);

        Report pendingReport = await SeedReportAsync(db, owner.Id, UserRole.Civilian, ReportStatus.Reported, "RESQ-CTRL-1");
        Report resolvedReport = await SeedReportAsync(db, owner.Id, UserRole.Civilian, ReportStatus.Resolved, "RESQ-CTRL-2");

        var service = new ReportService(new ReportRepository(db), new UserRepository(db), new AuditLogRepository(db), db: db);
        var controller = new ReportsController(service, new StubWebHostEnvironment())
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };

        Assert.IsType<UnauthorizedObjectResult>(
            await controller.UpdateReportAsync(pendingReport.Id, new UpdateReportRequest("No Auth"), CancellationToken.None));

        controller.HttpContext.Items["UserRole"] = UserRole.Civilian;
        controller.HttpContext.Items["UserId"] = owner.Id;
        Assert.IsType<NotFoundObjectResult>(
            await controller.UpdateReportAsync(Guid.NewGuid(), new UpdateReportRequest("Missing"), CancellationToken.None));
        Assert.IsType<BadRequestObjectResult>(
            await controller.UpdateReportAsync(pendingReport.Id, new UpdateReportRequest("ab"), CancellationToken.None));
        Assert.IsType<OkObjectResult>(
            await controller.UpdateReportAsync(pendingReport.Id, new UpdateReportRequest("Valid Updated Title"), CancellationToken.None));

        controller.HttpContext.Items["UserId"] = stranger.Id;
        var forbiddenResult = Assert.IsType<ObjectResult>(
            await controller.UpdateReportAsync(pendingReport.Id, new UpdateReportRequest("Forbidden Edit"), CancellationToken.None));
        Assert.Equal(StatusCodes.Status403Forbidden, forbiddenResult.StatusCode);

        controller.HttpContext.Items["UserRole"] = UserRole.LDRRMO_Admin;
        controller.HttpContext.Items["UserId"] = admin.Id;
        Assert.IsType<ConflictObjectResult>(
            await controller.UpdateReportAsync(resolvedReport.Id, new UpdateReportRequest("Closed Edit"), CancellationToken.None));
    }

    [Fact]
    public async Task TriageService_AllocateAndModifyDeploy_PersistAndUpdateClampedResponderHeadcounts()
    {
        using var db = CreateInMemoryDbContext();
        User admin = await SeedUserAsync(db, "triage.headcount@resqtrack.gov.ph", UserRole.LDRRMO_Admin);
        var rhuUnit = new DutyUnit
        {
            UnitCode = "RHU-ALPHA",
            UnitName = "Katipunan RHU Team Alpha",
            Agency = ResponderUnitType.RHU,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5147,
            BaseLongitude = 123.2842
        };
        var pnpUnit = new DutyUnit
        {
            UnitCode = "PNP-SECTOR-01",
            UnitName = "Katipunan PNP Patrol",
            Agency = ResponderUnitType.PNP,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5150,
            BaseLongitude = 123.2848
        };
        db.DutyUnits.AddRange(rhuUnit, pnpUnit);
        await db.SaveChangesAsync();

        Report report = await SeedReportAsync(db, admin.Id, UserRole.Civilian, ReportStatus.Verified, "RESQ-HEAD-001");

        var reportService = new ReportService(new ReportRepository(db), new UserRepository(db), new AuditLogRepository(db), db: db);
        var triageService = new TriageService(
            new ReportRepository(db),
            new DutyUnitRepository(db),
            new IncidentFixtureRepository(db),
            new AuditLogRepository(db),
            new UserRepository(db),
            db: db);

        var (allocOk, allocErr) = await triageService.AllocateUnitsWithHeadcountAsync(
            report.Id,
            admin.Id,
            [rhuUnit.Id, pnpUnit.Id],
            append: true,
            new Dictionary<Guid, int>
            {
                [rhuUnit.Id] = 6,
                [pnpUnit.Id] = 99
            });
        Assert.True(allocOk, allocErr);

        List<DispatchedUnitSummaryDto> dispatched = await reportService.GetDispatchedUnitsAsync(report.Id);
        Assert.Equal(2, dispatched.Count);
        Assert.Equal(6, dispatched.First(u => u.UnitId == rhuUnit.Id).RequestedResponderCount);
        Assert.Equal(50, dispatched.First(u => u.UnitId == pnpUnit.Id).RequestedResponderCount);

        var (modOk, _, modErr, modResult) = await triageService.ModifyDeployAsync(
            report.Id,
            admin.Id,
            new ModifyDeployRequest(UnitResponderCounts: new Dictionary<Guid, int> { [rhuUnit.Id] = 9 }));
        Assert.True(modOk, modErr);
        Assert.NotNull(modResult);
        Assert.Empty(modResult!.CancelledUnitIds);
        Assert.Equal(2, modResult.ActiveDispatchedUnits.Count);
        Assert.Equal(9, modResult.ActiveDispatchedUnits.First(u => u.UnitId == rhuUnit.Id).RequestedResponderCount);
    }

    [Fact]
    public async Task DispatchRequestService_CreateAsync_ClampsRequestedResponderCount()
    {
        using var db = CreateInMemoryDbContext();
        User pnpUser = await SeedUserAsync(db, "pnp.req@resqtrack.gov.ph", UserRole.Responder, ResponderUnitType.PNP);

        var service = new DispatchRequestService(
            db,
            new AuditLogRepository(db),
            new UserRepository(db),
            new ReportRepository(db),
            new DutyUnitRepository(db));

        DispatchRequestResponse createdHigh = await service.CreateAsync(
            new CreateDispatchRequest(
                Direction: "MEDIC_REQUEST",
                TargetUnit: "LDRRMO",
                OriginUnit: "PNP",
                Title: "Backup 80",
                RequestedResponderCount: 80),
            pnpUser.Id,
            pnpUser.FullName,
            "127.0.0.1");

        DispatchRequestResponse createdLow = await service.CreateAsync(
            new CreateDispatchRequest(
                Direction: "MEDIC_REQUEST",
                TargetUnit: "LDRRMO",
                OriginUnit: "PNP",
                Title: "Backup 0",
                RequestedResponderCount: 0),
            pnpUser.Id,
            pnpUser.FullName,
            "127.0.0.1");

        Assert.Equal(50, createdHigh.RequestedResponderCount);
        Assert.Equal(1, createdLow.RequestedResponderCount);
    }

    [Fact]
    public async Task ClaudeAutoDispatchResponderStrategy_SupportsMultipleUnitsPerAgency_WhilePreservingDefaultSingleUnit()
    {
        using var db = CreateInMemoryDbContext();
        User admin = await SeedUserAsync(db, "ai.multi@resqtrack.gov.ph", UserRole.LDRRMO_Admin);

        var rhu1 = new DutyUnit
        {
            UnitCode = "RHU-1",
            UnitName = "RHU Team 1",
            Agency = ResponderUnitType.RHU,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5147,
            BaseLongitude = 123.2842
        };
        var rhu2 = new DutyUnit
        {
            UnitCode = "RHU-2",
            UnitName = "RHU Team 2",
            Agency = ResponderUnitType.RHU,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5152,
            BaseLongitude = 123.2845
        };
        var fire1 = new DutyUnit
        {
            UnitCode = "BFP-1",
            UnitName = "Fire Engine 1",
            Agency = ResponderUnitType.FIRE,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5160,
            BaseLongitude = 123.2850
        };
        db.DutyUnits.AddRange(rhu1, rhu2, fire1);
        await db.SaveChangesAsync();

        Report reportMulti = await SeedReportAsync(db, admin.Id, UserRole.Civilian, ReportStatus.Verified, "RESQ-AI-MULTI");
        Report reportDefault = await SeedReportAsync(db, admin.Id, UserRole.Civilian, ReportStatus.Verified, "RESQ-AI-DEF");

        var strategy = new ClaudeAutoDispatchResponderStrategy(db);

        StandbyAutoDispatchResult multiRes = await strategy.SelectAndDispatchOptimalUnitAsync(
            new StandbyAutoDispatchRequest(
                IncidentLat: 8.5147,
                IncidentLng: 123.2842,
                ApplyDispatch: true,
                TargetReportId: reportMulti.Id,
                AgencyUnitCounts: new Dictionary<string, int> { ["RHU"] = 2 },
                RequestedResponderCount: 4));

        Assert.True(multiRes.Success);
        Assert.NotNull(multiRes.DispatchedUnits);
        Assert.Equal(2, multiRes.DispatchedUnits!.Count);
        Assert.All(multiRes.DispatchedUnits, u => Assert.Equal("RHU", u.AgencyType));

        List<DispatchRequestRecord> createdRecords = await db.DispatchRequests
            .Where(d => d.IncidentId == reportMulti.Id)
            .ToListAsync();
        Assert.Equal(2, createdRecords.Count);
        Assert.All(createdRecords, d => Assert.Equal(4, d.RequestedResponderCount));

        // Reset RHU-1 back to OnDuty to test default 1-unit-per-agency behavior when AgencyUnitCounts is null
        rhu1.Status = DutyStatus.OnDuty;
        await db.SaveChangesAsync();

        StandbyAutoDispatchResult defaultRes = await strategy.SelectAndDispatchOptimalUnitAsync(
            new StandbyAutoDispatchRequest(
                IncidentLat: 8.5147,
                IncidentLng: 123.2842,
                ApplyDispatch: true,
                TargetReportId: reportDefault.Id,
                RequestedAgencies: ["RHU", "RHU"]));

        Assert.True(defaultRes.Success);
        Assert.NotNull(defaultRes.DispatchedUnits);
        Assert.Single(defaultRes.DispatchedUnits!);
    }

    [Fact]
    public async Task UpdateReportAsync_AdversarialInputs_RejectsXssWhitespaceOversizedInvalidEnums_AndPreservesUnicodeMetachars()
    {
        using var db = CreateInMemoryDbContext();
        User owner = await SeedUserAsync(db, "adv.owner@resqtrack.gov.ph", UserRole.Civilian);
        Report report = await SeedReportAsync(db, owner.Id, UserRole.Civilian, ReportStatus.Reported, "RESQ-ADV-1");
        var service = new ReportService(new ReportRepository(db), new UserRepository(db), new AuditLogRepository(db), db: db);

        var (xssOk, _, _, _, xssErr, _) = await service.UpdateReportAsync(
            report.Id,
            new UpdateReportRequest("<script>alert(1)</script>"),
            owner.Id,
            UserRole.Civilian);
        Assert.False(xssOk);
        Assert.Contains("3", xssErr ?? string.Empty);

        var (wsOk, _, _, _, _, _) = await service.UpdateReportAsync(
            report.Id,
            new UpdateReportRequest("   "),
            owner.Id,
            UserRole.Civilian);
        Assert.False(wsOk);

        var (longOk, _, _, _, _, _) = await service.UpdateReportAsync(
            report.Id,
            new UpdateReportRequest(new string('A', 201)),
            owner.Id,
            UserRole.Civilian);
        Assert.False(longOk);

        var (badCatOk, _, _, _, badCatErr, _) = await service.UpdateReportAsync(
            report.Id,
            new UpdateReportRequest("Valid Title", Category: (IncidentCategory)999),
            owner.Id,
            UserRole.Civilian);
        Assert.False(badCatOk);
        Assert.Contains("category", badCatErr ?? string.Empty, StringComparison.OrdinalIgnoreCase);

        var (badSevOk, _, _, _, badSevErr, _) = await service.UpdateReportAsync(
            report.Id,
            new UpdateReportRequest("Valid Title", Severity: (IncidentSeverity)(-1)),
            owner.Id,
            UserRole.Civilian);
        Assert.False(badSevOk);
        Assert.Contains("severity", badSevErr ?? string.Empty, StringComparison.OrdinalIgnoreCase);

        var (metaOk, _, _, _, metaErr, metaUpdated) = await service.UpdateReportAsync(
            report.Id,
            new UpdateReportRequest(
                Title: "[Urgent] (Fire)* \\Sector-1 — Katipunan",
                Note: "SQL wildcard % _ and quotes ' \" intact after <script>xss</script>",
                LocationLabel: "Brgy. Dos [Purok 2]",
                EditReason: "Metacharacter & XSS guard check"),
            owner.Id,
            UserRole.Civilian);
        Assert.True(metaOk, metaErr);
        Assert.Equal("[Urgent] (Fire)* \\Sector-1 — Katipunan", metaUpdated!.Title);
        Assert.DoesNotContain("<script>", metaUpdated.Note, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("% _", metaUpdated.Note);
    }

    [Fact]
    public async Task ClaudeAutoDispatchResponderStrategy_AdversarialAgencyCounts_SkipsZeroNegativeAndLdrrmo()
    {
        using var db = CreateInMemoryDbContext();
        User admin = await SeedUserAsync(db, "adv.ai@resqtrack.gov.ph", UserRole.LDRRMO_Admin);

        var rhu = new DutyUnit
        {
            UnitCode = "RHU-ADV",
            UnitName = "RHU Adv",
            Agency = ResponderUnitType.RHU,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5147,
            BaseLongitude = 123.2842
        };
        var pnp = new DutyUnit
        {
            UnitCode = "PNP-ADV",
            UnitName = "PNP Adv",
            Agency = ResponderUnitType.PNP,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5148,
            BaseLongitude = 123.2843
        };
        var fire = new DutyUnit
        {
            UnitCode = "FIRE-ADV",
            UnitName = "Fire Adv",
            Agency = ResponderUnitType.FIRE,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5160,
            BaseLongitude = 123.2855
        };
        db.DutyUnits.AddRange(rhu, pnp, fire);
        await db.SaveChangesAsync();

        Report report = await SeedReportAsync(db, admin.Id, UserRole.Civilian, ReportStatus.Verified, "RESQ-ADV-AI");
        var strategy = new ClaudeAutoDispatchResponderStrategy(db);

        StandbyAutoDispatchResult res = await strategy.SelectAndDispatchOptimalUnitAsync(
            new StandbyAutoDispatchRequest(
                IncidentLat: 8.5147,
                IncidentLng: 123.2842,
                ApplyDispatch: true,
                TargetReportId: report.Id,
                AgencyUnitCounts: new Dictionary<string, int>
                {
                    ["RHU"] = 0,
                    ["PNP"] = -3,
                    ["LDRRMO"] = 2,
                    ["FIRE"] = 1
                },
                RequestedResponderCount: 3));

        Assert.True(res.Success);
        Assert.NotNull(res.DispatchedUnits);
        Assert.Single(res.DispatchedUnits!);
        Assert.Equal("FIRE", res.DispatchedUnits![0].AgencyType);
    }

    [Fact]
    public async Task TriageService_ModifyDeploy_IgnoresNonPositiveResponderCounts_WithoutCorruptingActiveHeadcount()
    {
        using var db = CreateInMemoryDbContext();
        User admin = await SeedUserAsync(db, "adv.triage@resqtrack.gov.ph", UserRole.LDRRMO_Admin);
        var rhu = new DutyUnit
        {
            UnitCode = "RHU-KEEP",
            UnitName = "RHU Keep",
            Agency = ResponderUnitType.RHU,
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5147,
            BaseLongitude = 123.2842
        };
        db.DutyUnits.Add(rhu);
        await db.SaveChangesAsync();

        Report report = await SeedReportAsync(db, admin.Id, UserRole.Civilian, ReportStatus.Verified, "RESQ-ADV-TR");
        var triageService = new TriageService(
            new ReportRepository(db),
            new DutyUnitRepository(db),
            new IncidentFixtureRepository(db),
            new AuditLogRepository(db),
            new UserRepository(db),
            db: db);

        var (ok1, err1) = await triageService.AllocateUnitWithHeadcountAsync(report.Id, admin.Id, rhu.Id, 6);
        Assert.True(ok1, err1);

        var (ok2, _, err2, modRes) = await triageService.ModifyDeployAsync(
            report.Id,
            admin.Id,
            new ModifyDeployRequest(UnitResponderCounts: new Dictionary<Guid, int> { [rhu.Id] = -5 }));
        Assert.True(ok2, err2);
        Assert.Single(modRes!.ActiveDispatchedUnits);
        Assert.Equal(6, modRes.ActiveDispatchedUnits[0].RequestedResponderCount);
    }
}
