# ResQTrack Web App — Complex Code & `REF-PROD` Audit Report

> **Repository:** `C:\Users\provu\Desktop\INCIDENT AI SYSTEM DETECTION`  
> **Scope Audited:** `128` Backend C# files (`Project system ENGINE/Backend`) + `143` Frontend TS/TSX files (`87,029` lines, `Project system ENGINE/Frontend/src`)  
> **Governance Baseline:** `Md data/SKILL.md`, `Md data/AGENTS.md`, `Project system ENGINE/AGENTS.md`, and `REF-PROD` zero-regression refactoring standards.

---

## 1. Backend Complexity Hotspots (Top 15 C# Files)

| Rank | Relative Path (`Project system ENGINE/Backend/`) | Lines | Methods | Branches | Max Nest | Direct `AppDbContext` | Risk |
|---:|---|---:|---:|---:|---:|:---:|:---:|
| 1 | `Features/Services/IncidentVision/IncidentSceneAiStrategies.cs` | 3,016 | 85 | 306 | 10 | No | **CRITICAL** |
| 2 | `Features/Services/Verification/GovIdForensicsContracts.cs` | 2,439 | 44 | 171 | 11 | No | **CRITICAL** |
| 3 | `Features/Services/Implementations/ReportService.cs` | 2,195 | 47 | 176 | 5 | **Yes** | **CRITICAL** |
| 4 | `Features/Services/Implementations/IdentityAiService.cs` | 2,026 | 42 | 139 | 12 | **Yes** | **CRITICAL** |
| 5 | `Features/Services/Biometrics/MultiLayerBiometricLoginStrategy.cs` | 1,636 | 48 | 131 | 6 | **Yes** | **HIGH** |
| 6 | `Features/Management/Commands/CliCommandRunner.cs` | 1,361 | 31 | 175 | 5 | **Yes** | **HIGH** |
| 7 | `Features/Services/Implementations/AuthService.cs` | 1,272 | 10 | 79 | 5 | **Yes** | **HIGH** |
| 8 | `Features/Services/Vision/RoboflowWorkflowContracts.cs` | 1,206 | 38 | 81 | 6 | No | **HIGH** |
| 9 | `Features/Services/Verification/VerificationTokenContracts.cs` | 1,143 | 33 | 85 | 6 | **Yes** | **HIGH** |
| 10 | `Features/Services/Implementations/DispatchRequestService.cs` | 902 | 25 | 97 | 6 | **Yes** | **HIGH** |
| 11 | `Features/DBInfrastructure/DatabaseSeeder.cs` | 882 | 3 | 32 | 5 | Yes (Infra) | **MEDIUM** |
| 12 | `Features/Services/Implementations/TriageService.cs` | 851 | 14 | 104 | 7 | **Yes** | **HIGH** |
| 13 | `Features/Services/Biometrics/BiometricTrainingBackgroundService.cs` | 850 | 22 | 71 | 7 | **Yes** | **MEDIUM** |
| 14 | `Features/DBInfrastructure/StartupSchemaReconciler.cs` | 757 | 5 | 11 | 5 | Yes (Infra) | **MEDIUM** |
| 15 | `Features/Services/Standby/ClaudeAutoDispatchResponderStrategy.cs` | 733 | 21 | 42 | 8 | No | **MEDIUM** |

### Backend Cross-Cutting Rule Violations
1. **Direct `AppDbContext` Injection (15 non-repository files):** `ReportService`, `IdentityAiService`, `AuthService`, `DispatchRequestService`, `TriageService`, `AnalyticsService`, `UserGovernanceService`, `AlertService`, `RespondersService`, `MobileService`, `MultiLayerBiometricLoginStrategy`, `VerificationTokenContracts`, `BiometricTrainingBackgroundService`, `DispatchAllocationHelper`, `HealthController` (plus `CliCommandRunner`).
2. **Duplicated Helpers:**
   - `Truncate` in **6 files** (`AlertService`, `DispatchRequestService`, `MobileService`, `ReportService`, `TriageService`, `IncidentSceneAiStrategies`)
   - `AppendAuditLogAsync` in **5 files** (`AlertService`, `DispatchRequestService`, `ReportService`, `RespondersService`, `TriageService`)
   - `ResolveApiKey` in **4 files** (`StandbyAiController`, `ClaudeMessagesClient`, `IncidentSceneAiStrategies`, `RoboflowWorkflowContracts`)
   - `IsAuthorizedResponderOrAdmin` in **3 controllers** (`DispatchRequestsController`, `ReportsController`, `RespondersController`)
   - `TryReadString` in **3 files** (`ClaudeIncidentClosureAiStrategy`, `IncidentSceneAiStrategies`, `RoboflowWorkflowContracts`)
