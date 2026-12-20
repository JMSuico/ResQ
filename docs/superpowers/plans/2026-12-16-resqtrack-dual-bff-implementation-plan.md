# ResQTrack Dual-BFF Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement and verify Option B Logical Dual-BFF hardening inside the existing `.NET 10` Backend (`:1999`) and align `ResQTrackMobileV2` TypeScript contracts with slim SQL-projected mobile payloads while preserving 100% of Web BFF contracts (`:1996`, `:1997`, `:1998`).

**Architecture:** Both Web BFF and Mobile BFF share PostgreSQL 16 (`:5432`), Redis 7 (`:6379`), SignalR `/hubs/tactical`, Repositories (`Features/Repositories/`), and Domain Services (`Features/Services/`). A new `IMobileReadRepository` / `MobileReadRepository` executes SQL-side filtering, `Take(50)` capping, direct DTO projection, 6-key Settings allowlisting, and scalar `COUNT(*)` unread-alert queries so `MobileService` never injects `AppDbContext` or hydrates heavyweight Web DTOs (`ReportResponse`, `DispatchRequestResponse`, `AlertResponse`, `SessionResponse`).

**Tech Stack:** C# 13, .NET 10 (`net10.0`), ASP.NET Core Web API, EF Core 10 (Npgsql / SqlServer / InMemory for unit tests), SignalR, xUnit 2.9.3, React Native 0.88 / Expo ~58, TypeScript ~6.0.3, `expo-sqlite`.

**Spec:** `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\docs\superpowers\specs\2026-12-16-resqtrack-dual-bff-architecture-design.md`

## Global Constraints

- Option B Logical Dual-BFF inside `Project system ENGINE/Backend` (`:1999`); do NOT create a separate backend service or break `:1996`, `:1997`, `:1998` Web BFF routes/DTOs.
- Universal Lambda Expressions (`=>`) across Backend Repositories, Services, and Controllers; universal arrow lambdas (`=>`) and zero `any` in `ResQTrackMobileV2`.
- Zero emojis anywhere in source files, docs, or tests.
- Web DTO preservation lock: `ReportResponse` (54 core properties + `DispatchedUnits` + `PoliceBlotters` = 56 properties), `DispatchRequestResponse` (22 properties), `UserDetailResponse` (69 properties), `AuditLog` (`PreviousHash`/`CurrentHash`), `AnalyticsSummaryResponse`, `HeatmapMatrixResponse`, `RoleAnalyticsDashboardResponse`, `StandbyCandidateScoreDto`, and Web `SessionResponse` remain untouched.
- Mobile BFF payload limits: `MobileSessionDto` omits `TargetDashboardUrl`, `ValidationLayers`, `BiometricStrategyUsed`; `MobileIncidentSummaryDto` projects `<= 50` rows in SQL before projection (19 lean UI fields, omitting Roboflow/Claude forensics, IPs, and nested blotters); `MobileDispatchSummaryDto` filters by unit and active statuses in SQL (`<= 50` rows, omitting `IpAddress` and history); `MobileSettings` returns ONLY the 6 allowlisted keys (`refreshIntervalSec`, `broadcastRadius`, `laplacianThreshold`, `audioChimesEnabled`, `highContrastHud`, `EMERGENCY_BROADCAST_TICKER`); `UnreadAlertCount` uses SQL `CountAsync` directly.
- Fail-closed security: `LDRRMO_Admin` receives HTTP `403` with `code = "ADMIN_MOBILE_FORBIDDEN"` across `SessionVerificationMiddleware` (`X-Client-Portal: Mobile`), `AuthController` (`PortalOrigin: "Mobile"`), `MobileController`, and `MobileService`.

---

## File Structure Map

| File Path | Action | Responsibility |
|---|---|---|
| `ResQ/Testing/Backend/DualBffContractRegressionTests.cs` | Create | Wave 2 TDD suite locking Web DTO schemas and verifying Mobile BFF slim projections, SQL caps, 6-key allowlist, SQL unread count, and `ADMIN_MOBILE_FORBIDDEN`. |
| `ResQ/Project system ENGINE/Backend/Features/Api/DTOs/MobileDtos.cs` | Modify | Define `MobileSessionDto`, `MobileIncidentSummaryDto`, `MobileDispatchSummaryDto`, and update `MobileBootstrapResponse`. |
| `ResQ/Project system ENGINE/Backend/Features/Repositories/Interfaces/IMobileReadRepository.cs` | Create | Data-access contract for SQL-projected mobile incidents, active unit dispatches, 6-key allowlisted settings, SQL unread alert count, and device token persistence. |
| `ResQ/Project system ENGINE/Backend/Features/Repositories/Implementations/MobileReadRepository.cs` | Create | EF Core implementation executing `AsNoTracking()`, `Where(...)`, `Take(50)`, `Select(...)`, `CountAsync(...)`, and `UserDeviceTokens` upserts/deactivations. |
| `ResQ/Project system ENGINE/Backend/Program.cs` | Modify | Register `IMobileReadRepository` -> `MobileReadRepository` in DI container. |
| `ResQ/Project system ENGINE/Backend/Features/Services/Implementations/MobileService.cs` | Modify | Remove `AppDbContext` injection and Web service hydration; compose `MobileBootstrapResponse` strictly via `IMobileReadRepository`, `IAuthService`, and `IResponderOpsService`. |
| `ResQ/Testing/Backend/MobilePortalAndSignalRTests.cs` | Modify | Update `MobileService` constructor call sites and add assertions for `MobileSessionDto`, `MobileIncidentSummaryDto`, `MobileDispatchSummaryDto`, and 6-key allowlist. |
| `ResQTrackMobileV2/src/types/contracts.ts` | Modify | Define `MobileSessionDto`, `MobileIncidentSummary`, `MobileDispatchSummary`, and update `MobileBootstrapResponse` with zero `any`. |
| `ResQTrackMobileV2/src/hooks/useSession.tsx` | Modify | Align `SessionContextValue` and SignalR upsert/beacon helpers to `MobileSessionDto | SessionResponse` and slim bootstrap DTOs. |
| `ResQTrackMobileV2/src/app/(civilian)/home.tsx` | Modify | Accept `MobileIncidentSummary` / `ReportItem` union safely where `bootstrap?.activeReports` hydrates screen state. |
| `ResQTrackMobileV2/src/app/(civilian)/live-map.tsx` | Modify | Accept `MobileIncidentSummary` / `ReportItem` union safely where `bootstrap?.activeReports` hydrates map markers. |
| `ResQTrackMobileV2/src/app/(civilian)/my-reports.tsx` | Modify | Accept `MobileIncidentSummary` / `ReportItem` union safely where `bootstrap?.activeReports` hydrates civilian report list. |
| `ResQ/Project system ENGINE/Backend/Features/Services/Interfaces/IReportService.cs` & `ReportService.cs` | Modify | Wave 4 cleanup: add `ResolveUserUnitAsync(Guid userId, CancellationToken ct)` so `ReportsController` drops `IUserRepository?`. |
| `ResQ/Project system ENGINE/Backend/Features/Services/Interfaces/IResponderOpsService.cs` & `RespondersService.cs` | Modify | Wave 4 cleanup: add `ResolveUserUnitAsync(Guid userId, CancellationToken ct)` so `RespondersController` drops `IUserRepository?`. |
| `ResQ/Project system ENGINE/Backend/Features/Services/Interfaces/IAnalyticsService.cs` & `AnalyticsService.cs` | Modify | Wave 4 cleanup: add `ResolveUserUnitAsync(Guid userId, CancellationToken ct)` so `AnalyticsController` drops `IUserRepository?`. |
| `ResQ/Project system ENGINE/Backend/Features/Api/Controllers/ReportsController.cs`, `RespondersController.cs`, `AnalyticsController.cs` | Modify | Wave 4 cleanup: inject Services (and `IWebHostEnvironment` on `ReportsController`) ONLY. |

