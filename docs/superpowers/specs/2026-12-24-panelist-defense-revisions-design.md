# ResQTrack Panelist Defense Revisions — Software Architecture & Design Spec (Replanned)

> **Date:** 2026-12-24  
> **Classification:** Architectural (Backend `.NET 10` + Shared `ResQTrackDb` + Web Portals `:1996–:1998` + Pure Native Mobile `ResQTrackPureMobile`)  
> **Governance:** Strictly obeys `Md data/SKILL.md`, `Md data/AGENTS.md`, `ResQTrackPureMobile/SKILL.md`, `REF-PROD` zero-regression rules, Strategy Pattern / OCP, Universal `=>` lambdas, Zero `any`, Zero emojis, Dual-BFF Option B, `403 ADMIN_MOBILE_FORBIDDEN`, and Environment Preservation (zero edits to `.env*` or `*appsettings*`).

---

## 1. Strict Scope Boundary (Software-Only)

### Excluded (Paperwork / Human Agency Coordination — Out of Code Scope)
- **Ms. Rhea N. Acevedo (#1–#5):** Excluded entirely (manuscript/documentation only).
- **Mr. Nicholas Kitch James S. Gajetela (#2, #5, #6):** Excluded (agency ethics coordination, agency printable form formats, agency road-accident severity terms).
- **Dr. Sugar Mae Galeza (#2):** Excluded (agency ethics/terminology coordination).

### Included (5 Pure Software Deliverables)

| Feature ID | Panelist Source | Software Deliverable | Affected Surfaces |
| :--- | :--- | :--- | :--- |
| **F1** | Mr. Kitch #1 + Dr. Sugar #1 | **Responder Decline Reason, Confirmation Modal & Wrong-Agency Auto/Manual Handling** | Backend + Web + Mobile |
| **F2** | Mr. Kitch #3 + Client GPS/IP Note | **Wide-Angle Incident Capture + GPS/Plus Code/IP AI Surroundings & Location Analysis** | Backend AI + Web + Mobile |
| **F3** | Mr. Kitch #4 | **Live Camera Sample-Incident Detection Reliability, Clarity Calibration & Security Validation Suite** | Backend AI + Mobile Clarity + xUnit Tests |
| **F4** | Dr. Sugar #3 | **Responder-to-Responder Messaging (Shared DB + SignalR `/hubs/tactical` + REST Fallback)** | Backend + Web + Mobile |
| **F5** | Dr. Sugar #4 | **`My Reports` / `Incident Logs` Icon Redesign (`FileClock` & `NotebookText`)** | Web + Mobile |

---

## 2. Architecture & Design Per Deliverable

### F1 — Responder Decline Reason, Confirmation Prompt & Wrong-Agency Handling
- **Root-Cause Fixes Observed in Current Code:**
  - `DispatchRequestService.cs:235-238` currently overwrites `record.Description` with `request.Notes` when declining (permanently erasing the original dispatch description).
  - All 3 Web `RequestDeployPage.tsx` buttons (`L1157, L1336, L1543`), Admin `IncidentsPage.tsx` (`L1888`), and both Mobile `ResponderRequestDeployScreen.tsx` triggers (`L436, L1143, L1347`) immediately fire `DECLINED` with zero confirmation prompt and hardcoded dummy text.
  - `AuditLog.Payload` omits the decline reason, and `DispatchRequestsController.cs:46` lacks a cross-agency `DECLINED` check.
- **Backend Design:**
  - **Model & Schema (`DispatchRequestRecord.cs` + `StartupSchemaReconciler.cs` for BOTH SQL Server & PostgreSQL):** Add nullable `DeclineReason` (`NVARCHAR(500)` / `varchar(500)`), `DeclinedAtUtc`, and `IsAutoDeclined` (`bool`, default `false`). Preserve `record.Description` untouched when `normalizedStatus == "DECLINED"`.
  - **DTO (`DispatchRequestDtos.cs`):** Add optional `string? DeclineReason = null, bool IsAutoDeclined = false` to `UpdateDispatchStatusRequest`, and append optional `DeclineReason`, `DeclinedAtUtc`, `IsAutoDeclined` to `DispatchRequestResponse` (updating `DualBffContractRegressionTests` property-count assertion intentionally in the same wave).
  - **Service & Strategy (`IDispatchDeclinePolicyStrategy` + `DispatchRequestService.cs`):**
    - Enforce required sanitized `DeclineReason` (`5..500` chars) on `DECLINED`; append `DeclineReason` and `IsAutoDeclined` into the chained SHA-256 `AuditLog.Payload`.
    - **Auto/Manual Wrong-Agency Handling:** Evaluate `EvaluateApplicability(callerUnit, targetUnit, category)`:
      - When a dispatch targets an inapplicable agency (e.g., `StructuralFire` assigned to `RHU`, or `targetUnit` differs from `callerUnit`), expose `isWrongAgencyMismatch: true` so the Decline modal pre-selects `"Not applicable to this agency — reroute to Admin"` (manual confirm) **and** allow server-side auto-decline/reassignment flagging (`IsAutoDeclined = true`, `Status = "DECLINED"`, Admin alert raised via `TacticalHub` `DispatchOrderChanged`) when explicitly invoked or mismatched.
- **Web & Mobile UI (`REF-PROD` — Zero Existing Style/Color Regressions):**
  - **Web:** Shared `DeclineDispatchConfirmModal.tsx` (using `ResponderModalCard`) wired into `RequestDeployPage.tsx` (all 3 triggers) and `IncidentsPage.tsx`.
  - **Mobile:** Shared `DeclineDispatchModal.tsx` (using `ClayCard` + `KeyboardAvoidingView`) wired into `ResponderRequestDeployScreen.tsx` (`DispatchOrderCard` + Inspect modal).
  - Both modals display the target order code/title, quick-select reason chips (*Unit currently engaged*, *Vehicle/equipment unavailable*, *Insufficient crew*, *Not applicable to this agency*, *Duplicate request*, *Accidental tap / other*), required reason text input (`5..500` chars), and Cancel / Confirm Decline buttons. Display `declineReason` cleanly on declined cards & detail views.

---

### F2 — Wide-Angle Incident Capture + GPS & IP AI Surroundings/Location Analysis
- **Client Requirement Anchor:** When a reporter takes a **wide-angle photo** of the actual incident area because they don't know where they are, the AI analyzes the surroundings/landmarks **grounded on the reporter's GPS coordinates, Plus Code, and server-resolved IP address**.
- **Backend Design (`IIncidentLocationContextStrategy` — Strategy Pattern / OCP):**
  - Extend `AnalyzeIncidentImageRequest` (`Requests.cs:137-144`) with optional trailing fields: `double? Latitude = null`, `double? Longitude = null`, `double? GpsAccuracyMeters = null`, `string? PlusCode = null`, `string? LocationLabel = null`, `string? CameraFovMode = null` (`"WIDE_ANGLE" | "STANDARD"`).
  - Resolve `SubmittedIpAddress` **strictly server-side** inside `ReportsController.AnalyzeIncidentImageAsync` via `ClientNetworkHelper.ResolveClientIpAddress(HttpContext)` (never trust client-supplied IP).
  - Create `IncidentLocationContextStrategy` (`IIncidentLocationContextStrategy`) that formats GPS coordinates, accuracy (meters), municipal Plus Code (`OpenLocationCodeHelper.FormatWithPlusCode`), optional `LocationLabel`, and server-resolved IP classification (`LOOPBACK` / `PRIVATE_LAN` / `PUBLIC_IP`) into a structured `<location_context>` block (strictly isolated from `<untrusted_user_query>`).
  - Update `ClaudeHaikuIncidentVisionStrategy` prompt to analyze **wide-angle surroundings, visible landmarks, road type/signage, storefronts/structures, and GPS/Plus Code location alignment**, returning optional trailing fields on `IncidentImageAiAnalysisResponseDto`: `VisibleLandmarks`, `RoadContext`, `LocationContextUsed`.
  - Forward `resolvedLatitude`, `resolvedLongitude`, `sanitizedLocationLabel`, Plus Code, and `submittedIpAddress` from `ReportService.CreateReportAsync` & `AutoApprovePendingReportWithAiAsync` into `AnalyzeIncidentImageAsync`.
  - Include `Latitude`, `Longitude`, `PlusCode`, and `CameraFovMode` in `DualStageIncidentSceneAiStrategy` cache key (keeping cache-poisoning guard intact).
- **Web & Mobile Camera Design:**
  - **Mobile (`AntiSpoofIncidentCamera.tsx`):** Add `Standard` / `Wide Scene (4:3)` toggle favoring full `4:3` sensor ratio (wider FOV than cropped `16:9`), wide-angle framing guide (`"Step back to capture incident & surrounding landmarks"`), and forward `latitude`, `longitude`, `gpsAccuracyMeters`, `plusCode`, `locationLabel`, and `cameraFovMode` from `CivilianReportScreen.tsx` & `CivilianHomeScreen.tsx` into `analyzeIncidentImage`.
  - **Mobile (`addressResolver.ts`):** Extend `NominatimAddress` with `road`, `neighbourhood`, `amenity`, `building` so GPS reverse geocoding captures street/landmark context automatically.
  - **Web (`CameraCaptureModal.tsx` & `ReportAccidentPage.tsx`):** Add camera `deviceId` selector (`enumerateDevices()` for physical ultra-wide lenses/webcams), `Wide (4:3 / Contain)` vs `Standard` framing toggle (stops `object-cover` from cropping edge landmarks), and forward `externalCoords` + `plusCode` + `locationLabel` + `cameraFovMode` into `analyzeIncidentImage`.

---

### F3 — Live Camera Sample-Incident Detection Reliability & Security Validation
- **Root Causes in Code Fixed Here (No `.env` / `appsettings*` Edits):**
  1. **Offline Hard-Block Fix (`IncidentSceneAiStrategies.cs:1458-1469, 2794`):** When both online vision providers fail/timeout/are unavailable, `BuildFallbackSceneAnalysis` currently hard-rejects daytime crashes/medical scenes as `NonIncident` when hints are blank, and its `>= 14%` skin-tone heuristic falsely rejects photos showing hands/desks/warm walls as `"Normal human face"`. **Fix:** Route offline/provider-unavailable captures to **`PENDING_MANUAL_REVIEW`** (`IsNonIncidentRejection = false`, `RequiresManualVerification = true`) instead of blocking submission — while keeping strict non-incident rejection active when an online AI model confidently confirms a non-incident or when explicit non-incident markers appear.
  2. **Mobile Clarity Calibration (`imageWatermarkAndClarity.ts:53-86`):** Calibrate the JPEG bytes-per-pixel threshold (`0.09 BPP`) and add safe minimum variance handling so clean/flat/backlit sample incident images aren't falsely flagged `BLURRY`.
  3. **Safe Diagnostic Visibility (Zero Secrets):** Surface non-secret provider readiness status (`RoboflowOnline`, `ClaudeOnline`, `DiagnosticReason`) in `IncidentImageAiAnalysisResponseDto` so failures are transparent during testing without leaking keys.
  4. **Automated Reliability & Security Validation Suite (`Testing/Backend/IncidentVisionLocationContextTests.cs`):** Deterministic xUnit tests validating:
     - Daytime vehicular crash, night crash, structural/vehicle fire, medical emergency, screen-captured sample image, non-incident selfie/portrait, blurry frame, offline fail-open to `PENDING_MANUAL_REVIEW`, cache-poisoning guard (never caches offline/error), and prompt-injection isolation (`<untrusted_user_query>` cannot override `<location_context>` or force auto-approval).

---

### F4 — Responder-to-Responder Messaging (Coordination & Communication)
- **Dedicated Vertical Slice (`Features/Messaging`) — Zero Pollution of `Reports` Table:**
  - **Entities & Schema (`ResponderMessage.cs` + `StartupSchemaReconciler.cs` for BOTH SQL Server & PostgreSQL):**
    - `ResponderMessages`: `Id (Guid)`, `ChannelType` (`UnitChannel`, `Direct`, `IncidentThread`, `CommandAll`), `ChannelKey (indexed)`, `SenderId (FK -> Users)`, `SenderName`, `SenderUnit`, `RecipientUserId?`, `IncidentId?`, `Body (sanitized max 2000)`, `ReplyToMessageId?`, `TaggedUserIdsJson?`, `CreatedAtUtc (indexed)`, `ClientMessageId? (unique filtered index)`.
    - `ResponderMessageReadCursors`: composite key `(UserId, ChannelKey)`, `LastReadAtUtc`.
  - **Access & Fan-Out Strategy (`IMessageChannelAccessStrategy`):**
    - `UnitChannelStrategy` (same normalized unit + `LDRRMO_Admin` -> `unit:{UNIT}`, `admin:command`).
    - `DirectMessageStrategy` (sender & recipient only -> `user:{senderId}`, `user:{recipientId}`).
    - `IncidentThreadStrategy` (reuses `ReportRepository.IsVisibleToResponder` + `LDRRMO_Admin` -> visibility unit groups + `admin:command`).
    - `CommandAllRespondersStrategy` (`Responder` + `LDRRMO_Admin` -> `role:Responder`, `admin:command`).
    - **Hard RBAC Guard:** `UserRole.Civilian` always receives `403 Forbidden`.
  - **Realtime + REST Fallback:**
    - Extend `ITacticalRealtimePublisher` & `SignalRTacticalRealtimePublisher` with `PublishResponderMessageAsync` emitting `"ResponderMessageReceived"` on existing `/hubs/tactical`.
    - `MessagesController` (`/api/messages`): `GET /channels`, `GET /?channelKey=&before=&limit=50`, `POST /`, `POST /read`.
  - **Clients:**
    - **Web:** `src/Endpoints/messagesApi.ts` + `ResponderMessagesDrawer.tsx` (reuses `ColleagueMentionPicker.tsx`, accessible from Responder Header/Dashboard; REST polling `5s` open / `15s` unread badge).
    - **Mobile:** `src/Features/Responder/Endpoints/messagesApi.ts`, `onResponderMessage` in `src/Endpoints/signalrClient.ts`, and `src/Features/Responder/Pages/ResponderMessagesScreen.tsx` + thin route `src/app/(responder)/messages.tsx` (accessible from Responder Dashboard/Header without bloating the bottom dock).

---

### F5 — `My Reports` & `Incident Logs` Icon Redesign
- **Web Civilian `Sidebar.tsx:159` & `MyReportsHistory.tsx:659`:** Replace `AlertTriangle` / `FileText` with **`FileClock`** (clearly depicts personal report history & status tracking, distinct from `AlertTriangle` alerts/dispatches).
- **Web Responder `Sidebar.tsx:104,118,132,146`:** Replace generic `FileText` with **`NotebookText`** (official field incident logs).
- **Mobile `(civilian)/_layout.tsx:99`:** Replace `FileText` with **`FileClock`**.
- **Mobile `(responder)/_layout.tsx:155` & `ResponderMyReportsScreen.tsx:761,1075`:** Replace `FileText` / colliding `ClipboardList` with **`NotebookText`**.
- **Web Admin `Submitted Reports`:** Keep **`FileCheck`** (already clear and distinct).