3. **Mega-Methods (>200 lines):** `SeedAsync` (801L), `ParseForensicOcrResponse` (496L), `RegisterWithDetailsAsync` (478L), `ExecuteLayersAsync` (401L), `CreateReportAsync` (380L), `ReconcileSqlServerAsync` (350L), `BuildSystemPrompt` (335L), `BiometricLoginWithDetailsAsync` (326L), `ReconcilePostgreSqlAsync` (322L), `TryInspectJpegDcBlocks` (291L), `EvaluateAsync` (276L), `EvaluateMatchAsync` (275L), `SelectAndDispatchOptimalUnitAsync` (242L), `AutoApprovePendingReportWithAiAsync` (237L), `MapToResponse` (235L), `ModifyDeployAsync` (229L), `ExtractIdOcrAsync` (218L), `ExecuteHybridVerificationAsync` (213L), `AllocateUnitAsync` (206L).
4. **Blocking Async & Missing `CancellationToken`:** `Program.cs` L182 & L190 (`tcp.ConnectAsync(...).Wait(300)`); EF calls omitting `ct` in `CliCommandRunner.cs` (26), `DatabaseSeeder.cs` (10), `StartupSchemaReconciler.cs` (2).
5. **Silent `catch` Blocks & Cryptic Identifiers:** Unlogged catches in `CaptureStorageHelper.cs` (7), `IncidentSceneAiStrategies.cs` (5), `VerificationTokenContracts.cs` (5), `RoboflowWorkflowContracts.cs` (3), `ReportService.cs` (2), `TriageService.cs` (1); cryptic 1–2 letter vars in `IncidentSceneAiStrategies.cs` (23) and `IdentityAiService.cs` (8).

### Safe Backend `REF-PROD` Extraction Priorities
1. Split `IncidentSceneAiStrategies.cs` (16 types) and `GovIdForensicsContracts.cs` (8 types) by existing type boundaries in the **same namespace** (zero public contract change).
2. Keep `ReportService`, `AuthService`, and `IdentityAiService` as thin facades delegating to internal workflow/prompt/mapper classes; move direct `AppDbContext` queries behind repositories.
3. Extract shared helpers (`AuditLogHelper`, `StringTruncationHelper`, `ApiKeyResolver`, `JsonElementReader`, `ResponderAuthGuard`) and replace `CliCommandRunner` `switch` cascade with `ICliCommandHandler` strategies.

---

## 2. Frontend Complexity Hotspots (Top 15 TS/TSX Files)

| Rank | Relative Path (`Project system ENGINE/Frontend/src/`) | Lines | `useState` | `useEffect` | `useRef` | Main JSX | Hardcoded Hex | Risk |
|---:|---|---:|---:|---:|---:|---:|---:|:---:|
| 1 | `Shared/SatelliteCommandMap.tsx` | 3,443 | 16 | 25 | 16 | 1,157L | 200 | **CRITICAL** |
| 2 | `LANDING_PAGE/Features/Pages/RegisterPage/RegisterPage.tsx` | 3,230 | 53 | 2 | 2 | 2,108L | 601 | **CRITICAL** |
| 3 | `LANDING_PAGE/Features/Pages/RegisterPage/ManualFacialCapturePanel.tsx` | 3,007 | 29 | 9 | 26 | 1,004L | 301 | **CRITICAL** |
| 4 | `Libs/Vision/idScanner/face/skinFaceTracker.ts` | 2,966 | 0 | 0 | 0 | 0L | 0 | **HIGH** |
| 5 | `UserRoles/Features/Pages/CiviliansPanel/ReportAccidentPage.tsx` | 2,643 | 26 | 4 | 7 | 1,278L | 357 | **HIGH** |
| 6 | `UserRoles/Features/Pages/RespondersPanel/ResponderDashboard.tsx` | 2,482 | 23 | 3 | 2 | 1,289L | 277 | **HIGH** |
| 7 | `Libs/Vision/idScanner/idTemplateRegistry.ts` | 2,220 | 0 | 0 | 0 | 0L | 0 | **MEDIUM** |
| 8 | `LANDING_PAGE/Features/Pages/LoginPage/BiometricLoginModal.tsx` | 2,210 | 19 | 6 | 24 | 534L | 134 | **HIGH** |
| 9 | `UserRoles/Features/Pages/RespondersPanel/UnitIncidentsFeed.tsx` | 2,056 | 18 | 1 | 1 | 1,191L | 239 | **HIGH** |
| 10 | `UserRoles/Features/Pages/AdminsPanel/SubmittedReportsPage.tsx` | 2,013 | 19 | 2 | 0 | 1,013L | 156 | **HIGH** |
| 11 | `UserRoles/Features/Pages/RespondersPanel/RequestDeployPage.tsx` | 1,946 | 23 | 3 | 2 | 1,079L | 245 | **HIGH** |
| 12 | `UserRoles/Features/Pages/AdminsPanel/IncidentsPage.tsx` | 1,941 | 25 | 2 | 0 | 1,192L | 186 | **HIGH** |
| 13 | `Libs/Vision/idScanner/ai/ClaudeSonnetOcrProvider.ts` | 1,834 | 0 | 0 | 0 | 0L | 0 | **MEDIUM** |
| 14 | `UserRoles/Features/Pages/RespondersPanel/MyReportsPage.tsx` | 1,794 | 21 | 3 | 1 | 1,017L | 268 | **HIGH** |
| 15 | `LayoutBars/Header.tsx` | 1,770 | 4 | 5 | 7 | 303L | 114 | **MEDIUM** |