---

## Wave 2: Backend Dual-BFF Hardening Tasks

### Task 1: Lock Web BFF DTO Surface with Regression Guard Tests

**Files:**
- Create: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\DualBffContractRegressionTests.cs`
- Read-only reference: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Api\DTOs\Responses.cs`
- Read-only reference: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Api\DTOs\DispatchRequestDtos.cs`
- Read-only reference: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Api\DTOs\UserDtos.cs`
- Read-only reference: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Api\DTOs\AnalyticsDtos.cs`

**Interfaces:**
- Consumes: `ReportResponse`, `DispatchRequestResponse`, `UserDetailResponse`, `AuditLog`, `AnalyticsSummaryResponse`, `HeatmapMatrixResponse`, `RoleAnalyticsDashboardResponse`, `StandbyCandidateScoreDto`, `SessionResponse`.
- Produces: Compile-time and reflection-backed Web BFF DTO regression test baseline in `Backend.Tests.DualBffContractRegressionTests`.

- [ ] **Step 1: Write the Web BFF DTO contract regression test file**

```csharp
using System.Reflection;
using Backend.Features.Api.DTOs;
using Backend.Features.Data.Models;
using ResQTrack.Backend.Features.Services.Standby;

namespace Backend.Tests;

public class DualBffContractRegressionTests
{
    private static HashSet<string> GetPropertyNames<T>() =>
        typeof(T)
            .GetProperties(BindingFlags.Public | BindingFlags.Instance)
            .Select(p => p.Name)
            .ToHashSet(StringComparer.Ordinal);

    [Fact]
    public void WebBffContracts_PreserveAllRichProperties_WithoutRegression()
    {
        HashSet<string> reportProps = GetPropertyNames<ReportResponse>();
        Assert.Equal(56, reportProps.Count);
        Assert.Contains("DispatchedUnits", reportProps);
        Assert.Contains("PoliceBlotters", reportProps);
        Assert.Contains("RoboflowModelId", reportProps);
        Assert.Contains("ClaudeSituationSummary", reportProps);
        Assert.Contains("SubmittedIpAddress", reportProps);

        HashSet<string> dispatchProps = GetPropertyNames<DispatchRequestResponse>();
        Assert.Equal(22, dispatchProps.Count);
        Assert.Contains("IpAddress", dispatchProps);
        Assert.Contains("RequestedByUserId", dispatchProps);
        Assert.Contains("EvidenceUrl", dispatchProps);

        HashSet<string> userDetailProps = GetPropertyNames<UserDetailResponse>();
        Assert.Equal(69, userDetailProps.Count);
        Assert.Contains("MedicalLicenseNumber", userDetailProps);
        Assert.Contains("BfpBadgeNumber", userDetailProps);
        Assert.Contains("PnpBadgeNumber", userDetailProps);
        Assert.Contains("IsCliProtectedSuperAdmin", userDetailProps);

        HashSet<string> auditProps = GetPropertyNames<AuditLog>();
        Assert.Contains("PreviousHash", auditProps);
        Assert.Contains("CurrentHash", auditProps);

        HashSet<string> analyticsSummaryProps = GetPropertyNames<AnalyticsSummaryResponse>();
        Assert.Equal(7, analyticsSummaryProps.Count);
        Assert.Contains("HeatmapMatrix", GetPropertyNames<RoleAnalyticsDashboardResponse>());
        Assert.Contains("Matrix", GetPropertyNames<HeatmapMatrixResponse>());

        HashSet<string> candidateScoreProps = GetPropertyNames<StandbyCandidateScoreDto>();
        Assert.Contains("ProximityScore", candidateScoreProps);
        Assert.Contains("FairnessRotationScore", candidateScoreProps);
        Assert.Contains("WorkloadScore", candidateScoreProps);
        Assert.Contains("CompositeScore", candidateScoreProps);

        HashSet<string> webSessionProps = GetPropertyNames<SessionResponse>();
        Assert.Contains("TargetDashboardUrl", webSessionProps);
        Assert.Contains("ValidationLayers", webSessionProps);
        Assert.Contains("BiometricStrategyUsed", webSessionProps);
    }
}
```

- [ ] **Step 2: Run the Web BFF regression test to verify baseline passes**

Run:
```powershell
dotnet test "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\Backend.Tests.csproj" --filter "FullyQualifiedName~DualBffContractRegressionTests" --verbosity normal
```
Expected: PASS (`Total tests: 1, Passed: 1`).

- [ ] **Step 3: Commit baseline Web BFF guard test**

```powershell
git -C "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ" add "Testing/Backend/DualBffContractRegressionTests.cs"
git -C "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ" commit -m "test: lock Web BFF DTO contracts before Mobile BFF hardening"
```

---

### Task 2: Define Slim Mobile BFF DTO Contracts in `MobileDtos.cs`

**Files:**
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Api\DTOs\MobileDtos.cs`
- Test: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\DualBffContractRegressionTests.cs`

**Interfaces:**
- Consumes: `UserRole`, `ResponderUnitType`, `AccountStatus`, `IncidentCategory`, `IncidentSeverity`, `ReportStatus`, `DutyUnitResponse`.
- Produces:
  - `MobileSessionDto` (14 properties; omits `TargetDashboardUrl`, `ValidationLayers`, `BiometricStrategyUsed`)
  - `MobileIncidentSummaryDto` (19 properties; omits forensics, IPs, blotters)
  - `MobileDispatchSummaryDto` (19 properties; omits `IpAddress`, `RequestedByUserId`, `EvidenceUrl`)
  - `MobileBootstrapResponse` using `MobileSessionDto`, `List<MobileIncidentSummaryDto>`, `List<MobileDispatchSummaryDto>`

- [ ] **Step 1: Add failing test for slim Mobile DTO shapes in `DualBffContractRegressionTests.cs`**

Append this test to `DualBffContractRegressionTests`:

```csharp
    [Fact]
    public void MobileBffContracts_ExposeLeanProjections_AndOmitWebForensicsAndPii()
    {
        HashSet<string> mobileSessionProps = GetPropertyNames<MobileSessionDto>();
        Assert.DoesNotContain("TargetDashboardUrl", mobileSessionProps);
        Assert.DoesNotContain("ValidationLayers", mobileSessionProps);
        Assert.DoesNotContain("BiometricStrategyUsed", mobileSessionProps);
        Assert.Contains("UserId", mobileSessionProps);
        Assert.Contains("Role", mobileSessionProps);
        Assert.Contains("Unit", mobileSessionProps);

        HashSet<string> mobileIncidentProps = GetPropertyNames<MobileIncidentSummaryDto>();
        Assert.Equal(19, mobileIncidentProps.Count);
        Assert.DoesNotContain("RoboflowModelId", mobileIncidentProps);
        Assert.DoesNotContain("RoboflowPrediction", mobileIncidentProps);
        Assert.DoesNotContain("RoboflowConfidence", mobileIncidentProps);
        Assert.DoesNotContain("ClaudeModelUsed", mobileIncidentProps);
        Assert.DoesNotContain("ClaudeSituationSummary", mobileIncidentProps);
        Assert.DoesNotContain("SubmittedIpAddress", mobileIncidentProps);
        Assert.DoesNotContain("ReporterContactNumber", mobileIncidentProps);
        Assert.DoesNotContain("PoliceBlotters", mobileIncidentProps);

        HashSet<string> mobileDispatchProps = GetPropertyNames<MobileDispatchSummaryDto>();
        Assert.Equal(19, mobileDispatchProps.Count);
        Assert.DoesNotContain("IpAddress", mobileDispatchProps);
        Assert.DoesNotContain("RequestedByUserId", mobileDispatchProps);
        Assert.DoesNotContain("EvidenceUrl", mobileDispatchProps);

        PropertyInfo sessionProp = typeof(MobileBootstrapResponse).GetProperty(nameof(MobileBootstrapResponse.Session))!;
        PropertyInfo reportsProp = typeof(MobileBootstrapResponse).GetProperty(nameof(MobileBootstrapResponse.ActiveReports))!;
        PropertyInfo dispatchesProp = typeof(MobileBootstrapResponse).GetProperty(nameof(MobileBootstrapResponse.ActiveDispatchRequests))!;
        Assert.Equal(typeof(MobileSessionDto), sessionProp.PropertyType);
        Assert.Equal(typeof(List<MobileIncidentSummaryDto>), reportsProp.PropertyType);
        Assert.Equal(typeof(List<MobileDispatchSummaryDto>), dispatchesProp.PropertyType);
    }
