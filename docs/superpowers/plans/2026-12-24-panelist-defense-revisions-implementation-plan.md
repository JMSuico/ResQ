# ResQTrack Panelist Defense Revisions — Implementation Plan (Replanned Software-Only)

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` (with `/agent-calling` parallel disjoint waves) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the 5 approved software-only panelist defense features (F1 Decline Reason/Confirm, F2 Wide-Angle + GPS/IP AI Location Analysis, F3 Live Camera Sample-Incident Reliability & Security Tests, F4 Responder-to-Responder Messaging, F5 `My Reports` Icon Redesign) across Backend (`:1999`), Web (`:1996–:1998`), and Pure Mobile (`ResQTrackPureMobile`) with zero regressions.

**Architecture:** Strategy Pattern / OCP extensions preserving Dual-BFF Option B (`ResQTrackDb` PostgreSQL 16 / SQL Server 2022 + Redis 7 + SignalR `/hubs/tactical`), `403 ADMIN_MOBILE_FORBIDDEN`, and Vertical Slice boundaries on both Web and Pure Mobile.

**Tech Stack:** `.NET 10` / ASP.NET Core / EF Core 10 / SignalR, React 19 + Vite + TypeScript + `lucide-react`, Expo + React Native + Expo Router + TypeScript + `lucide-react-native`, xUnit.

**Spec:** `docs/superpowers/specs/2026-12-24-panelist-defense-revisions-design.md`

## Global Constraints
- Strictly software-only: zero paperwork items (Ms. Rhea #1–#5, Mr. Kitch #2/#5/#6, Dr. Sugar #2 excluded).
- Zero edits to `.env*` or `*appsettings*`; never log or expose secrets.
- Strategy Pattern / OCP, 100% Universal `=>` lambdas, zero `any`, zero emojis, self-documenting domain names, render-derived React state.
- `REF-PROD` zero-regression: preserve existing working JSX layout, CSS classes, color tokens, and unrelated features.
- Dual-RDBMS schema reconciliation in `StartupSchemaReconciler.cs` (SQL Server 2022 + PostgreSQL 16).
- Disjoint file ownership per wave (`agent-calling` protocol); binary verification gate after Wave 3.

---

## Wave 1 — Backend Core, Strategies, Schema & TDD (3 Parallel Disjoint Engineers + 1 Sequential Wiring Step)

### Task 1 (Engineer 1A): Decline Reason, Audit Trail & Wrong-Agency Policy Strategy (F1)
**Files:**
- Create: `Project system ENGINE/Backend/Features/Services/Interfaces/IDispatchDeclinePolicyStrategy.cs`
- Create: `Project system ENGINE/Backend/Features/Services/Implementations/DispatchDeclinePolicyStrategy.cs`
- Modify: `Project system ENGINE/Backend/Features/Data/Models/DispatchRequestRecord.cs` (add `DeclineReason`, `DeclinedAtUtc`, `IsAutoDeclined`)
- Modify: `Project system ENGINE/Backend/Features/Api/DTOs/DispatchRequestDtos.cs` (append optional `DeclineReason`, `IsAutoDeclined` on request; `DeclineReason`, `DeclinedAtUtc`, `IsAutoDeclined` on response)
- Modify: `Project system ENGINE/Backend/Features/Services/Implementations/DispatchRequestService.cs` (validate 5..500 char reason on `DECLINED`, preserve `record.Description`, log reason in `AuditLog.Payload`, support wrong-agency evaluation)
- Modify: `Project system ENGINE/Backend/Features/Api/Controllers/DispatchRequestsController.cs` (enforce unit ownership / mismatch check on Responder `DECLINED`)
- Test: `Testing/Backend/DispatchDeclinePolicyTests.cs`
- Modify: `Testing/Backend/DualBffContractRegressionTests.cs` (update `DispatchRequestResponse` property count `22 -> 25`)

- [ ] **Step 1:** Write failing xUnit tests (`DispatchDeclinePolicyTests.cs`) covering missing/short reason (`400`), valid decline preserving `Description`, `AuditLog.Payload` containing sanitized `DeclineReason`, and wrong-agency mismatch flag.
- [ ] **Step 2:** Run `dotnet test "Testing\Backend\Backend.Tests.csproj" -c Release --filter "FullyQualifiedName~DispatchDeclinePolicyTests"` — confirm FAIL.
- [ ] **Step 3:** Implement strategy, model, DTOs, service, and controller updates.
- [ ] **Step 4:** Re-run targeted xUnit tests — confirm PASS.

### Task 2 (Engineer 1B): Wide-Angle GPS/IP Location Context Strategy & Live Detection Reliability (F2 + F3)
**Files:**
- Create: `Project system ENGINE/Backend/Features/Services/IncidentVision/IncidentLocationContextStrategy.cs` (`IIncidentLocationContextStrategy` + `DefaultIncidentLocationContextStrategy`)
- Modify: `Project system ENGINE/Backend/Features/Api/DTOs/Requests.cs` (append optional `Latitude`, `Longitude`, `GpsAccuracyMeters`, `PlusCode`, `LocationLabel`, `CameraFovMode` on `AnalyzeIncidentImageRequest`)
- Modify: `Project system ENGINE/Backend/Features/Api/DTOs/Responses.cs` (append optional `VisibleLandmarks`, `RoadContext`, `LocationContextUsed`, `RoboflowOnline`, `ClaudeOnline`, `DiagnosticReason` on `IncidentImageAiAnalysisResponseDto`)
- Modify: `Project system ENGINE/Backend/Features/Api/Controllers/ReportsController.cs` (resolve `SubmittedIpAddress` server-side on `AnalyzeIncidentImageAsync`)
- Modify: `Project system ENGINE/Backend/Features/Services/IncidentVision/IncidentSceneAiStrategies.cs` (inject `IIncidentLocationContextStrategy`, widen Claude prompt for wide-angle landmarks/road/location context, include geo/FOV in cache key, route dual-offline fallback to `PENDING_MANUAL_REVIEW` instead of skin-tone hard block)
- Modify: `Project system ENGINE/Backend/Features/Services/Implementations/ReportService.cs` (forward GPS, Plus Code, LocationLabel, and server IP into `AnalyzeIncidentImageAsync`)
- Test: `Testing/Backend/IncidentVisionLocationContextTests.cs`

- [ ] **Step 1:** Write failing xUnit tests (`IncidentVisionLocationContextTests.cs`) covering `<location_context>` formatting (GPS + Plus Code + IP classification), `<untrusted_user_query>` prompt-injection isolation, dual-offline fail-open (`PENDING_MANUAL_REVIEW`, zero skin-tone false block), cache-poisoning guard, and sample-incident classification matrix.
- [ ] **Step 2:** Run targeted xUnit tests — confirm FAIL.
- [ ] **Step 3:** Implement strategy, DTOs, controller IP resolution, vision prompt & offline fallback fix, and `ReportService` forwarding.
- [ ] **Step 4:** Re-run targeted xUnit tests — confirm PASS.

### Task 3 (Engineer 1C): Responder-to-Responder Messaging Vertical Slice + SignalR Publisher (F4)
**Files:**
- Create: `Project system ENGINE/Backend/Features/Data/Models/ResponderMessage.cs` (`ResponderMessage`, `ResponderMessageReadCursor`, `MessageChannelType`)
- Create: `Project system ENGINE/Backend/Features/Messaging/MessagingDtos.cs`
- Create: `Project system ENGINE/Backend/Features/Messaging/IMessageChannelAccessStrategy.cs` (4 strategies: `UnitChannel`, `Direct`, `IncidentThread`, `CommandAll`)
- Create: `Project system ENGINE/Backend/Features/Messaging/MessagingService.cs`
- Create: `Project system ENGINE/Backend/Features/Messaging/MessagesController.cs` (`GET /api/messages/channels`, `GET /api/messages`, `POST /api/messages`, `POST /api/messages/read`; hard `403` for `Civilian`)
- Modify: `Project system ENGINE/Backend/Features/Services/Interfaces/ITacticalRealtimePublisher.cs` & `SignalRTacticalRealtimePublisher.cs` (add `PublishResponderMessageAsync` -> `"ResponderMessageReceived"`)
- Test: `Testing/Backend/ResponderMessagingTests.cs`

- [ ] **Step 1:** Write failing xUnit tests (`ResponderMessagingTests.cs`) covering `Civilian` `403`, cross-unit isolation, DM sender/recipient isolation, `ClientMessageId` idempotency, unread cursor math, and SignalR broadcast invocation.
- [ ] **Step 2:** Run targeted xUnit tests — confirm FAIL.
- [ ] **Step 3:** Implement entities, DTOs, strategies, service, controller, and SignalR publisher method.
- [ ] **Step 4:** Re-run targeted xUnit tests — confirm PASS.

### Task 4 (Coordinator Sequential Sync — Shared Backend Files)
**Files:**
- Modify: `Project system ENGINE/Backend/Features/Data/AppDbContext.cs` (add `ResponderMessages` & `ResponderMessageReadCursors` `DbSet`s + unique filtered `ClientMessageId` index)
- Modify: `Project system ENGINE/Backend/Features/DBInfrastructure/StartupSchemaReconciler.cs` (add `DispatchRequests` decline columns + `ResponderMessages` & `ResponderMessageReadCursors` DDL for BOTH SQL Server & PostgreSQL)
- Modify: `Project system ENGINE/Backend/Program.cs` (register `IDispatchDeclinePolicyStrategy`, `IIncidentLocationContextStrategy`, `IMessageChannelAccessStrategy` implementations, and `IMessagingService`)

- [ ] **Step 1:** Wire shared DbContext, dual-RDBMS schema reconciler, and DI registrations cleanly.
- [ ] **Step 2:** Run full `dotnet test "Testing\Backend\Backend.Tests.csproj" -c Release --nologo -v minimal` — assert `0` failures.

---

## Wave 2 — Web Frontend Implementation (3 Parallel Disjoint Engineers)

### Task 5 (Engineer 2A): Web Decline Reason Modal & Confirm Flow (F1)
**Files:**
- Create: `Project system ENGINE/Frontend/src/UserRoles/Features/Pages/RespondersPanel/Shared/DeclineDispatchConfirmModal.tsx` (wraps `ResponderModalCard`, quick reason chips, wrong-agency mismatch badge/pre-fill, required 5..500 char reason textarea)
- Modify: `Project system ENGINE/Frontend/src/Endpoints/responderOpsApi.ts` (`respondToAdminDeployOrder(id, decision, reason?, isAutoDeclined?)` + `declineReason` / `declinedAtUtc` mapping)
- Modify: `Project system ENGINE/Frontend/src/UserRoles/Features/Pages/RespondersPanel/RequestDeployPage.tsx` (wire all 3 Decline triggers L1157/L1336/L1543 + show `declineReason` in detail modal)
- Modify: `Project system ENGINE/Frontend/src/UserRoles/Features/Pages/AdminsPanel/IncidentsPage.tsx` (wire Decline trigger L1888)

### Task 6 (Engineer 2B): Web Wide-Angle Camera & GPS Context Forwarding (F2)
**Files:**
- Modify: `Project system ENGINE/Frontend/src/Endpoints/reportsApi.ts` (add optional `latitude`, `longitude`, `gpsAccuracyMeters`, `plusCode`, `locationLabel`, `cameraFovMode` to `AnalyzeIncidentImagePayload`, and `visibleLandmarks`, `roadContext`, `locationContextUsed` to response)
- Modify: `Project system ENGINE/Frontend/src/Shared/CameraCaptureModal.tsx` (add `deviceId` camera/lens selector, `Wide (4:3 / Contain)` vs `Standard` mode toggle, wide framing prompt, forward `externalCoords` + `plusCode` + `locationLabel` + `cameraFovMode` into `analyzeIncidentImage`, display `visibleLandmarks`/`roadContext` when returned)
- Modify: `Project system ENGINE/Frontend/src/UserRoles/Features/Pages/CiviliansPanel/ReportAccidentPage.tsx` (forward GPS/PlusCode/LocationLabel into `analyzeIncidentImage` and display AI surroundings analysis)

### Task 7 (Engineer 2C): Web Responder Messaging UI & `My Reports` Icon Redesign (F4 + F5)
**Files:**
- Create: `Project system ENGINE/Frontend/src/Endpoints/messagesApi.ts`
- Create: `Project system ENGINE/Frontend/src/UserRoles/Features/Pages/RespondersPanel/Shared/ResponderMessagesDrawer.tsx` (unit channel, incident threads, DM via `ColleagueMentionPicker`, REST polling `5s` open / `15s` unread badge)
- Modify: `Project system ENGINE/Frontend/src/LayoutBars/Header.tsx` (add Responder-only Messaging trigger button with unread count badge opening `ResponderMessagesDrawer`)
- Modify: `Project system ENGINE/Frontend/src/LayoutBars/Sidebar.tsx` (replace `AlertTriangle` on Civilian `My Reports` L159 -> `FileClock`; replace `FileText` on Responder `Incident Logs`/`Reports` L104/118/132/146 -> `NotebookText`)
- Modify: `Project system ENGINE/Frontend/src/UserRoles/Features/Pages/CiviliansPanel/MyReportsHistory.tsx` (replace empty-state icon L659 -> `FileClock`)

---

## Wave 3 — Pure Mobile (`ResQTrackPureMobile`) Vertical Slice Implementation (3 Parallel Disjoint Engineers)

### Task 8 (Engineer 3A): Mobile Decline Modal & Contracts (F1)
**Files:**
- Modify: `src/Types/contracts.ts` (add `declineReason`, `declinedAtUtc`, `isAutoDeclined`, messaging DTOs, and optional wide-angle/location vision fields)
- Modify: `src/Features/Responder/Endpoints/responderOpsApi.ts` (`respondToAdminDeployOrder(idOrCode, decision, reason?, isAutoDeclined?)`)
- Create: `src/Features/Tactical/Components/DeclineDispatchModal.tsx` (quick reason chips, wrong-agency pre-fill, required 5..500 char input, Cancel/Confirm)
- Modify: `src/Features/Tactical/Components/DispatchOrderCard.tsx` (render `declineReason` badge/text on declined orders)
- Modify: `src/Features/Responder/Pages/ResponderRequestDeployScreen.tsx` (wire `DeclineDispatchModal` into both Decline triggers L436/L1143/L1347)

### Task 9 (Engineer 3B): Mobile Wide-Angle Camera, GPS Street Context & Clarity Calibration (F2 + F3)
**Files:**
- Modify: `src/Libs/Domain/addressResolver.ts` (include Nominatim `road`, `neighbourhood`, `amenity`, `building` in formatted address)
- Modify: `src/Libs/Services/imageWatermarkAndClarity.ts` (calibrate BPP threshold so clean/flat/monitor sample incident photos aren't falsely marked `BLURRY`)
- Modify: `src/Endpoints/reportsApi.ts` (forward optional geo/PlusCode/LocationLabel/`cameraFovMode` on `analyzeIncidentImage`)
- Modify: `src/Shared/Vision/AntiSpoofIncidentCamera.tsx` (add `Standard` / `Wide Scene (4:3)` toggle, wide framing prompt, emit `cameraFovMode` + street-resolved `locationLabel`)
- Modify: `src/Features/Civilian/Pages/CivilianReportScreen.tsx` & `CivilianHomeScreen.tsx` (forward GPS/PlusCode/LocationLabel/`cameraFovMode` into `analyzeIncidentImage` and show `visibleLandmarks`/`roadContext`)

### Task 10 (Engineer 3C): Mobile Responder Messaging & `My Reports` Icon Redesign (F4 + F5)
**Files:**
- Create: `src/Features/Responder/Endpoints/messagesApi.ts`
- Modify: `src/Endpoints/signalrClient.ts` (subscribe to `"ResponderMessageReceived"` via `onResponderMessage`)
- Create: `src/Features/Responder/Pages/ResponderMessagesScreen.tsx` + thin Expo Router wrapper `src/app/(responder)/messages.tsx`
- Modify: `src/Features/Responder/Pages/ResponderIncidentsScreen.tsx` (add compact Comms/Messages button in header opening `/(responder)/messages`)
- Modify: `src/app/(civilian)/_layout.tsx` (change `My Reports` icon L99 -> `FileClock`)
- Modify: `src/app/(responder)/_layout.tsx` (change `Incident Logs`/`Reports` icon L155 -> `NotebookText`)
- Modify: `src/Features/Responder/Pages/ResponderMyReportsScreen.tsx` (align header/empty icon L761/L1075 -> `NotebookText`)

---

## Wave 4 — Integrated Verification Gate (`perform-challenge` + `REF-PROD`)
- [ ] Run `dotnet test "Testing\Backend\Backend.Tests.csproj" -c Release --nologo -v minimal` — assert `0` failures.
- [ ] Run Web `npx.cmd tsc -b --force` & `npm run build` — assert exit `0`.
- [ ] Run Mobile `npm run typecheck`, `node tests/verify-pagination.mjs`, `node scripts/Verify-CrossDeviceFlex.mjs`, `scripts/Verify-CameraAndLauncher.ps1`, and `npx.cmd expo export --platform android` — assert exit `0`.
- [ ] Run `run_challenge_checks.py` on both repos + confirm `0` edits to `.env*` / `*appsettings*`.