*(Runner-up God pages also >800L / >15 `useState`: `AdminDashboard.tsx` 1,518L / 17 `useState`, `SettingsPage.tsx` 898L / 20 `useState` -> **13 God components total**.)*

### Frontend Cross-Cutting Rule Violations
1. **Redundant `useEffect` Prop-to-State Mirroring (5 files):** `ManualFacialCapturePanel.tsx`, `SatelliteCommandMap.tsx`, and 3 identical `setAvatarLoadFailed(false)` hooks across `UserSessionChip.tsx`, `CivilianProfile.tsx`, `ResponderProfile.tsx`.
2. **Monolithic State Spreads:** `SatelliteCommandMap.tsx` (16 `...prev`), `RegisterPage.tsx` (16 `...prev` + 53 `useState`), plus short-identifier spreads in `ManualFacialCapturePanel.tsx`, `ResponderDashboard.tsx`, `Header.tsx`.
3. **Direct `fetch()` in Components:** `Shared/ImageLightboxModal.tsx:162`, `LANDING_PAGE/Features/Pages/LandingPage/LandingPage.tsx:52`.
4. **Inline `window.addEventListener('resize')`:** `Shared/Dropdown.tsx:170`.
5. **Swallowed `catch` Blocks (36 across 23 files):** Led by `Header.tsx` (7), `CivilianDashboard.tsx` (5), `SatelliteCommandMap.tsx` (3), `useBackgroundIdVerification.ts` (3), `ClaudeSonnetOcrProvider.ts` (3), `RespondersRosterPage.tsx` (1 empty `catch {}`).
6. **Cryptic 1–2 Letter Identifiers & Hardcoded Hex:** `skinFaceTracker.ts` (87 short locals); `3,000+` hardcoded hex colors across top 15 TSX files (`RegisterPage.tsx` 601, `ReportAccidentPage.tsx` 357, `ManualFacialCapturePanel.tsx` 301).
7. **Duplicated Logic:** WebRTC camera stream loops (`BiometricLoginModal` vs `ManualFacialCapturePanel`), status/severity badge renderers across 6 Admin/Responder pages, inline lightboxes/overlays, and Haversine/ETA math across 7 files.

### Safe Frontend `REF-PROD` Extraction Priorities (100% Identical JSX/CSS/Colors)
1. Extract Leaflet layer hooks (`useLeafletBaseLayers`, `usePointerMarkersLayer`, `useResponderUnitsLayer`, `useDispatchTelemetrySync`) + `SatellitePointerCallout.tsx` from `SatelliteCommandMap.tsx`.
2. Group `RegisterPage.tsx` state into `useRegisterFormState.ts` + `useIdUploadOcrFlow.ts` + step subcomponents (`RegisterStep*.tsx`).
3. Unify `useBiometricCameraStream.ts` shared by `ManualFacialCapturePanel.tsx` and `BiometricLoginModal.tsx`.
4. Split `skinFaceTracker.ts` behind its existing barrel facade and consolidate Admin/Responder status badges & dossier modals.