```

- [ ] **Step 2: Run test to verify it fails**

Run:
```powershell
dotnet test "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\Backend.Tests.csproj" --filter "FullyQualifiedName~MobileBffContracts_ExposeLeanProjections" --verbosity normal
```
Expected: FAIL compilation error because `MobileSessionDto`, `MobileIncidentSummaryDto`, and `MobileDispatchSummaryDto` do not exist yet.

- [ ] **Step 3: Update `MobileDtos.cs` with the slim Mobile DTO records**

Write the complete updated `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Api\DTOs\MobileDtos.cs`:

```csharp
// [Layer: Backend/Api/DTOs]
// Responsibility: Encapsulates lean mobile app BFF bootstrap, session, incident, dispatch, and push-device contracts.
// Zero emojis.

using System.ComponentModel.DataAnnotations;
using Backend.Features.Data.Enums;

namespace Backend.Features.Api.DTOs;

public record RegisterMobileDeviceRequest(
    [Required, MaxLength(512)] string Token,
    [MaxLength(16)] string Platform = "android",
    [MaxLength(32)] string AppVersion = "1.0.0"
);

public record RegisterMobileDeviceResponse(
    bool Registered,
    string Platform,
    DateTime RegisteredAtUtc
);

public record MobileSessionDto(
    Guid UserId,
    string FullName,
    string Email,
    string EmployeeOrResidentId,
    UserRole Role,
    ResponderUnitType Unit,
    AccountStatus Status,
    bool FaceVerified,
    string? DepartmentOrBarangay,
    string? RankOrTitle,
    string DisplayName = "",
    string IdentityVerificationStatus = "PendingReview",
    string FacialVerificationStatus = "PendingReview",
    string ValidationVerdict = "SUCCESS_LOGIN"
);

public record MobileIncidentSummaryDto(
    Guid Id,
    string ReferenceCode,
    Guid ReporterId,
    string ReporterName,
    string Title,
    string Note,
    IncidentCategory Category,
    IncidentSeverity Severity,
    ReportStatus Status,
    double Latitude,
    double Longitude,
    double? CurrentLatitude,
    double? CurrentLongitude,
    DateTime? LastBeaconAt,
    int BeaconCount,
    string LocationLabel,
    string? ImageUrl,
    string? AllocatedUnitCode,
    DateTime CreatedAt
);

public record MobileDispatchSummaryDto(
    Guid Id,
    string RequestCode,
    string Direction,
    string TargetUnit,
    string OriginUnit,
    string Title,
    string Description,
    string Severity,
    string Status,
    string LocationLabel,
    double Latitude,
    double Longitude,
    string RequestedByName,
    string? RespondedByName,
    Guid? IncidentId,
    string? Category,
    Guid? AllocatedUnitId,
    DateTime CreatedAtUtc,
    DateTime UpdatedAtUtc
);

public record MobileBootstrapResponse(
    MobileSessionDto Session,
    int UnreadAlertCount,
    DutyUnitResponse? ActiveDutyUnit,
    List<MobileIncidentSummaryDto> ActiveReports,
    List<MobileDispatchSummaryDto> ActiveDispatchRequests,
    Dictionary<string, string> Settings,
    DateTime ServerTimestampUtc
);

public record TacticalBeaconMovedEvent(
    Guid ReportId,
    double Latitude,
    double Longitude,
    string LocationLabel,
    DateTime LastBeaconAtUtc,
    int BeaconCount
);
```

- [ ] **Step 4: Build & check (expect existing `MobileService.cs` to require Task 4 update, or run Task 3 and Task 4 next before full test pass)**

Note: Because `MobileService.cs` and `MobilePortalAndSignalRTests.cs` currently reference the old `MobileBootstrapResponse` shape, execute Tasks 2, 3, and 4 sequentially in Wave 2 before running the full test suite, or compile `MobileDtos.cs` alongside Task 3 & Task 4.

---

### Task 3: Create `IMobileReadRepository` & `MobileReadRepository` (SQL-Side Filtering, Projection, 6-Key Allowlist, Unread Count)

**Files:**
- Create: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Repositories\Interfaces\IMobileReadRepository.cs`
- Create: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Repositories\Implementations\MobileReadRepository.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Program.cs`

**Interfaces:**
- Consumes: `AppDbContext`, `MobileIncidentSummaryDto`, `MobileDispatchSummaryDto`, `UserDeviceToken`, `UserRole`, `ResponderUnitType`.
- Produces:
  - `IMobileReadRepository.GetUnreadAlertCountAsync(Guid userId, UserRole role, ResponderUnitType unit, CancellationToken ct = default)`
  - `IMobileReadRepository.GetMobileIncidentsAsync(Guid userId, UserRole role, ResponderUnitType unit, int limit = 50, CancellationToken ct = default)`
  - `IMobileReadRepository.GetActiveDispatchesForUnitAsync(ResponderUnitType unit, Guid? activeDutyUnitId, int limit = 50, CancellationToken ct = default)`
  - `IMobileReadRepository.GetAllowlistedMobileSettingsAsync(CancellationToken ct = default)`
  - `IMobileReadRepository.UpsertDeviceTokenAsync(Guid userId, string pushToken, string platform, string appVersion, CancellationToken ct = default)`
  - `IMobileReadRepository.DeactivateDeviceTokenAsync(Guid userId, string pushToken, CancellationToken ct = default)`

- [ ] **Step 1: Create `IMobileReadRepository.cs`**

```csharp
// [Layer: Backend/Repositories/Interfaces]
// Responsibility: Defines lean SQL-projected read queries and device-token persistence for the Mobile BFF.
// Universal lambda expressions (=>). Zero emojis.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;

