# ResQTrack Dual-BFF Architecture Design Specification (Option B)

**Date**: 2026-12-16  
**Status**: Approved Architecture Specification (Option B)  
**Target Solution**: `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQ\Project system ENGINE\Backend` (.NET 10) & `C:\Users\Mervin\OneDrive\Desktop\PROJECT SYSTEM\ResQTrackMobileV2` (Expo / React Native)  
**Reference Standard**: [2026-11-08 Vertical Slice Backend Architecture Spec](./2026-11-08-vertical-slice-backend-architecture-spec.md)

---

## 1. Executive Summary & Architectural Decision

ResQTrack serves two structurally distinct client ecosystems over a shared municipal emergency operations domain:
1. **Rich Web Command & Portal Clients**:
   - `:1996` LDRRMO Admin Executive Command Center
   - `:1997` Emergency Responders Web Portal (RHU / Fire / PNP)
   - `:1998` Civilian SOS Emergency Web Portal
2. **Constrained Mobile Field Clients (`ResQTrackMobileV2`)**:
   - Expo / React Native Android and iOS clients for Civilians and Field Responders over cellular networks, intermittent connectivity, and background distress beacons.

### Decision: Option B (Logical Dual-BFF Inside Existing .NET 10 Backend `:1999`)

ResQTrack adopts **Option B: a Logical Dual-BFF hosted inside the existing `.NET 10` Web API (`:1999`)**, rather than splitting out a separate physical mobile BFF microservice.

**Why Option B**:
- **Single Source of Domain Truth**: Both Web BFF endpoints and Mobile BFF endpoints share the exact same PostgreSQL 16 primary (`:5432`), optional standby read replica (`:5433`), Redis 7 distributed cache (`:6379`), SignalR hub (`/hubs/tactical`), Repository layer (`Features/Repositories/`), and Domain Services layer (`Features/Services/`).
- **Zero Duplication of Critical Invariants**: Scrypt password hashing, multi-layer biometric login verification, `IClaudeMessagesClient` AI failover, Haversine/fairness/workload dispatch scoring, `ClientRequestId` idempotency, and SHA-256 tamper-evident audit hash chaining live once in `Features/Services/` and `Features/Helpers/`.
- **Channel-Optimized Transport & Projection**: Separation happens cleanly at the **API / BFF Presentation Layer** (`Features/Api/Controllers`, `Features/Api/DTOs`) and dedicated read projections (`IMobileReadRepository` / `IMobileService`), allowing Web portals to retain rich 56-field/70-field/22-field DTOs while Mobile receives slim, SQL-projected, allowlisted payloads (`MobileBootstrapResponse`) without altering Web contracts.

---

## 2. System Topology & Port Architecture

