using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Backend.Features.Api.DTOs;
using Backend.Features.Api.Hubs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;
using Backend.Features.Repositories.Implementations;
using Backend.Features.Services.Implementations;
using Backend.Features.Services.Interfaces;

namespace Backend.Tests;

public class MobilePortalAndSignalRTests
{
    private static AppDbContext CreateInMemoryDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"ResQMobileTests_{Guid.NewGuid():N}")
            .Options);

    private sealed class CapturingPublisher : ITacticalRealtimePublisher
    {
        public int ReportEvents { get; private set; }
        public int BeaconEvents { get; private set; }
        public int DispatchEvents { get; private set; }
        public int AlertEvents { get; private set; }
        public int DutyUnitEvents { get; private set; }

        public Task PublishReportUpdatedAsync(ReportResponse report, CancellationToken ct = default)
        {
            ReportEvents++;
            return Task.CompletedTask;
        }

        public Task PublishBeaconMovedAsync(TacticalBeaconMovedEvent beacon, ResponderVisibilityScope visibilityScope, Guid reporterId, CancellationToken ct = default)
        {
            BeaconEvents++;
            return Task.CompletedTask;
        }

        public Task PublishDispatchOrderChangedAsync(DispatchRequestResponse dispatch, CancellationToken ct = default)
        {
            DispatchEvents++;
            return Task.CompletedTask;
        }

        public Task PublishAlertBroadcastAsync(AlertResponse alert, CancellationToken ct = default)
        {
            AlertEvents++;
            return Task.CompletedTask;
        }

        public Task PublishDutyUnitStatusChangedAsync(DutyUnitResponse unit, CancellationToken ct = default)
        {
            DutyUnitEvents++;
            return Task.CompletedTask;
        }
    }

    [Fact]
    public async Task MobileLogin_RejectsLdrrmoAdmin_AndAllowsCivilianAndResponder()
    {
        await using var db = CreateInMemoryDb();
        var (adminHash, adminSalt) = ScryptPasswordHelper.HashPassword("AdminSecret1234!");
        var (civHash, civSalt) = ScryptPasswordHelper.HashPassword("CivilianSecret12!");
        var (respHash, respSalt) = ScryptPasswordHelper.HashPassword("ResponderSec123!");

        db.Users.AddRange(
            new User
            {
                Id = Guid.NewGuid(),
                Email = "admin.mobile@resqtrack.gov.ph",
                FullName = "Admin Mobile Test",
                PasswordHash = adminHash,
                PasswordSalt = adminSalt,
                Role = UserRole.LDRRMO_Admin,
                Unit = ResponderUnitType.LDRRMO,
                Status = AccountStatus.Verified,
                FaceVerified = true
            },
            new User
            {
                Id = Guid.NewGuid(),
                Email = "civ.mobile@resqtrack.gov.ph",
                FullName = "Civilian Mobile Test",
                PasswordHash = civHash,
                PasswordSalt = civSalt,
                Role = UserRole.Civilian,
                Unit = ResponderUnitType.None,
                Status = AccountStatus.Verified,
                FaceVerified = true
            },
            new User
            {
                Id = Guid.NewGuid(),
                Email = "rhu.mobile@resqtrack.gov.ph",
                FullName = "RHU Mobile Test",
                PasswordHash = respHash,
                PasswordSalt = respSalt,
                Role = UserRole.Responder,
                Unit = ResponderUnitType.RHU,
                Status = AccountStatus.Verified,
                FaceVerified = true
            });
        await db.SaveChangesAsync();

        var auth = new AuthService(
            new UserRepository(db),
            new SessionRepository(db),
            new AuditLogRepository(db),
            db: db);

        var adminResult = await auth.LoginAsync(
            new LoginRequest("admin.mobile@resqtrack.gov.ph", "AdminSecret1234!", PortalOrigin: "Mobile"),
            "127.0.0.1",
            "ResQTrackMobile/2.0");
        Assert.False(adminResult.Success);
        Assert.Contains("ADMIN_MOBILE_FORBIDDEN", adminResult.Error ?? string.Empty, StringComparison.OrdinalIgnoreCase);

        var civResult = await auth.LoginAsync(
            new LoginRequest("civ.mobile@resqtrack.gov.ph", "CivilianSecret12!", PortalOrigin: "Mobile"),
            "127.0.0.1",
            "ResQTrackMobile/2.0");
        Assert.True(civResult.Success);
        Assert.Equal(UserRole.Civilian, civResult.Session!.Role);

        var respResult = await auth.LoginAsync(
            new LoginRequest("rhu.mobile@resqtrack.gov.ph", "ResponderSec123!", PortalOrigin: "Mobile"),
            "127.0.0.1",
            "ResQTrackMobile/2.0");
        Assert.True(respResult.Success);
        Assert.Equal(UserRole.Responder, respResult.Session!.Role);
    }

    [Fact]
    public async Task CreateReportAsync_WithSameClientRequestId_IsIdempotentAndPublishesOnce()
    {
        await using var db = CreateInMemoryDb();
        var (hash, salt) = ScryptPasswordHelper.HashPassword("CivilianSecret12!");
        var reporterId = Guid.NewGuid();
        db.Users.Add(new User
        {
            Id = reporterId,
            Email = "offline.civ@resqtrack.gov.ph",
            FullName = "Offline Retry Civilian",
            PasswordHash = hash,
            PasswordSalt = salt,
            Role = UserRole.Civilian,
            Unit = ResponderUnitType.None,
            Status = AccountStatus.Verified,
            FaceVerified = true
        });
        await db.SaveChangesAsync();

        var publisher = new CapturingPublisher();
        var service = new ReportService(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            db: db,
            realtimePublisher: publisher);

        var idempotencyKey = Guid.NewGuid();
        var req = new CreateReportRequest(
            Title: "Motorcycle collision near Katipunan Plaza",
            Note: "Queued offline and retried on reconnect",
            Category: IncidentCategory.VehicularAccident,
            Severity: IncidentSeverity.High,
            Latitude: 8.5147,
            Longitude: 123.2842,
            GpsAccuracyMeters: 5.0,
            IsHardwareGeolocated: true,
            IsBlurry: false,
            RequiresManualVerification: false,
            LocationLabel: "Katipunan Poblacion",
            ImageDataUrl: null,
            ClientRequestId: idempotencyKey);

        string tempRoot = Path.Combine(Path.GetTempPath(), $"resq_reports_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            var first = await service.CreateReportAsync(reporterId, req, tempRoot);
            var second = await service.CreateReportAsync(reporterId, req, tempRoot);

            Assert.Equal(first.Id, second.Id);
            Assert.Equal(first.ReferenceCode, second.ReferenceCode);
            Assert.Equal(1, await db.Reports.CountAsync());
            Assert.Equal(1, publisher.ReportEvents);

            bool beaconOk = await service.RecordDistressBeaconAsync(
                first.Id,
                new DistressBeaconRequest(8.5150, 123.2845, 4.0, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), "Katipunan Center"));
            Assert.True(beaconOk);
            Assert.Equal(1, publisher.BeaconEvents);
        }
        finally
        {
            if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, true);
        }
    }

    [Fact]
    public async Task MobileService_RegistersDeactivatesDevices_AndBuildsRoleScopedBootstrap()
    {
        await using var db = CreateInMemoryDb();
        var (hash, salt) = ScryptPasswordHelper.HashPassword("ResponderSec123!");
        var responderId = Guid.NewGuid();
        db.Users.Add(new User
        {
            Id = responderId,
            Email = "rhu.boot@resqtrack.gov.ph",
            FullName = "Dr. Maria Clara Santos",
            PasswordHash = hash,
            PasswordSalt = salt,
            Role = UserRole.Responder,
            Unit = ResponderUnitType.RHU,
            Status = AccountStatus.Verified,
            FaceVerified = true
        });
        db.DutyUnits.Add(new DutyUnit
        {
            Id = Guid.NewGuid(),
            UnitCode = "RHU-ALPHA",
            UnitName = "RHU Alpha Ambulance",
            Agency = ResponderUnitType.RHU,
            CommanderName = "Dr. Santos",
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5142,
            BaseLongitude = 123.2862,
            ContactHotline = "",
            ShiftSchedule = "08:00-20:00"
        });
        db.Settings.Add(new Settings { Id = Guid.NewGuid(), Key = "refreshIntervalSec", Value = "10", Category = "System" });
        await db.SaveChangesAsync();

        var auth = new AuthService(new UserRepository(db), new SessionRepository(db), new AuditLogRepository(db), db: db);
        var responderOps = new RespondersService(new DutyUnitRepository(db), new IncidentFixtureRepository(db), new AuditLogRepository(db), db);

        var mobile = new MobileService(new MobileReadRepository(db), responderOps, auth);

        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            mobile.GetBootstrapAsync(responderId, UserRole.LDRRMO_Admin, ResponderUnitType.LDRRMO));

        var reg = await mobile.RegisterDeviceAsync(responderId, new RegisterMobileDeviceRequest("ExponentPushToken[abc123]", "android", "2.0.0"));
        Assert.True(reg.Registered);
        Assert.Equal(1, await db.UserDeviceTokens.CountAsync(t => t.IsActive));

        var bootstrap = await mobile.GetBootstrapAsync(responderId, UserRole.Responder, ResponderUnitType.RHU);
        Assert.NotNull(bootstrap);
        Assert.NotNull(bootstrap!.ActiveDutyUnit);
        Assert.Equal("RHU-ALPHA", bootstrap.ActiveDutyUnit!.UnitCode);
        Assert.Equal("10", bootstrap.Settings["refreshIntervalSec"]);

        bool deactivated = await mobile.DeactivateDeviceAsync(responderId, "ExponentPushToken[abc123]");
        Assert.True(deactivated);
        Assert.Equal(0, await db.UserDeviceTokens.CountAsync(t => t.IsActive));
    }

    [Fact]
    public async Task BiometricLogin_RejectsLdrrmoAdmin_OnMobilePortal()
    {
        await using var db = CreateInMemoryDb();
        var (adminHash, adminSalt) = ScryptPasswordHelper.HashPassword("AdminSecret1234!");
        float[] vector = [0.25f, 0.50f, 0.75f, 0.25f];

        db.Users.Add(new User
        {
            Id = Guid.NewGuid(),
            Email = "admin.bio.mobile@resqtrack.gov.ph",
            FullName = "Admin Bio Mobile Test",
            PasswordHash = adminHash,
            PasswordSalt = adminSalt,
            Role = UserRole.LDRRMO_Admin,
            Unit = ResponderUnitType.LDRRMO,
            Status = AccountStatus.Verified,
            FaceVerified = true
        });
        await db.SaveChangesAsync();

        var auth = new AuthService(new UserRepository(db), new SessionRepository(db), new AuditLogRepository(db), db: db);
        var result = await auth.BiometricLoginWithDetailsAsync(
            new BiometricLoginRequest(
                Email: "admin.bio.mobile@resqtrack.gov.ph",
                LiveDescriptorVector: vector,
                PortalOrigin: "Mobile"),
            "127.0.0.1",
            "ResQTrack-Mobile-Test");

        Assert.False(result.Success);
        Assert.Null(result.RawToken);
        Assert.Contains("ADMIN_MOBILE_FORBIDDEN", result.Error ?? string.Empty, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task RegisterDevice_RejectsWhitespaceToken_AndRebindsInactivePreviousOwner()
    {
        await using var db = CreateInMemoryDb();
        Guid firstOwnerId = Guid.NewGuid();
        Guid secondOwnerId = Guid.NewGuid();

        db.Users.AddRange(
            new User
            {
                Id = firstOwnerId,
                Email = "first.owner@resqtrack.gov.ph",
                FullName = "First Owner",
                PasswordHash = "hash",
                PasswordSalt = "salt",
                Role = UserRole.Civilian,
                Unit = ResponderUnitType.None,
                Status = AccountStatus.Verified,
                FaceVerified = true
            },
            new User
            {
                Id = secondOwnerId,
                Email = "second.owner@resqtrack.gov.ph",
                FullName = "Second Owner",
                PasswordHash = "hash",
                PasswordSalt = "salt",
                Role = UserRole.Civilian,
                Unit = ResponderUnitType.None,
                Status = AccountStatus.Verified,
                FaceVerified = true
            });
        db.UserDeviceTokens.Add(new UserDeviceToken
        {
            Id = Guid.NewGuid(),
            UserId = firstOwnerId,
            PushToken = "ExponentPushToken[rebind-1]",
            Platform = "android",
            AppVersion = "2.0.0",
            IsActive = false
        });
        await db.SaveChangesAsync();

        var auth = new AuthService(new UserRepository(db), new SessionRepository(db), new AuditLogRepository(db), db: db);
        var responderOps = new RespondersService(new DutyUnitRepository(db), new IncidentFixtureRepository(db), new AuditLogRepository(db), db);
        var mobile = new MobileService(new MobileReadRepository(db), responderOps, auth);

        await Assert.ThrowsAsync<ArgumentException>(() =>
            mobile.RegisterDeviceAsync(secondOwnerId, new RegisterMobileDeviceRequest("   ", "android", "2.0.0")));

        var rebound = await mobile.RegisterDeviceAsync(secondOwnerId, new RegisterMobileDeviceRequest("ExponentPushToken[rebind-1]", "android", "2.0.1"));
        Assert.True(rebound.Registered);

        var row = await db.UserDeviceTokens.IgnoreQueryFilters().SingleAsync(t => t.PushToken == "ExponentPushToken[rebind-1]");
        Assert.True(row.IsActive);
        Assert.Equal(secondOwnerId, row.UserId);
        Assert.Equal("2.0.1", row.AppVersion);
    }

    [Fact]
    public async Task CreateReport_EmptyClientRequestId_DoesNotDeduplicateDistinctSubmissions()
    {
        await using var db = CreateInMemoryDb();
        Guid civId = Guid.NewGuid();
        db.Users.Add(new User
        {
            Id = civId,
            Email = "civ.emptyguid@resqtrack.gov.ph",
            FullName = "Empty Guid Reporter",
            PasswordHash = "hash",
            PasswordSalt = "salt",
            Role = UserRole.Civilian,
            Unit = ResponderUnitType.None,
            Status = AccountStatus.Verified,
            FaceVerified = true
        });
        await db.SaveChangesAsync();

        var reports = new ReportService(
            new ReportRepository(db),
            new UserRepository(db),
            new AuditLogRepository(db),
            db: db,
            realtimePublisher: new CapturingPublisher());

        var req = new CreateReportRequest(
            Title: "Distinct Incident Submission",
            Note: "Testing Guid.Empty bypass",
            Category: IncidentCategory.MedicalEmergency,
            Severity: IncidentSeverity.Medium,
            Latitude: 8.5147,
            Longitude: 123.2842,
            GpsAccuracyMeters: 8.0,
            IsHardwareGeolocated: true,
            IsBlurry: false,
            RequiresManualVerification: false,
            LocationLabel: "Brgy. Dos, Katipunan",
            ImageDataUrl: null,
            ClientRequestId: Guid.Empty);

        string tempRoot = Path.Combine(Path.GetTempPath(), $"resq_reports_empty_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            var first = await reports.CreateReportAsync(civId, req, tempRoot);
            var second = await reports.CreateReportAsync(civId, req, tempRoot);

            Assert.NotEqual(first.Id, second.Id);
            Assert.Equal(2, await db.Reports.CountAsync());
        }
        finally
        {
            if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, true);
        }
    }

    [Fact]
    public async Task SignalRTacticalRealtimePublisher_SwallowsHubExceptionWithoutFailingCaller()
    {
        var publisher = new SignalRTacticalRealtimePublisher(
            new ThrowingHubContext(),
            NullLogger<SignalRTacticalRealtimePublisher>.Instance);

        var report = new ReportResponse(
            Id: Guid.NewGuid(),
            ReferenceCode: "RQ-TEST-001",
            ReporterId: Guid.NewGuid(),
            ReporterName: "Tester",
            ReporterRole: UserRole.Civilian,
            Title: "Resilience Check",
            Note: "Simulated offline transport",
            Category: IncidentCategory.VehicularAccident,
            Severity: IncidentSeverity.Critical,
            Status: ReportStatus.Reported,
            Latitude: 8.5147,
            Longitude: 123.2842,
            GpsAccuracyMeters: 5.0,
            IsHardwareGeolocated: true,
            IsBlurry: false,
            RequiresManualVerification: false,
            LocationLabel: "Katipunan",
            HasImage: false,
            ImageUrl: null,
            AllocatedUnitId: null,
            AllocatedUnitCode: null,
            CreatedAt: DateTime.UtcNow,
            VerifiedAt: null,
            ResolvedAt: null);

        Exception? caught = await Record.ExceptionAsync(() => publisher.PublishReportUpdatedAsync(report));
        Assert.Null(caught);
    }

    private sealed class ThrowingHubContext : IHubContext<TacticalHub>
    {
        public IHubClients Clients { get; } = new ThrowingHubClients();
        public IGroupManager Groups => throw new NotImplementedException();
    }

    private sealed class ThrowingHubClients : IHubClients
    {
        public IClientProxy All => new ThrowingClientProxy();
        public IClientProxy AllExcept(IReadOnlyList<string> excludedConnectionIds) => new ThrowingClientProxy();
        public IClientProxy Client(string connectionId) => new ThrowingClientProxy();
        public IClientProxy Clients(IReadOnlyList<string> connectionIds) => new ThrowingClientProxy();
        public IClientProxy Group(string groupName) => new ThrowingClientProxy();
        public IClientProxy GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) => new ThrowingClientProxy();
        public IClientProxy Groups(IReadOnlyList<string> groupNames) => new ThrowingClientProxy();
        public IClientProxy User(string userId) => new ThrowingClientProxy();
        public IClientProxy Users(IReadOnlyList<string> userIds) => new ThrowingClientProxy();
    }

    private sealed class ThrowingClientProxy : IClientProxy
    {
        public Task SendCoreAsync(string method, object?[] args, CancellationToken cancellationToken = default) =>
            Task.FromException(new InvalidOperationException("Simulated SignalR transport failure."));
    }
}