namespace Backend.Features.Repositories.Interfaces;

public interface IMobileReadRepository
{
    Task<int> GetUnreadAlertCountAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        CancellationToken ct = default);

    Task<List<MobileIncidentSummaryDto>> GetMobileIncidentsAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        int limit = 50,
        CancellationToken ct = default);

    Task<List<MobileDispatchSummaryDto>> GetActiveDispatchesForUnitAsync(
        ResponderUnitType unit,
        Guid? activeDutyUnitId,
        int limit = 50,
        CancellationToken ct = default);

    Task<Dictionary<string, string>> GetAllowlistedMobileSettingsAsync(
        CancellationToken ct = default);

    Task<UserDeviceToken> UpsertDeviceTokenAsync(
        Guid userId,
        string pushToken,
        string platform,
        string appVersion,
        CancellationToken ct = default);

    Task<bool> DeactivateDeviceTokenAsync(
        Guid userId,
        string pushToken,
        CancellationToken ct = default);
}
```

- [ ] **Step 2: Create `MobileReadRepository.cs`**

```csharp
// [Layer: Backend/Repositories/Implementations]
// Responsibility: Executes SQL-filtered, capped, and projected Mobile BFF queries plus push-device token persistence.
// Universal lambda expressions (=>). Zero emojis.

using Microsoft.EntityFrameworkCore;
using Backend.Features.Api.DTOs;
using Backend.Features.Data;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Repositories.Interfaces;

namespace Backend.Features.Repositories.Implementations;

public class MobileReadRepository(AppDbContext db) : IMobileReadRepository
{
    public static readonly IReadOnlyList<string> AllowedMobileSettingKeys =
    [
        "refreshIntervalSec",
        "broadcastRadius",
        "laplacianThreshold",
        "audioChimesEnabled",
        "highContrastHud",
        "EMERGENCY_BROADCAST_TICKER"
    ];

    private static readonly string[] ActiveDispatchStatuses =
    [
        "PENDING",
        "TO BE DEPLOYED",
        "EN_ROUTE",
        "ON_SCENE",
        "APPROVED",
        "DEPLOY",
        "ACCEPTED",
        "DISPATCHED",
        "RESPONDED"
    ];

    public Task<int> GetUnreadAlertCountAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        CancellationToken ct = default) =>
        BuildVisibleReportsQuery(userId, role, unit)
            .Where(r => !db.AlertReadStates.Any(s => s.UserId == userId && s.ReportId == r.Id && s.IsRead))
            .CountAsync(ct);

    public Task<List<MobileIncidentSummaryDto>> GetMobileIncidentsAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        int limit = 50,
        CancellationToken ct = default)
    {
        int cappedLimit = Math.Clamp(limit, 1, 50);
        return BuildVisibleReportsQuery(userId, role, unit)
            .OrderByDescending(r => r.CreatedAt)
            .Take(cappedLimit)
            .Select(r => new MobileIncidentSummaryDto(
                r.Id,
                r.ReferenceCode,
                r.ReporterId,
                r.ReporterName,
                r.Title,
                r.Note,
                r.Category,
                r.Severity,
                r.Status,
                r.Latitude,
                r.Longitude,
                r.CurrentLatitude,
                r.CurrentLongitude,
                r.LastBeaconAt,
                r.BeaconCount,
                r.LocationLabel,
                r.ImageCapturePath != null && r.ImageCapturePath != "" ? "/api/reports/" + r.Id + "/image" : null,
                r.AllocatedUnitCode,
                r.CreatedAt))
            .ToListAsync(ct);
    }

    public async Task<List<MobileDispatchSummaryDto>> GetActiveDispatchesForUnitAsync(
        ResponderUnitType unit,
        Guid? activeDutyUnitId,
        int limit = 50,
        CancellationToken ct = default)
    {
        if (unit == ResponderUnitType.None && !activeDutyUnitId.HasValue)
            return [];

        int cappedLimit = Math.Clamp(limit, 1, 50);
        string[] unitTokens = ResolveUnitTokens(unit);
        Guid unitIdValue = activeDutyUnitId ?? Guid.Empty;
        bool hasUnitId = activeDutyUnitId.HasValue && activeDutyUnitId.Value != Guid.Empty;

        return await db.DispatchRequests
            .AsNoTracking()
            .Where(d =>
                d.Status != null &&
                ActiveDispatchStatuses.Contains(d.Status.ToUpper()) &&
                (
                    (hasUnitId && d.AllocatedUnitId == unitIdValue) ||
                    (d.TargetUnit != null && unitTokens.Any(tok => d.TargetUnit.ToUpper().StartsWith(tok))) ||
                    (d.OriginUnit != null && unitTokens.Any(tok => d.OriginUnit.ToUpper().StartsWith(tok)))
                ))
            .OrderByDescending(d => d.CreatedAtUtc)
            .Take(cappedLimit)
            .Select(d => new MobileDispatchSummaryDto(
                d.Id,
                d.RequestCode,
                d.Direction,
                d.TargetUnit,
                d.OriginUnit,
                d.Title,
                d.Description,
                d.Severity,
                d.Status,
                d.LocationLabel,
                d.Latitude,
                d.Longitude,
                d.RequestedByName,
                d.RespondedByName,
                d.IncidentId,
                d.Category,
                d.AllocatedUnitId,
                d.CreatedAtUtc,
                d.UpdatedAtUtc))
            .ToListAsync(ct);
    }

    public async Task<Dictionary<string, string>> GetAllowlistedMobileSettingsAsync(
        CancellationToken ct = default)
    {
        var rows = await db.Settings
            .AsNoTracking()
            .Where(s => AllowedMobileSettingKeys.Contains(s.Key))
            .Select(s => new { s.Key, s.Value })
            .ToListAsync(ct);

        return rows
            .GroupBy(s => s.Key)
            .ToDictionary(g => g.Key, g => g.First().Value);
    }

    public async Task<UserDeviceToken> UpsertDeviceTokenAsync(
        Guid userId,
        string pushToken,
        string platform,
        string appVersion,
        CancellationToken ct = default)
    {
        DateTime now = DateTime.UtcNow;
        UserDeviceToken? existing = await db.UserDeviceTokens
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(t => t.PushToken == pushToken, ct);

        if (existing is not null)
        {
            existing.UserId = userId;
            existing.Platform = platform;
            existing.AppVersion = appVersion;
            existing.IsActive = true;
            existing.LastSeenAtUtc = now;
            await db.SaveChangesAsync(ct);
            return existing;
        }

        var deviceToken = new UserDeviceToken
        {
            Id = Guid.NewGuid(),
            UserId = userId,
            PushToken = pushToken,
            Platform = platform,
            AppVersion = appVersion,
            IsActive = true,
            RegisteredAtUtc = now,
            LastSeenAtUtc = now
        };

        await db.UserDeviceTokens.AddAsync(deviceToken, ct);
        await db.SaveChangesAsync(ct);
        return deviceToken;
    }

    public async Task<bool> DeactivateDeviceTokenAsync(
        Guid userId,
        string pushToken,
        CancellationToken ct = default)
    {
        UserDeviceToken? existing = await db.UserDeviceTokens
            .FirstOrDefaultAsync(t => t.UserId == userId && t.PushToken == pushToken, ct);

        if (existing is null)
            return false;

        existing.IsActive = false;
        existing.LastSeenAtUtc = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        return true;
    }

    private IQueryable<Report> BuildVisibleReportsQuery(
        Guid userId,
        UserRole role,
        ResponderUnitType unit)
    {
        IQueryable<Report> baseQuery = db.Reports
            .AsNoTracking()
            .Where(r => !r.ReferenceCode.StartsWith("WRN-"));

        if (role == UserRole.Civilian)
        {
            return baseQuery.Where(r =>
                r.ReporterId == userId ||
                r.ReferenceCode.StartsWith("BRD-") ||
                r.VisibilityScope == ResponderVisibilityScope.AllResponders);
        }

        if (unit == ResponderUnitType.None)
            return baseQuery.Where(_ => false);

        ResponderVisibilityScope[] matchingScopes = ResolveMatchingScopes(unit);
        string[] unitTokens = ResolveUnitTokens(unit);

        return baseQuery.Where(r =>
            r.ReferenceCode.StartsWith("BRD-") ||
            matchingScopes.Contains(r.VisibilityScope) ||
            (r.AllocatedUnit != null && r.AllocatedUnit.Agency == unit) ||
            (r.AllocatedUnitCode != null && unitTokens.Any(tok => r.AllocatedUnitCode.ToUpper().StartsWith(tok))) ||
            db.DispatchRequests.Any(d =>
                d.IncidentId == r.Id &&
                ActiveDispatchStatuses.Contains(d.Status.ToUpper()) &&
                d.TargetUnit != null &&
                unitTokens.Any(tok => d.TargetUnit.ToUpper().StartsWith(tok))));
    }

    private static ResponderVisibilityScope[] ResolveMatchingScopes(ResponderUnitType unit) =>
        unit switch
        {
            ResponderUnitType.RHU =>
            [
                ResponderVisibilityScope.MedicOnly,
                ResponderVisibilityScope.FireAndMedic,
                ResponderVisibilityScope.PnpAndMedic,
                ResponderVisibilityScope.AllResponders
            ],
            ResponderUnitType.FIRE =>
            [
                ResponderVisibilityScope.FireOnly,
                ResponderVisibilityScope.FireAndMedic,
                ResponderVisibilityScope.FireAndPnp,
                ResponderVisibilityScope.AllResponders
            ],
            ResponderUnitType.PNP or ResponderUnitType.Security =>
            [
                ResponderVisibilityScope.PnpOnly,
                ResponderVisibilityScope.PnpAndMedic,
                ResponderVisibilityScope.FireAndPnp,
                ResponderVisibilityScope.AllResponders
            ],
            _ => []
        };

    private static string[] ResolveUnitTokens(ResponderUnitType unit) =>
        unit switch
        {
            ResponderUnitType.RHU => ["RHU", "MEDIC", "EMS", "HEALTH"],
            ResponderUnitType.FIRE => ["FIRE", "BFP"],
            ResponderUnitType.PNP or ResponderUnitType.Security => ["PNP", "POLICE", "SECURITY"],
            _ => []
        };
}
```

- [ ] **Step 3: Register `IMobileReadRepository` in `Program.cs`**

In `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Program.cs` (inside `// Dependency Injection: Repositories` around line 119):

