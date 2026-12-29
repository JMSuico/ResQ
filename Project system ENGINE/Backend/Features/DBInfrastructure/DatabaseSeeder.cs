// [Layer: Backend/DBInfrastructure]
// Responsibility: Minimal, idempotent operational bootstrap seeder for fresh ResQTrack databases.
// Seeds ONLY: (1) upload directories, (2) 1 fallback LDRRMO Admin if zero admins exist,
// (3) default field DutyUnits for dispatch allocation, and (4) core platform Settings.
// NEVER seeds phantom map fixtures, sample incident reports, sample dispatches, or fake demo accounts/biometrics.

using Microsoft.EntityFrameworkCore;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Helpers.Infrastructure;

namespace Backend.Features.DBInfrastructure;

public static class DatabaseSeeder
{
    public const string FallbackAdminEmail = "ldrrmo.admin@resqtrack.gov.ph";

    public static async Task SeedAsync(AppDbContext db, IWebHostEnvironment env, CancellationToken ct = default)
    {
        await db.Database.EnsureCreatedAsync(ct);

        EnsureUploadDirectoriesExist(env);

        await EnsureFallbackAdminSeededAsync(db, ct);
        await EnsureDefaultFieldUnitsSeededAsync(db, ct);
        await EnsureDefaultSettingsSeededAsync(db, ct);
    }

    public static List<DutyUnit> CreateDefaultFieldUnits() =>
    [
        new DutyUnit
        {
            UnitCode = "RHU-ALPHA",
            UnitName = "RHU Katipunan Emergency Medical Unit Alpha",
            Agency = ResponderUnitType.RHU,
            CommanderName = "Dr. Maria Clara Santos",
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5142,
            BaseLongitude = 123.2862,
            ContactHotline = string.Empty,
            ActivePersonnelCount = 6,
            ShiftSchedule = "08:00 - 20:00 (Alpha)"
        },
        new DutyUnit
        {
            UnitCode = "RHU-BRAVO",
            UnitName = "RHU Katipunan Mobile Trauma Unit Bravo",
            Agency = ResponderUnitType.RHU,
            CommanderName = "Dr. Rafael Gomez",
            Status = DutyStatus.Standby,
            BaseLatitude = 8.5150,
            BaseLongitude = 123.2870,
            ContactHotline = string.Empty,
            ActivePersonnelCount = 5,
            ShiftSchedule = "24/7 Standby"
        },
        new DutyUnit
        {
            UnitCode = "BFP-ENGINE-01",
            UnitName = "BFP Katipunan Fire Suppression Company 1",
            Agency = ResponderUnitType.FIRE,
            CommanderName = "Capt. Gabriel Mendoza",
            Status = DutyStatus.Standby,
            BaseLatitude = 8.5128,
            BaseLongitude = 123.2848,
            ContactHotline = string.Empty,
            ActivePersonnelCount = 8,
            ShiftSchedule = "24/7 Standby"
        },
        new DutyUnit
        {
            UnitCode = "PNP-SECTOR-01",
            UnitName = "PNP Katipunan Patrol Sector 1 Tactical Unit",
            Agency = ResponderUnitType.PNP,
            CommanderName = "Lt. Col. Arthur Pendelton",
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5160,
            BaseLongitude = 123.2835,
            ContactHotline = string.Empty,
            ActivePersonnelCount = 10,
            ShiftSchedule = "12-Hour Roving"
        }
    ];

    public static async Task<bool> EnsureDefaultFieldUnitsSeededAsync(AppDbContext? db, CancellationToken ct = default)
    {
        if (db is null || await db.DutyUnits.AnyAsync(ct))
            return false;

        await db.DutyUnits.AddRangeAsync(CreateDefaultFieldUnits(), ct);
        await db.SaveChangesAsync(ct);
        return true;
    }

    private static void EnsureUploadDirectoriesExist(IWebHostEnvironment env)
    {
        if (string.IsNullOrWhiteSpace(env?.ContentRootPath))
            return;

        Directory.CreateDirectory(Path.Combine(env.ContentRootPath, "server-data", "uploads", "captures"));
        Directory.CreateDirectory(Path.Combine(env.ContentRootPath, "server-data", "uploads", "reports"));
    }