```
+---------------------------+   +---------------------------+   +---------------------------+
|  LDRRMO Admin Web (:1996) |   | Responders Web (:1997)    |   | Civilian SOS Web (:1998)  |
|  React + Vite + TS        |   | RHU / FIRE / PNP Web      |   | Public SOS Web Portal     |
+-------------+-------------+   +-------------+-------------+   +-------------+-------------+
              |                               |                               |
              +-------------------------------+-------------------------------+
                                              |
                                              v  HTTPS / Cookie + Bearer / SignalR
+-------------------------------------------------------------------------------------------+
|                ResQTrack .NET 10 Core Engine & Logical Dual-BFF (:1999)                   |
|                                                                                           |
|  [ API / BFF Presentation Layer ] (Features/Api/Controllers, DTOs, Hubs, Middleware)      |
|    |-- Web BFF Surface: /api/auth/*, /api/reports/*, /api/dispatch-requests/*,            |
|    |                    /api/users/*, /api/settings/*, /api/analytics/*, /api/standby-ai/*|
|    |-- Mobile BFF Surface: /api/mobile/bootstrap, /api/mobile/devices/*,                  |
|    |                       fail-closed ADMIN_MOBILE_FORBIDDEN guard                       |
|    `-- Real-Time Hub: /hubs/tactical (SignalR + ?access_token query auth)                 |
|                                              |                                            |
|                                              v  Calls Services ONLY                       |
|  [ Domain Services Layer ] (Features/Services/, Standby/, Verification/, Vision/)         |
|    |-- Auth, Triage, Reports, Dispatch, Alerts, Settings, Analytics, MobileService        |
|    |-- Scrypt hashing, Claude failover (sonnet-4-6 -> sonnet-5-5), 0.45/0.35/0.20 scorer  |
|    `-- ClientRequestId idempotency, SHA-256 audit hash chaining (NO HttpContext)          |
|                                              |                                            |
|                                              v  Calls Repositories ONLY (target invariant)|
|  [ Data Access Layer ] (Features/Repositories/, AppDbContext, Features/Data/Models/)      |
+------------------------------------+----------------------------------+-------------------+
                                     |                                  |
                                     v                                  v
                     +-------------------------------+  +-------------------------------+
                     | PostgreSQL 16 Primary (:5432) |  | Redis 7 Cache (:6379)         |
                     | + Optional Replica (:5433)    |  | InstanceName: ResQTrack_      |
                     +-------------------------------+  +-------------------------------+
                                                                        ^
+-----------------------------------------------------------------------+-------------------+
|  ResQTrackMobileV2 (Expo ~58 / React Native 0.88 / TypeScript ~6.0)                       |
|    |-- X-Client-Portal: Mobile + PortalOrigin: "Mobile"                                   |
|    |-- SQLite Offline Outbox (resqtrack_outbox.db -> ClientRequestId Guid)                |
|    `-- SignalR Client (/hubs/tactical?access_token=...)                                   |
+-------------------------------------------------------------------------------------------+
```

### Container & Port Map (from `docker-compose.yml`)

| Service | Host Port | Role |
|---|---|---|
| `resqtrack-cache` | `:6379` | Redis 7 Alpine distributed cache & session store |
| `resqtrack-db-primary` | `:5432` | PostgreSQL 16 Alpine primary relational database |
| `resqtrack-db-replica` | `:5433` | PostgreSQL 16 standby read replica (`replica` profile) |
| `resqtrack-backend` | `:1999` | Shared .NET 10 Web API hosting both Web BFF and Mobile BFF |
| `resqtrack-admin` | `:1996` | LDRRMO Admin Executive Command Center (Web-only) |
| `resqtrack-responders` | `:1997` | Emergency Responders Web Portal (RHU / Fire / PNP) |
| `resqtrack-civilian` | `:1998` | Civilian SOS Emergency Web Portal |

---

## 3. Strict Three-Layer Architecture & Existing Drift Register

### 3.1 Target Layer Boundaries

1. **API / BFF Presentation Layer** (`Features/Api/Controllers`, `Features/Api/DTOs`, `Features/Api/Hubs`, `Features/Api/Middleware`):
   - Responsible strictly for HTTP/SignalR transport, request DTO validation, `SessionVerificationMiddleware` session/portal enforcement, and **channel-specific response projection** (Rich Web DTOs vs. Slim Mobile DTOs).
   - Controllers inject and call **Services ONLY**. Controllers must never query `AppDbContext` or Repositories directly.
   - `TacticalHub` handles connection lifecycle and group membership (`user:{userId}`, `role:{role}`, `admin:command`, `unit:{RHU|FIRE|PNP}`); no business logic or direct EF queries inside hub methods.

2. **Domain Services Layer** (`Features/Services/Interfaces`, `Features/Services/Implementations`, `Standby/`, `Verification/`, `Vision/`, `Biometrics/`, `IncidentVision/`):
   - Owns 100% of business rules, workflows, and domain calculations:
     - **Credential & Session Security**: Scrypt password hashing and constant-time comparison (`ScryptPasswordHelper`), per-request DB verification via `SessionVerificationMiddleware`.
     - **AI Failover Pipeline**: `IClaudeMessagesClient` (`ClaudeMessagesClient`) primary-to-fallback failover (`claude-sonnet-4-6` -> `claude-sonnet-5-5` / configured `Claude:FallbackModel`, plus `claude-haiku-4-5-20251001` for incident vision) with deterministic tactical fallbacks when unconfigured or offline.
     - **Multi-Objective Auto-Dispatch Scoring** (`ClaudeAutoDispatchResponderStrategy.ScoreCandidateUnit`):
       `CompositeScore = (0.45 * ProximityScore) + (0.35 * FairnessRotationScore) + (0.20 * WorkloadScore)`, where `ProximityScore = max(0, 100 * exp(-HaversineKm / 8.0))`, `FairnessRotationScore` gives `100.0` to never-chosen units or `100.0 / (1.0 + historicalCount * 0.85)`, and `WorkloadScore` assigns `100.0` (`OnDuty`/`Standby`), `25.0` (`Dispatched`), or `0.0` (`OffDuty`).
     - **Offline Idempotency**: `CreateReportAsync` deduplicates retries using non-empty `ClientRequestId` (`Guid`) backed by filtered unique index `IX_Reports_ClientRequestId` in `AppDbContext`, while preserving distinct submissions when `ClientRequestId == Guid.Empty`.
     - **Tamper-Evident Audit Chaining**: SHA-256 hash chaining (`AuditHelper.ComputeChainedHash`) storing `PreviousHash` and `CurrentHash` on `AuditLog`.
   - Services **never** touch `HttpContext`. Services call **Repositories ONLY**.

3. **Database / Data Access Layer** (`Features/Repositories/Interfaces`, `Features/Repositories/Implementations`, `Features/Data/AppDbContext.cs`, `Features/Data/Models`, `Features/Data/Enums`):
   - Responsible strictly for EF Core queries, SQL-side filtering/projection/aggregation, persistence, and Redis cache operations.
   - Contains zero business workflows or HTTP concerns.

### 3.2 Existing Architectural Drift Register (Non-Breaking, Targeted in Cleanup Wave)

Audit of the current codebase confirms two non-breaking layer violations that must be tracked explicitly and eliminated without breaking Web or Mobile behavior:

1. **Services Injecting `AppDbContext` Directly**:
   - The following services currently accept `AppDbContext` directly in their primary constructors instead of delegating exclusively to repository interfaces:
     - `AnalyticsService` (`AppDbContext db`)
     - `DispatchRequestService` (`AppDbContext db`)
     - `RespondersService` (`AppDbContext db`)
     - `MobileService` (`AppDbContext db`)
     - `ReportService` (`AppDbContext? db = null`)
     - `TriageService` (`AppDbContext? db = null`)
     - `AuthService` (`AppDbContext? db = null`)
     - `AlertService` (`AppDbContext? db = null`)
     - Plus optional `AppDbContext? db = null` in `IdentityAiService` and `UserGovernanceService`.
   - **Remediation Policy**:
     - For **Mobile BFF hardening (Wave 2)**, `MobileService` must **not** add new raw `AppDbContext` queries; instead, introduce `IMobileReadRepository` / `MobileReadRepository` (plus device token persistence methods) so `MobileService` calls repositories only.
     - For the **existing 8+ services**, refactor them cleanly in the dedicated Cleanup Wave (Wave 4) so Web BFF contracts remain 100% stable during Mobile BFF hardening.

2. **Controllers Injecting Optional `IUserRepository?`**:
   - Three controllers currently inject optional `IUserRepository? userRepo = null`:
     - `ReportsController`
     - `RespondersController`
     - `AnalyticsController`
   - **Remediation Policy**: Move user-unit resolution helpers into the respective domain services (`IReportService`, `IResponderOpsService`, `IAnalyticsService`) in the Cleanup Wave so every controller injects Services (and `IWebHostEnvironment` where file paths are needed) ONLY.

---

## 4. Untouched Web BFF Surface Contract (`:1996`, `:1997`, `:1998` -> `:1999`)

All Web portal endpoints and response DTOs remain **100% backward-compatible**. No properties may be removed, renamed, or narrowed on Web response contracts:

| Contract | File Location | Web Consumers | Preserved Shape & Invariants |
|---|---|---|---|
| `ReportResponse` | `Features/Api/DTOs/Responses.cs` | `:1996` Admin, `:1997` Responders, `:1998` Civilian | 54 core properties + `DispatchedUnits` (`List<DispatchedUnitSummaryDto>?`) + `PoliceBlotters` (`List<BlotterResponse>?`) = 56 total properties, including Roboflow/Claude forensics, `SubmittedIpAddress`, `ReporterContactNumber`, closure details, and `InvestigationStatus`. |
| `DispatchRequestResponse` | `Features/Api/DTOs/DispatchRequestDtos.cs` | `:1996` Admin, `:1997` Responders | All 22 properties including `IpAddress`, `RequestedByUserId`, `EvidenceUrl`, `AllocatedUnitId`, `CreatedAtUtc`, `UpdatedAtUtc`. |
| `UserDetailResponse` | `Features/Api/DTOs/UserDtos.cs` | `:1996` Admin Governance | All 69 properties (`Id` through `IsCliProtectedSuperAdmin`, backing 70+ user governance and Philippine agency credential fields) and `PagedResult<UserDetailResponse>`. |
| `AuditLog` (`AuditLogEntry`) | `Features/Data/Models/AuditLog.cs` & `SettingsController.cs` | `:1996` Admin Audit Ledger | Full `AuditLog` entries with cryptographic `PreviousHash` and `CurrentHash` returned by `GET /api/settings/audit`. |
| `AnalyticsSummaryResponse`, `HeatmapMatrixResponse`, `RoleAnalyticsDashboardResponse` | `Features/Api/DTOs/AnalyticsDtos.cs` | `:1996` Admin, `:1997` Responders, `:1998` Civilian | Full telemetry summaries, 24h/horizon volume series, severity/agency breakdowns, and day-by-hour heatmap matrices. |
| `StandbyCandidateScoreDto` | `Features/Services/Standby/IStandbyAiStrategies.cs` | `:1996` Admin Auto-Dispatch | Full candidate scoring breakdown (`DistanceKm`, `HistoricalDispatchCount`, `NeverChosenBefore`, `ProximityScore`, `FairnessRotationScore`, `WorkloadScore`, `CompositeScore`, `SelectionReason`, `UnitId`). |
| `SessionResponse` & `LoginResponse` | `Features/Api/DTOs/Responses.cs` & `AuthController.cs` | `:1996`, `:1997`, `:1998` | Full session payload including `TargetDashboardUrl`, `ValidationVerdict`, `BiometricStrategyUsed`, and `ValidationLayers`. |

---

## 5. Mobile BFF Hardening Specification

### 5.1 Current Bottlenecks & Leaks in `/api/mobile/bootstrap`

Inspection of `MobileService.cs` and `MobileDtos.cs` identified five concrete flaws:
1. **Session Over-Exposure**: `MobileBootstrapResponse.Session` returns the Web `SessionResponse`, exposing `TargetDashboardUrl` (a web route), `ValidationLayers`, and `BiometricStrategyUsed`.
2. **Report Payload Bloat & Post-Hydration Truncation**: `MobileService.GetBootstrapAsync` calls `reportService.GetMyReportsAsync` / `GetScopedReportsForResponderAsync`, which queries up to `2000` full `Report` entities (plus blotter/evidence enrichment) and only then calls `.Take(100)`, shipping full 56-property `ReportResponse` payloads (including Roboflow/Claude forensics, `SubmittedIpAddress`, `ReporterContactNumber`, and `PoliceBlotters`) to mobile phones.
3. **Unfiltered Dispatch Ledger Hydration**: `MobileService` calls `dispatchRequestService.GetAllAsync(ct)` (loading the entire `DispatchRequests` table into memory with `IpAddress` and terminal history), then filters in C# and `.Take(100)`.
4. **Unbounded Settings Dump**: `MobileService` calls `settingsService.GetAllSettingsAsync(ct)` and ships every key/value row in the `Settings` table to mobile clients, risking exposure of large or internal keys (e.g., `DISPATCH_REQUESTS_LEDGER`, `AUDIT_HASH_CHAINING_ENABLED`, `AUTO_DISPATCH_PROXIMITY_KM`).
5. **Expensive `UnreadAlertCount` Hydration**: `MobileService` calls `alertService.GetAlertsAsync(userId, ct)`, which hydrates 500 to 2000 `Report` entities and constructs up to 25 `AlertResponse` objects only to count `!a.IsRead`.

### 5.2 Hardened Mobile BFF DTO Contracts (`Features/Api/DTOs/MobileDtos.cs`)

#### `MobileBootstrapResponse`
```csharp
public record MobileBootstrapResponse(
    MobileSessionDto Session,
    int UnreadAlertCount,
    DutyUnitResponse? ActiveDutyUnit,
    List<MobileIncidentSummaryDto> ActiveReports,
    List<MobileDispatchSummaryDto> ActiveDispatchRequests,
    Dictionary<string, string> Settings,
    DateTime ServerTimestampUtc
);
```

#### `MobileSessionDto` (14 fields; omits `TargetDashboardUrl`, `ValidationLayers`, `BiometricStrategyUsed`)
```csharp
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
```

#### `MobileIncidentSummaryDto` (19 UI fields; SQL-projected, `<= 50` rows)
Retains all fields needed by `ResQTrackMobileV2` screens (`home.tsx`, `live-map.tsx`, `my-reports.tsx`, `incidents.tsx`, `triage.tsx`, `navigation-gis.tsx`) and shared-domain helpers (`reportStatusProgression.ts`, `radarPointerCategories.ts`, `dispatchStateHelpers.ts`), while omitting all Roboflow/Claude forensics, `SubmittedIpAddress`, `ReporterContactNumber`, `PoliceBlotters`, `TaggedColleagues`, `ClosureSummary`, `ClosureApprovalMode`, `CaptureSource`, `InvolvedAgencies`, `InvestigationStatus`, `FeedbackRating`/`FeedbackComment`, and raw blur/hardware diagnostic flags:

```csharp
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
```
**SQL Query Invariants**:
- Filtered in SQL via `IQueryable<Report>` (`AsNoTracking()`, excluding `WRN-*` warning rows, scoped by `reporterId` for `Civilian` or agency visibility/active dispatch allocation for `Responder`).
- Ordered by `CreatedAt DESC` and capped with `.Take(50)` **in SQL before projection** (never `.ToListAsync()` followed by `.Take(50)`).
- Projected directly in SQL using `.Select(r => new MobileIncidentSummaryDto(...))`.
- `ImageUrl` projected as `string.IsNullOrWhiteSpace(r.ImageCapturePath) ? null : "/api/reports/" + r.Id + "/image"` (never exposes server filesystem paths).

#### `MobileDispatchSummaryDto` (19 fields; SQL-filtered by unit + active statuses, `<= 50` rows)
Omits `IpAddress`, `RequestedByUserId`, `EvidenceUrl`, and terminal/historical records:
```csharp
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
```
**SQL Query Invariants**:
- Filtered in SQL to the caller's unit (`AllocatedUnitId == activeDutyUnitId` or unit/agency token match on `TargetUnit` / `OriginUnit`) AND active dispatch statuses (`PENDING`, `TO BE DEPLOYED`, `EN_ROUTE`, `ON_SCENE`, plus active backend operational statuses `APPROVED`, `DEPLOY`, `ACCEPTED`, `DISPATCHED`, `RESPONDED`, excluding terminal statuses `DECLINED`, `CANCELLED`, `CANCELED`, `CLOSED`).
- Ordered by `CreatedAtUtc DESC`, `.Take(50)`, and projected in SQL with `.Select(...)`.

#### `MobileSettings` 6-Key Allowlist
`IMobileReadRepository.GetAllowlistedMobileSettingsAsync` queries `db.Settings.AsNoTracking()` with a SQL `.Where(s => AllowedKeys.Contains(s.Key))` filter for **only** these 6 keys:
1. `refreshIntervalSec`
2. `broadcastRadius`
3. `laplacianThreshold`
4. `audioChimesEnabled`
5. `highContrastHud`
6. `EMERGENCY_BROADCAST_TICKER`

Any other `Settings` rows (including `DISPATCH_REQUESTS_LEDGER`, `AUTO_DISPATCH_PROXIMITY_KM`, `AUDIT_HASH_CHAINING_ENABLED`, `autoDispatchMode`, or future internal/admin keys) are excluded at the SQL boundary and never sent to mobile clients.

#### Lightweight SQL `UnreadAlertCount`
`IMobileReadRepository.GetUnreadAlertCountAsync(Guid userId, UserRole role, ResponderUnitType unit, CancellationToken ct)` computes `unreadAlertCount` directly via an EF Core SQL `CountAsync(...)` query over visible `Report` rows where no matching `AlertReadState` exists with `UserId == userId && IsRead == true`, eliminating the 500-2000 `Report` entity hydration and 25 `AlertResponse` allocations previously triggered by `alertService.GetAlertsAsync`.

### 5.3 Mobile Security, Offline Idempotency & Real-Time Guarantees

1. **Fail-Closed Admin Mobile Block (`403 ADMIN_MOBILE_FORBIDDEN`)**:
   - **Middleware Layer** (`SessionVerificationMiddleware`): Any request carrying `X-Client-Portal: Mobile` authenticated as `UserRole.LDRRMO_Admin` fails closed with HTTP `403`, JSON `{ message = "Admin accounts must sign in on the LDRRMO Web Command Portal.", code = "ADMIN_MOBILE_FORBIDDEN" }`, covering all `/api/*` routes and `/hubs/tactical` SignalR handshakes.
   - **Auth Layer** (`AuthController` + `AuthService`): Any password login (`POST /api/login`, `POST /api/auth/login`) or biometric login (`POST /api/biometric-login`, `POST /api/auth/biometric-login`) with `PortalOrigin == "Mobile"` or `X-Client-Portal: Mobile` for `LDRRMO_Admin` fails closed with HTTP `403` and `code = "ADMIN_MOBILE_FORBIDDEN"`.
   - **Mobile Controller & Service Layer** (`MobileController.TryResolveMobileIdentity` + `MobileService.GetBootstrapAsync`): Rejects `UserRole.LDRRMO_Admin` with `403 ADMIN_MOBILE_FORBIDDEN` even if `X-Client-Portal: Mobile` header was omitted by a raw HTTP caller.

2. **SignalR `?access_token` Authentication & Group Isolation**:
   - `ResQTrackMobileV2/src/api/signalrClient.ts` connects to `/hubs/tactical?access_token={token}` with `accessTokenFactory: () => token`.
   - `SessionVerificationMiddleware.ExtractSessionToken` accepts `?access_token=` strictly when `isTacticalHub` is true (`/hubs/tactical` or `/hubs/tactical/*`), validates the hashed token in `Sessions`, re-verifies `user.Status == AccountStatus.Verified`, and blocks `LDRRMO_Admin` when `X-Client-Portal: Mobile` is present.
   - `TacticalHub.OnConnectedAsync` binds `Context.ConnectionId` to `user:{userId}`, `role:{role}`, and `unit:{RHU|FIRE|PNP}` groups.
   - `SignalRTacticalRealtimePublisher` isolates transport failures so offline or disconnected SignalR hubs never fail database mutations.

3. **Offline SQLite Outbox & `ClientRequestId` Idempotency**:
   - `ResQTrackMobileV2/src/services/outboxQueue.ts` persists `CREATE_REPORT`, `CLOSURE_EVIDENCE`, and `BEACON` actions in `resqtrack_outbox.db` (`pending_outbox` table) with a generated UUIDv4 `client_request_id` (`ClientRequestId`).
   - `NetInfo` connectivity recovery in `SessionProvider` (`src/hooks/useSession.tsx`) flushes queued items sequentially via `flushOutboxQueue`.
   - Backend `ReportService.CreateReportAsync` checks non-empty `ClientRequestId` against `Reports` (enforced by filtered unique index `IX_Reports_ClientRequestId`), returning the already-created `ReportResponse` without duplicating rows or SignalR broadcasts.

### 5.4 `ResQTrackMobileV2` TypeScript Contract Alignment

Update `ResQTrackMobileV2/src/types/contracts.ts`, `src/api/mobileApi.ts`, and `src/hooks/useSession.tsx` so mobile TypeScript contracts mirror the hardened Mobile BFF DTOs with zero `any`:
- Add `MobileSessionDto`, `MobileIncidentSummary`, and `MobileDispatchSummary` interfaces matching `MobileSessionDto`, `MobileIncidentSummaryDto`, and `MobileDispatchSummaryDto`.
- Update `MobileBootstrapResponse` in `contracts.ts` to use `MobileSessionDto`, `MobileIncidentSummary[]`, and `MobileDispatchSummary[]`.
- Ensure `useSession.tsx` stores `MobileSessionDto | SessionResponse` cleanly (`targetDashboardUrl` optional or omitted from `MobileSessionDto`), and that `upsertReportList` / `applyBeaconMovedToReports` / `upsertDispatchList` operate safely on the slim `MobileIncidentSummary` / `MobileDispatchSummary` arrays.
- Verify zero TypeScript compilation errors (`npx tsc --noEmit`) and clean Expo bundle export (`npx expo export --platform android`).

---

## 6. Wave Execution Plan Overview

| Wave | Scope | Primary Deliverables | Verification Gate |
|---|---|---|---|
| **Wave 1** | Architecture Spec & Wave Plan | `2026-12-16-resqtrack-dual-bff-architecture-design.md` & `2026-12-16-resqtrack-dual-bff-implementation-plan.md` | Spec completeness, zero placeholders, zero emojis |
| **Wave 2** | Backend Mobile BFF Hardening | `MobileDtos.cs`, `IMobileReadRepository` / `MobileReadRepository`, `IMobileService` / `MobileService`, `MobileController`, `Program.cs` DI registration, `MobilePortalAndSignalRTests` + `DualBffContractRegressionTests` | `dotnet test` (Web DTO regression + Mobile BFF projection/security/count/allowlist tests) |
| **Wave 3** | MobileV2 Contract Alignment | `ResQTrackMobileV2/src/types/contracts.ts`, `src/hooks/useSession.tsx`, screen/type compatibility updates | `npx tsc --noEmit` & `npx expo export --platform android` |
| **Wave 4** | Layer Drift Cleanup (Optional Post-BFF Hardening) | Remove `IUserRepository?` from `ReportsController`, `RespondersController`, `AnalyticsController`; extract direct `AppDbContext` usage out of remaining services into repositories | Full `dotnet test` suite green with zero warnings |