```csharp
builder.Services.AddScoped<IAuditLogRepository, AuditLogRepository>();
builder.Services.AddScoped<IMobileReadRepository, MobileReadRepository>();
```

---

### Task 4: Refactor `MobileService` & Verify All Mobile BFF Hardening Invariants

**Files:**
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Services\Implementations\MobileService.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\MobilePortalAndSignalRTests.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\DualBffContractRegressionTests.cs`

**Interfaces:**
- Consumes: `IMobileReadRepository`, `IResponderOpsService`, `IAuthService`.
- Produces: Zero-`AppDbContext` `MobileService` implementing `IMobileService` with `MobileBootstrapResponse` projection.

- [ ] **Step 1: Add failing Mobile BFF hardening tests in `DualBffContractRegressionTests.cs`**

Add tests verifying:
1. `MobileBootstrap_CapsReportsAt50_FiltersActiveDispatches_Allowlists6Settings_AndComputesSqlUnreadCount`
2. `SessionVerificationMiddleware_RejectsLdrrmoAdmin_With403AdminMobileForbidden_ForApiAndTacticalHub`

```csharp
    [Fact]
    public async Task MobileBootstrap_CapsReportsAt50_FiltersActiveDispatches_Allowlists6Settings_AndComputesSqlUnreadCount()
    {
        await using var db = new AppDbContext(
            new DbContextOptionsBuilder<AppDbContext>()
                .UseInMemoryDatabase($"DualBffMobileTests_{Guid.NewGuid():N}")
                .Options);

        Guid responderId = Guid.NewGuid();
        Guid unitId = Guid.NewGuid();
        db.Users.Add(new User
        {
            Id = responderId,
            Email = "rhu.hardened@resqtrack.gov.ph",
            FullName = "Dr. Hardened Tester",
            PasswordHash = "hash",
            PasswordSalt = "salt",
            Role = UserRole.Responder,
            Unit = ResponderUnitType.RHU,
            Status = AccountStatus.Verified,
            FaceVerified = true
        });
        db.DutyUnits.Add(new DutyUnit
        {
            Id = unitId,
            UnitCode = "RHU-ALPHA",
            UnitName = "RHU Alpha",
            Agency = ResponderUnitType.RHU,
            CommanderName = "Dr. Tester",
            Status = DutyStatus.OnDuty,
            BaseLatitude = 8.5142,
            BaseLongitude = 123.2862
        });

        for (int i = 0; i < 65; i++)
        {
            db.Reports.Add(new Report
            {
                Id = Guid.NewGuid(),
                ReferenceCode = $"RQ-2026-{i:D4}",
                ReporterId = responderId,
                ReporterName = "Reporter",
                Title = $"Incident {i}",
                Note = "Field note",
                Category = IncidentCategory.MedicalEmergency,
                Severity = IncidentSeverity.High,
                Status = ReportStatus.Verified,
                Latitude = 8.5147,
                Longitude = 123.2842,
                LocationLabel = "Katipunan",
                VisibilityScope = ResponderVisibilityScope.MedicOnly,
                RoboflowPrediction = "accident",
                ClaudeSituationSummary = "Forensic summary",
                SubmittedIpAddress = "10.0.0.1",
                CreatedAt = DateTime.UtcNow.AddMinutes(-i)
            });
        }

        // Seed 1 read alert state so unreadAlertCount = 64
        Report firstReport = db.Reports.Local.First();
        db.AlertReadStates.Add(new AlertReadState
        {
            Id = Guid.NewGuid(),
            UserId = responderId,
            ReportId = firstReport.Id,
            IsRead = true,
            ReadAt = DateTime.UtcNow
        });

        db.DispatchRequests.AddRange(
            new DispatchRequestRecord
            {
                Id = Guid.NewGuid(),
                RequestCode = "DSP-ACTIVE-1",
                Direction = "ADMIN_ORDER",
                TargetUnit = "RHU",
                OriginUnit = "LDRRMO",
                Title = "Active Order",
                Severity = "High",
                Status = "TO BE DEPLOYED",
                LocationLabel = "Katipunan",
                AllocatedUnitId = unitId,
                IpAddress = "192.168.1.50",
                RequestedByName = "Admin"
            },
            new DispatchRequestRecord
            {
                Id = Guid.NewGuid(),
                RequestCode = "DSP-CLOSED-1",
                Direction = "ADMIN_ORDER",
                TargetUnit = "RHU",
                OriginUnit = "LDRRMO",
                Title = "Closed Order",
                Severity = "Low",
                Status = "CLOSED",
                LocationLabel = "Katipunan",
                AllocatedUnitId = unitId,
                RequestedByName = "Admin"
            },
            new DispatchRequestRecord
            {
                Id = Guid.NewGuid(),
                RequestCode = "DSP-FIRE-1",
                Direction = "ADMIN_ORDER",
                TargetUnit = "FIRE",
                OriginUnit = "LDRRMO",
                Title = "Other Agency",
                Severity = "High",
                Status = "PENDING",
                LocationLabel = "Katipunan",
                RequestedByName = "Admin"
            });

        db.Settings.AddRange(
            new Settings { Id = Guid.NewGuid(), Key = "refreshIntervalSec", Value = "10" },
            new Settings { Id = Guid.NewGuid(), Key = "broadcastRadius", Value = "5000" },
            new Settings { Id = Guid.NewGuid(), Key = "laplacianThreshold", Value = "100.0" },
            new Settings { Id = Guid.NewGuid(), Key = "audioChimesEnabled", Value = "true" },
            new Settings { Id = Guid.NewGuid(), Key = "highContrastHud", Value = "false" },
            new Settings { Id = Guid.NewGuid(), Key = "EMERGENCY_BROADCAST_TICKER", Value = "NORMAL" },
            new Settings { Id = Guid.NewGuid(), Key = "DISPATCH_REQUESTS_LEDGER", Value = "[huge-internal-json]" },
            new Settings { Id = Guid.NewGuid(), Key = "AUDIT_HASH_CHAINING_ENABLED", Value = "true" });

        await db.SaveChangesAsync();

        var mobileReadRepo = new MobileReadRepository(db);
        var auth = new AuthService(new UserRepository(db), new SessionRepository(db), new AuditLogRepository(db), db: db);
        var responderOps = new RespondersService(new DutyUnitRepository(db), new IncidentFixtureRepository(db), new AuditLogRepository(db), db);
        var mobile = new MobileService(mobileReadRepo, responderOps, auth);

        MobileBootstrapResponse? bootstrap = await mobile.GetBootstrapAsync(responderId, UserRole.Responder, ResponderUnitType.RHU);

        Assert.NotNull(bootstrap);
        Assert.Equal(50, bootstrap!.ActiveReports.Count);
        Assert.Equal(64, bootstrap.UnreadAlertCount);
        Assert.Single(bootstrap.ActiveDispatchRequests);
        Assert.Equal("DSP-ACTIVE-1", bootstrap.ActiveDispatchRequests[0].RequestCode);
        Assert.Equal(6, bootstrap.Settings.Count);
        Assert.False(bootstrap.Settings.ContainsKey("DISPATCH_REQUESTS_LEDGER"));
        Assert.False(bootstrap.Settings.ContainsKey("AUDIT_HASH_CHAINING_ENABLED"));
    }

    [Fact]
    public async Task SessionVerificationMiddleware_RejectsLdrrmoAdmin_With403AdminMobileForbidden_ForApiAndTacticalHub()
    {
        await using var db = new AppDbContext(
            new DbContextOptionsBuilder<AppDbContext>()
                .UseInMemoryDatabase($"DualBffMiddlewareTests_{Guid.NewGuid():N}")
                .Options);

        Guid adminId = Guid.NewGuid();
        string rawToken = "test-mobile-admin-token-001";
        string tokenHash = Backend.Features.Helpers.Infrastructure.SessionCookieHelper.HashSessionToken(rawToken);

        db.Users.Add(new User
        {
            Id = adminId,
            Email = "admin.middleware@resqtrack.gov.ph",
            FullName = "Admin Middleware Test",
            PasswordHash = "hash",
            PasswordSalt = "salt",
            Role = UserRole.LDRRMO_Admin,
            Unit = ResponderUnitType.LDRRMO,
            Status = AccountStatus.Verified,
            FaceVerified = true
        });
        db.Sessions.Add(new Session
        {
            Id = Guid.NewGuid(),
            UserId = adminId,
            TokenHash = tokenHash,
            ExpiresAt = DateTime.UtcNow.AddHours(2),
            IsRevoked = false
        });
        await db.SaveChangesAsync();

        var middleware = new Backend.Features.Api.Middleware.SessionVerificationMiddleware(_ => Task.CompletedTask);
        var context = new Microsoft.AspNetCore.Http.DefaultHttpContext();
        context.Request.Path = "/hubs/tactical/negotiate";
        context.Request.QueryString = new Microsoft.AspNetCore.Http.QueryString($"?access_token={rawToken}");
        context.Request.Headers["X-Client-Portal"] = "Mobile";
        context.Response.Body = new MemoryStream();

        await middleware.InvokeAsync(context, new SessionRepository(db), new UserRepository(db));

        Assert.Equal(Microsoft.AspNetCore.Http.StatusCodes.Status403Forbidden, context.Response.StatusCode);
        context.Response.Body.Position = 0;
        string body = await new StreamReader(context.Response.Body).ReadToEndAsync();
        Assert.Contains("ADMIN_MOBILE_FORBIDDEN", body, StringComparison.Ordinal);
    }