    private static async Task EnsureFallbackAdminSeededAsync(AppDbContext db, CancellationToken ct)
    {
        bool hasAnyAdmin = await db.Users
            .AsNoTracking()
            .AnyAsync(u => u.Role == UserRole.LDRRMO_Admin && !u.IsDeleted, ct);

        if (hasAnyAdmin)
            return;

        string? bootstrapPassword = Environment.GetEnvironmentVariable("RESQTRACK_BOOTSTRAP_ADMIN_PASSWORD");
        if (string.IsNullOrWhiteSpace(bootstrapPassword))
            bootstrapPassword = "LdrrmoCommand@2026!";

        (string hash, string salt) = ScryptPasswordHelper.HashPassword(bootstrapPassword);

        await db.Users.AddAsync(new User
        {
            Email = FallbackAdminEmail,
            PasswordHash = hash,
            PasswordSalt = salt,
            FullName = "LDRRMO System Administrator",
            FirstName = "LDRRMO",
            Surname = "Administrator",
            DisplayName = "LDRRMO Admin",
            PhoneNumber = string.Empty,
            EmployeeOrResidentId = "LDRRMO-ADMIN-001",
            Province = "Zamboanga del Norte",
            CityOrMunicipality = "Katipunan",
            Barangay = "Poblacion Uno",
            StreetOrPurok = "Municipal Command Center",
            GovernmentIdType = "AgencyID",
            GovernmentIdNumber = "LDRRMO-ADMIN-001",
            ExecutiveDesignation = "Municipal DRRM Administrator",
            ClearanceLevel = "Level 5 - Executive",
            Role = UserRole.LDRRMO_Admin,
            Unit = ResponderUnitType.LDRRMO,
            Status = AccountStatus.Verified,
            FaceVerified = true,
            DepartmentOrBarangay = "LDRRMO Central Command - Katipunan",
            RankOrTitle = "System Administrator",
            IsDeleted = false
        }, ct);

        await db.SaveChangesAsync(ct);
    }

    private static async Task EnsureDefaultSettingsSeededAsync(AppDbContext db, CancellationToken ct)
    {
        Settings[] defaultSettings =
        [
            new() { Key = "EMERGENCY_BROADCAST_TICKER", Value = "NORMAL ADVISORY: All municipal response units active and on high alert.", Category = "Advisory", Description = "Public ticker displayed on civilian dashboard." },
            new() { Key = "AUTO_DISPATCH_PROXIMITY_KM", Value = "5.0", Category = "Triage", Description = "Maximum radius in kilometers for primary unit allocation recommendations." },
            new() { Key = "AUDIT_HASH_CHAINING_ENABLED", Value = "true", Category = "Security", Description = "Enforces cryptographic SHA-256 hash chains across audit records." },
            new() { Key = "broadcastRadius", Value = "5000", Category = "Platform", Description = "Emergency broadcast radius in meters." },
            new() { Key = "laplacianThreshold", Value = "70.0", Category = "Vision", Description = "Laplacian blur variance threshold for anti-spoofing quality gate." },
            new() { Key = "autoDispatchMode", Value = "semi-automatic", Category = "Dispatch", Description = "Incident unit auto-dispatch recommendation mode." },
            new() { Key = "audioChimesEnabled", Value = "true", Category = "Audio", Description = "Sound notification chimes for tactical incoming alarms." },
            new() { Key = "refreshIntervalSec", Value = "6", Category = "UI", Description = "Tactical dashboard and radar map polling cadence in seconds." },
            new() { Key = "highContrastHud", Value = "false", Category = "Accessibility", Description = "High-contrast HUD skin for field display visibility." }
        ];

        HashSet<string> existingKeys = (await db.Settings
            .AsNoTracking()
            .Select(s => s.Key)
            .ToListAsync(ct))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        List<Settings> missing = defaultSettings
            .Where(s => !existingKeys.Contains(s.Key))
            .ToList();

        if (missing.Count == 0)
            return;

        await db.Settings.AddRangeAsync(missing, ct);
        await db.SaveChangesAsync(ct);
    }
}
