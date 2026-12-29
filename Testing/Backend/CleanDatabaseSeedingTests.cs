// [Layer: Testing/Backend]
// Responsibility: Regression guards verifying that minimal operational bootstrap seeding leaves a clean database
// free of phantom map pointers, fake demo responder/civilian accounts, fake biometrics, and dummy PNG files,
// while preserving operational DutyUnits, Settings, and a single fallback Admin only when zero admins exist.

using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.DBInfrastructure;
using Xunit;

namespace Backend.Tests;

public sealed class CleanDatabaseSeedingTests
{
    private sealed class TempHostEnvironment(string contentRootPath) : IWebHostEnvironment
    {
        public string ApplicationName { get; set; } = "ResQTrack.Tests";
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string WebRootPath { get; set; } = contentRootPath;
        public string EnvironmentName { get; set; } = "Testing";
        public string ContentRootPath { get; set; } = contentRootPath;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    [Fact]
    public async Task DatabaseSeeder_EmptyDatabase_SeedsOnlyMinimalOperationalBootstrap_AndZeroPhantomPointers()
    {
        string tempRoot = Path.Combine(Path.GetTempPath(), $"resqtrack-clean-seed-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            DbContextOptions<AppDbContext> options = new DbContextOptionsBuilder<AppDbContext>()
                .UseInMemoryDatabase($"CleanSeed_{Guid.NewGuid():N}")
                .Options;

            await using AppDbContext db = new(options);
            await DatabaseSeeder.SeedAsync(db, new TempHostEnvironment(tempRoot));

            // Zero phantom map data or fake biometric templates
            Assert.Empty(await db.IncidentFixtures.ToListAsync());
            Assert.Empty(await db.Reports.ToListAsync());
            Assert.Empty(await db.DispatchRequests.ToListAsync());
            Assert.Empty(await db.BiometricEnrollments.ToListAsync());

            // Only 1 fallback Admin (no fake demo responder/civilian accounts)
            List<User> users = await db.Users.ToListAsync();
            User fallbackAdmin = Assert.Single(users);
            Assert.Equal(DatabaseSeeder.FallbackAdminEmail, fallbackAdmin.Email);
            Assert.Equal(UserRole.LDRRMO_Admin, fallbackAdmin.Role);

            // Operational field units and core platform settings remain ready
            Assert.Equal(4, await db.DutyUnits.CountAsync());
            Assert.Equal(9, await db.Settings.CountAsync());

            // Upload directories exist without dummy PNG files
            Assert.True(Directory.Exists(Path.Combine(tempRoot, "server-data", "uploads", "captures")));
            Assert.True(Directory.Exists(Path.Combine(tempRoot, "server-data", "uploads", "reports")));
            Assert.False(File.Exists(Path.Combine(tempRoot, "server-data", "uploads", "reports", "sample_accident.png")));
            Assert.False(File.Exists(Path.Combine(tempRoot, "server-data", "uploads", "captures", "sample_id.png")));
        }
        finally
        {
            if (Directory.Exists(tempRoot))
                Directory.Delete(tempRoot, recursive: true);
        }
    }

    [Fact]
    public async Task DatabaseSeeder_WhenCustomAdminExists_DoesNotInjectFallbackAdmin()
    {
        string tempRoot = Path.Combine(Path.GetTempPath(), $"resqtrack-custom-admin-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        try
        {
            DbContextOptions<AppDbContext> options = new DbContextOptionsBuilder<AppDbContext>()
                .UseInMemoryDatabase($"CustomAdminSeed_{Guid.NewGuid():N}")
                .Options;

            await using AppDbContext db = new(options);
            db.Users.Add(new User
            {
                Email = "owner.admin@resqtrack.local",
                PasswordHash = "hash",
                PasswordSalt = "salt",
                FullName = "Owner Admin",
                Role = UserRole.LDRRMO_Admin,
                Unit = ResponderUnitType.LDRRMO,
                Status = AccountStatus.Verified,
                FaceVerified = true
            });
            await db.SaveChangesAsync();

            await DatabaseSeeder.SeedAsync(db, new TempHostEnvironment(tempRoot));

            List<User> users = await db.Users.ToListAsync();
            User onlyUser = Assert.Single(users);
            Assert.Equal("owner.admin@resqtrack.local", onlyUser.Email);
            Assert.Equal(4, await db.DutyUnits.CountAsync());
            Assert.Equal(9, await db.Settings.CountAsync());
        }
        finally
        {
            if (Directory.Exists(tempRoot))
                Directory.Delete(tempRoot, recursive: true);
        }
    }
}