```

- [ ] **Step 2: Run the new test to verify it fails before `MobileService` refactor**

Run:
```powershell
dotnet test "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\Backend.Tests.csproj" --filter "FullyQualifiedName~DualBffContractRegressionTests" --verbosity normal
```
Expected: FAIL because `MobileService` constructor and `MobileReadRepository` do not match yet.

- [ ] **Step 3: Refactor `MobileService.cs` to inject `IMobileReadRepository`, `IResponderOpsService`, `IAuthService`**

Write `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Services\Implementations\MobileService.cs`:

```csharp
// [Layer: Backend/Services/Implementations]
// Responsibility: Implements lean mobile BFF bootstrap payload aggregation and push-device token lifecycle via repositories.
// Universal lambda expressions (=>). Zero emojis. Zero direct AppDbContext injection.

using Backend.Features.Api.DTOs;
using Backend.Features.Data.Enums;
using Backend.Features.Data.Models;
using Backend.Features.Repositories.Interfaces;
using Backend.Features.Services.Interfaces;

namespace Backend.Features.Services.Implementations;

public class MobileService(
    IMobileReadRepository mobileReadRepo,
    IResponderOpsService responderOpsService,
    IAuthService authService) : IMobileService
{
    public async Task<MobileBootstrapResponse?> GetBootstrapAsync(
        Guid userId,
        UserRole role,
        ResponderUnitType unit,
        CancellationToken ct = default)
    {
        if (role == UserRole.LDRRMO_Admin)
            throw new UnauthorizedAccessException("Admin accounts must sign in on the LDRRMO Web Command Portal.");

        SessionResponse? session = await authService.GetSessionDetailsAsync(userId, ct);
        if (session is null)
            return null;

        ResponderUnitType effectiveUnit = unit != ResponderUnitType.None ? unit : session.Unit;

        int unreadAlertCount = await mobileReadRepo.GetUnreadAlertCountAsync(userId, role, effectiveUnit, ct);
        Dictionary<string, string> settings = await mobileReadRepo.GetAllowlistedMobileSettingsAsync(ct);

        DutyUnitResponse? activeDutyUnit = null;
        if (role == UserRole.Responder && effectiveUnit != ResponderUnitType.None)
        {
            List<DutyUnitResponse> roster = await responderOpsService.GetRosterAsync(effectiveUnit, ct);
            activeDutyUnit = roster.FirstOrDefault(u => u.Agency == effectiveUnit);
        }

        List<MobileIncidentSummaryDto> activeReports =
            await mobileReadRepo.GetMobileIncidentsAsync(userId, role, effectiveUnit, 50, ct);

        List<MobileDispatchSummaryDto> activeDispatchRequests =
            role == UserRole.Responder && effectiveUnit != ResponderUnitType.None
                ? await mobileReadRepo.GetActiveDispatchesForUnitAsync(effectiveUnit, activeDutyUnit?.Id, 50, ct)
                : [];

        return new MobileBootstrapResponse(
            Session: ProjectMobileSession(session),
            UnreadAlertCount: unreadAlertCount,
            ActiveDutyUnit: activeDutyUnit,
            ActiveReports: activeReports,
            ActiveDispatchRequests: activeDispatchRequests,
            Settings: settings,
            ServerTimestampUtc: DateTime.UtcNow);
    }

    public async Task<RegisterMobileDeviceResponse> RegisterDeviceAsync(
        Guid userId,
        RegisterMobileDeviceRequest request,
        CancellationToken ct = default)
    {
        string pushToken = Truncate(request.Token?.Trim() ?? string.Empty, 512);
        if (string.IsNullOrWhiteSpace(pushToken))
            throw new ArgumentException("Push token is required.", nameof(request));

        string platform = string.IsNullOrWhiteSpace(request.Platform)
            ? "android"
            : Truncate(request.Platform.Trim().ToLowerInvariant(), 16);
        string appVersion = string.IsNullOrWhiteSpace(request.AppVersion)
            ? "1.0.0"
            : Truncate(request.AppVersion.Trim(), 32);

        UserDeviceToken saved = await mobileReadRepo.UpsertDeviceTokenAsync(userId, pushToken, platform, appVersion, ct);
        return new RegisterMobileDeviceResponse(true, saved.Platform, saved.RegisteredAtUtc);
    }

    public Task<bool> DeactivateDeviceAsync(
        Guid userId,
        string pushToken,
        CancellationToken ct = default) =>
        string.IsNullOrWhiteSpace(pushToken)
            ? Task.FromResult(false)
            : mobileReadRepo.DeactivateDeviceTokenAsync(userId, pushToken.Trim(), ct);

    private static MobileSessionDto ProjectMobileSession(SessionResponse session) =>
        new(
            UserId: session.UserId,
            FullName: session.FullName,
            Email: session.Email,
            EmployeeOrResidentId: session.EmployeeOrResidentId,
            Role: session.Role,
            Unit: session.Unit,
            Status: session.Status,
            FaceVerified: session.FaceVerified,
            DepartmentOrBarangay: session.DepartmentOrBarangay,
            RankOrTitle: session.RankOrTitle,
            DisplayName: session.DisplayName,
            IdentityVerificationStatus: session.IdentityVerificationStatus,
            FacialVerificationStatus: session.FacialVerificationStatus,
            ValidationVerdict: session.ValidationVerdict);

    private static string Truncate(string value, int maxLength) =>
        value.Length > maxLength ? value[..maxLength] : value;
}
```

- [ ] **Step 4: Update `MobilePortalAndSignalRTests.cs` constructor calls for `MobileService`**

Update lines 239-247 and 344-351 in `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\MobilePortalAndSignalRTests.cs` so `MobileService` is constructed with `(new MobileReadRepository(db), responderOps, auth)`.

- [ ] **Step 5: Run full Backend tests to verify both Web DTO regression tests and Mobile BFF tests pass**

Run:
```powershell
dotnet test "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\Backend.Tests.csproj" --verbosity normal
```
Expected: PASS across all test suites with 0 errors.

- [ ] **Step 6: Commit Wave 2 backend Mobile BFF hardening**

```powershell
git -C "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ" add "Project system ENGINE/Backend/Features/Api/DTOs/MobileDtos.cs" "Project system ENGINE/Backend/Features/Repositories/Interfaces/IMobileReadRepository.cs" "Project system ENGINE/Backend/Features/Repositories/Implementations/MobileReadRepository.cs" "Project system ENGINE/Backend/Features/Services/Implementations/MobileService.cs" "Project system ENGINE/Backend/Program.cs" "Testing/Backend/DualBffContractRegressionTests.cs" "Testing/Backend/MobilePortalAndSignalRTests.cs"
git -C "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ" commit -m "feat(bff): harden Mobile BFF with SQL-projected DTOs, 50-row cap, 6-key settings allowlist, and SQL unread count"
```

---

## Wave 3: `ResQTrackMobileV2` TypeScript Contract Alignment

### Task 5: Align MobileV2 Contracts & Session Hook with Hardened Mobile BFF DTOs

**Files:**
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2\src\types\contracts.ts`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2\src\hooks\useSession.tsx`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2\src\app\(civilian)\home.tsx`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2\src\app\(civilian)\live-map.tsx`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2\src\app\(civilian)\my-reports.tsx`

**Interfaces:**
- Consumes: `MobileSessionDto`, `MobileIncidentSummaryDto`, `MobileDispatchSummaryDto`, `MobileBootstrapResponse` JSON from `/api/mobile/bootstrap`.
- Produces: Strict TypeScript interfaces `MobileSessionDto`, `MobileIncidentSummary`, `MobileDispatchSummary`, and updated `MobileBootstrapResponse` with zero `any`.

- [ ] **Step 1: Update `ResQTrackMobileV2/src/types/contracts.ts` with `MobileSessionDto`, `MobileIncidentSummary`, `MobileDispatchSummary`**

Add these interfaces and update `MobileBootstrapResponse` in `contracts.ts` (preserving `SessionResponse`, `ReportItem`, and `DispatchRequestRecord` for direct `/api/session`, `/api/reports/*`, `/api/dispatch-requests/*`, and SignalR handlers):

```typescript
export interface MobileSessionDto {
  userId: string;
  fullName: string;
  email: string;
  employeeOrResidentId: string;
  role: UserRole;
  unit: ResponderUnitType;
  status: AccountStatus;
  faceVerified: boolean;
  departmentOrBarangay?: string | null;
  rankOrTitle?: string | null;
  displayName?: string;
  identityVerificationStatus?: string;
  facialVerificationStatus?: string;
  validationVerdict?: string;
}

export interface MobileIncidentSummary {
  id: string;
  referenceCode: string;
  reporterId: string;
  reporterName: string;
  title: string;
  note: string;
  category: IncidentCategory;
  severity: IncidentSeverity;
  status: ReportStatus;
  latitude: number;
  longitude: number;
  currentLatitude?: number | null;
  currentLongitude?: number | null;
  lastBeaconAt?: string | null;
  beaconCount: number;
  locationLabel: string;
  imageUrl?: string | null;
  allocatedUnitCode?: string | null;
  createdAt: string;
}

export interface MobileDispatchSummary {
  id: string;
  requestCode: string;
  direction: DispatchRequestDirection;
  targetUnit: string;
  originUnit: string;
  title: string;
  description: string;
  severity: string;
  status: string;
  locationLabel: string;
  latitude: number;
  longitude: number;
  requestedByName: string;
  respondedByName?: string | null;
  incidentId?: string | null;
  category?: string | null;
  allocatedUnitId?: string | null;
  createdAtUtc: string;
  updatedAtUtc: string;
}
```

And update `MobileBootstrapResponse` in `contracts.ts`:

```typescript
export interface MobileBootstrapResponse {
  session: MobileSessionDto;
  unreadAlertCount: number;
  activeDutyUnit: DutyUnit | null;
  activeReports: MobileIncidentSummary[];
  activeDispatchRequests: MobileDispatchSummary[];
  settings: Record<string, string>;
  serverTimestampUtc: string;
}
```

- [ ] **Step 2: Update `useSession.tsx` and civilian bootstrap consumers to handle `MobileSessionDto`, `MobileIncidentSummary`, and `MobileDispatchSummary`**

In `ResQTrackMobileV2/src/hooks/useSession.tsx`:
- Update `SessionContextValue.session` type to `MobileSessionDto | SessionResponse | null` (and `setStoredSession` compatibility in `src/services/secureSession.ts` or cast-free structural compatibility where `targetDashboardUrl` is optional in stored mobile sessions).
- Update `upsertReportList` to accept `(existing: MobileIncidentSummary[], incoming: MobileIncidentSummary | ReportItem): MobileIncidentSummary[]` projecting incoming SignalR `ReportItem` updates cleanly into `MobileIncidentSummary` fields.
- Update `upsertDispatchList` to accept `(existing: MobileDispatchSummary[], incoming: MobileDispatchSummary | DispatchRequestRecord): MobileDispatchSummary[]`.

In `home.tsx`, `live-map.tsx`, and `my-reports.tsx`:
- Type screen state as `(MobileIncidentSummary | ReportItem)[]` so both `bootstrap?.activeReports` (`MobileIncidentSummary[]`) and full `getMyReports()` / `getAgencyReports()` calls (`ReportItem[]`) typecheck cleanly with zero `any`.

- [ ] **Step 3: Run TypeScript check and Expo bundle export verification**

Run:
```powershell
Set-Location "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2"
npx tsc --noEmit
npx expo export --platform android --output-dir .expo-verify-out
```
Expected: `npx tsc --noEmit` exits `0` with zero errors; `npx expo export` bundles cleanly (delete `.expo-verify-out` after verifying).

- [ ] **Step 4: Commit MobileV2 contract alignment**

```powershell
Remove-Item -Recurse -Force "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2\.expo-verify-out" -ErrorAction SilentlyContinue
git -C "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2" add "src/types/contracts.ts" "src/hooks/useSession.tsx" "src/app/(civilian)/home.tsx" "src/app/(civilian)/live-map.tsx" "src/app/(civilian)/my-reports.tsx"
git -C "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2" commit -m "feat(mobile): align TypeScript contracts with hardened Mobile BFF bootstrap projections"
```

---

## Wave 4: Layer Drift Cleanup (Controllers Inject Services Only)

### Task 6: Remove Optional `IUserRepository?` from `ReportsController`, `RespondersController`, and `AnalyticsController`

**Files:**
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Services\Interfaces\IReportService.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Services\Implementations\ReportService.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Services\Interfaces\IResponderOpsService.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Services\Implementations\RespondersService.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Services\Interfaces\IAnalyticsService.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Services\Implementations\AnalyticsService.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Api\Controllers\ReportsController.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Api\Controllers\RespondersController.cs`
- Modify: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Features\Api\Controllers\AnalyticsController.cs`
- Test: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\DualBffContractRegressionTests.cs`

**Interfaces:**
- Produces: `Task<ResponderUnitType> ResolveUserUnitAsync(Guid userId, CancellationToken ct = default)` on `IReportService`, `IResponderOpsService`, and `IAnalyticsService`; zero repository injections across all controllers in `Features/Api/Controllers/`.

- [ ] **Step 1: Add architectural reflection test ensuring zero controllers inject `*Repository` or `AppDbContext`**

Append to `DualBffContractRegressionTests.cs`:

```csharp
    [Fact]
    public void ApiControllers_MustInjectServicesOnly_NeverRepositoriesOrAppDbContext()
    {
        Assembly backendAssembly = typeof(Backend.Features.Api.Controllers.MobileController).Assembly;
        Type[] controllerTypes = backendAssembly
            .GetTypes()
            .Where(t => t.IsClass && !t.IsAbstract && t.Namespace == "Backend.Features.Api.Controllers")
            .ToArray();

        Assert.NotEmpty(controllerTypes);
        foreach (Type controller in controllerTypes)
        {
            foreach (ConstructorInfo ctor in controller.GetConstructors())
            {
                foreach (ParameterInfo param in ctor.GetParameters())
                {
                    Assert.DoesNotContain("Repository", param.ParameterType.Name, StringComparison.Ordinal);
                    Assert.NotEqual("AppDbContext", param.ParameterType.Name);
                }
            }
        }
    }
```

- [ ] **Step 2: Run test to verify it currently fails on the 3 drifting controllers**

Run:
```powershell
dotnet test "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\Backend.Tests.csproj" --filter "FullyQualifiedName~ApiControllers_MustInjectServicesOnly" --verbosity normal
```
Expected: FAIL reporting `ReportsController`, `RespondersController`, and `AnalyticsController` inject `IUserRepository`.

- [ ] **Step 3: Move `ResolveUserUnitAsync` into `ReportService`, `RespondersService`, and `AnalyticsService`, and remove `IUserRepository?` from the 3 controllers**

- In `IReportService.cs` / `ReportService.cs`, `IResponderOpsService.cs` / `RespondersService.cs`, and `IAnalyticsService.cs` / `AnalyticsService.cs` (note: inject `IUserRepository` into `RespondersService` / `AnalyticsService` or delegate cleanly), expose:
  `Task<ResponderUnitType> ResolveUserUnitAsync(Guid userId, CancellationToken ct = default);`
- Remove `IUserRepository? userRepo = null` and `using Backend.Features.Repositories.Interfaces;` from `ReportsController.cs`, `RespondersController.cs`, and `AnalyticsController.cs`, replacing `userRepo.GetByIdAsync(...)` calls with `await <service>.ResolveUserUnitAsync(userId, ct)`.

- [ ] **Step 4: Run full Backend test suite and build check**

Run:
```powershell
dotnet build "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend\Backend.csproj" --no-restore
dotnet test "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Testing\Backend\Backend.Tests.csproj" --verbosity normal
```
Expected: `0 Warning(s)`, `0 Error(s)`, and all tests PASS.

- [ ] **Step 5: Commit Wave 4 controller boundary cleanup**

```powershell
git -C "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ" add "Project system ENGINE/Backend/Features" "Testing/Backend/DualBffContractRegressionTests.cs"
git -C "C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ" commit -m "refactor(api): enforce Services-only injection across Reports, Responders, and Analytics controllers"
```
