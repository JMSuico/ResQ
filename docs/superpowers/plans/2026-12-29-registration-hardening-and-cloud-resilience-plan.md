# ResQTrack 5-Phase Registration Hardening & Cloud Resilience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate the `$.dateOfBirth` HTTP 400 registration failure and all confirmed downstream Mobile, Web, Backend, PostgreSQL, and Supabase Storage registration blockers without altering existing UI aesthetics or security invariants.

**Architecture:** Harden all 3 layers in parallel disjoint waves: (1) Backend tolerant UTC `DateOfBirth` JSON converter, PostgreSQL-safe rollback-before-token-release transaction flow, field length/enum guards, 50 MB request limit, and Supabase Storage failure diagnostics; (2) Mobile DOB normalization, atomic verification token pairing, Phase 03 payload deduplication & 65s timeout, 502/504/503 graceful manual fallback, and input/capture guards; (3) Web atomic token pairing, DOB/age sync, static face upload downscaling, and `IMAGE_TOO_LARGE` classification.

**Tech Stack:** ASP.NET Core (.NET 10 / EF Core / Npgsql / xUnit), React Native / Expo Router (TypeScript), React 19 / Vite (TypeScript).

**Spec:** `docs/superpowers/specs/2026-12-29-registration-hardening-and-cloud-resilience-design.md`

## Global Constraints
- Strategy/OCP, universal arrow lambdas (`=>`), zero `any`, zero emojis.
- Never edit `.env*`, `appsettings*.json`, or `LocalConfig/appsettings.Local.json`.
- Preserve 100% of existing UI layouts, colors, fonts, and Tailwind/StyleSheet tokens (`REF-PROD`).
- Preserve Backend `hasIdToken ^ hasFacialToken` -> `400 INVALID_VERIFICATION_TOKEN` security contract (`RegistrationTokenAndAutoApprovalTests.cs:854-858`).
- Binary post-merge verification required: `dotnet test`, Web `tsc -b --force && npm run build`, Mobile `npm run typecheck`, and Release APK rebuild + live emulator boot verification.

---

### Task 1 (Wave 1 — Red TDD Baseline): Backend Registration Serialization & Resilience xUnit Tests

**Files:**
- Create: `Testing/Backend/RegistrationHardeningTests.cs`

**Interfaces:**
- Consumes: `RegisterRequest` (`Backend.Features.Api.DTOs`), `AuthService.RegisterWithDetailsAsync`, `GlobalExceptionMiddleware`, `FlexibleNullableDateTimeJsonConverter` (produced in Task 2).
- Produces: Deterministic xUnit tests covering flexible DOB JSON parsing (`""`, `YYYY/MM/DD`, `MM/DD/YYYY`, `May 14, 2001`, ISO UTC, invalid string), extreme `Age` validation, invalid `Unit` enum rejection, string max-length validation, `BadHttpRequestException(413)` status preservation, and PostgreSQL-safe rollback ordering.

- [ ] **Step 1: Write failing xUnit tests** in `Testing/Backend/RegistrationHardeningTests.cs` verifying:
  - `RegisterRequest` deserializes `""`, `"2004/02/20"`, `"02/20/2004"`, `"Feb 20, 2004"`, `"2004-2-5"`, and `"2004-02-20T00:00:00+08:00"` into UTC midnight `DateTime(y, m, d, 0, 0, 0, DateTimeKind.Utc)` (or `null` for `""`).
  - `AuthService.RegisterWithDetailsAsync` rejects extreme `Age` (`9999` or `-5`), invalid `Unit` enum, and over-length fields (`PhoneNumber` > 30, `Sex` > 20) with `400 VALIDATION_ERROR` instead of throwing 500 or returning fake `409 EMAIL_CONFLICT`.
  - `GlobalExceptionMiddleware` preserves `413` from `BadHttpRequestException("Request body too large", 413)` instead of returning `500`.
- [ ] **Step 2: Run `dotnet test --filter RegistrationHardeningTests`** and verify new tests fail before Task 2 implementation.

---

### Task 2 (Wave 2A — Backend Registration & Postgres Engineer): Converter, Transaction Safety, Validation & Diagnostics

**Files:**
- Create: `Project system ENGINE/Backend/Features/Helpers/Infrastructure/FlexibleNullableDateTimeJsonConverter.cs`
- Modify: `Project system ENGINE/Backend/Features/Api/DTOs/Requests.cs`
- Modify: `Project system ENGINE/Backend/Features/Api/Controllers/AuthController.cs`
- Modify: `Project system ENGINE/Backend/Features/Services/Implementations/AuthService.cs`
- Modify: `Project system ENGINE/Backend/Features/Api/Middleware/GlobalExceptionMiddleware.cs`
- Modify: `Project system ENGINE/Backend/Features/Helpers/Infrastructure/SupabaseCaptureStorageStrategy.cs`

**Interfaces:**
- Produces: `FlexibleNullableDateTimeJsonConverter` attached to `RegisterRequest.DateOfBirth`; `[RequestSizeLimit(52_428_800)]` on `AuthController.RegisterAsync`.

- [ ] **Step 1: Implement `FlexibleNullableDateTimeJsonConverter`** supporting `null`, `""`/whitespace -> `null`, ISO `YYYY-MM-DD`, `YYYY-M-D`, `YYYY/MM/DD`, `MM/DD/YYYY`, `DD/MM/YYYY`, `MMM dd, yyyy`, `MMM. dd, yyyy`, `dd MMM yyyy`, ISO timestamps (preserving calendar date as UTC midnight `DateTimeKind.Utc`).
- [ ] **Step 2: Annotate `RegisterRequest.DateOfBirth`** in `Requests.cs` with `[JsonConverter(typeof(FlexibleNullableDateTimeJsonConverter))]`.
- [ ] **Step 3: Harden `AuthService.RegisterWithDetailsAsync`**:
  - Roll back `regTransaction` **before** calling `_tokenCacheStrategy.ReleaseConsumedPairAsync(...)` so PostgreSQL never throws `25P02`.
  - Inspect unique-constraint SQL states (`23505`, `2601`, `2627`) before returning `409 EMAIL_CONFLICT`; return `400 VALIDATION_ERROR` for `22001` truncation and log unexpected DB errors cleanly.
  - Validate `Age` (`0..150`), `Enum.IsDefined(typeof(ResponderUnitType), request.Unit)`, and string length limits against `User` / `UserConsent` / `IdentityVerificationRecord` columns before insert.
  - Wrap second `SaveChangesAsync(ct)` in `try/catch` (rollback first, then release consumed tokens) and wrap post-commit `auditRepo.AddAsync` in non-fatal `try/catch`.
- [ ] **Step 4: Add `[RequestSizeLimit(52_428_800)]` to `AuthController.RegisterAsync`** and preserve `BadHttpRequestException.StatusCode` in `GlobalExceptionMiddleware`.
- [ ] **Step 5: Add non-secret HTTP status/error logging in `SupabaseCaptureStorageStrategy.SaveEncryptedAsync`** when Supabase returns non-2xx or times out.
- [ ] **Step 6: Run `dotnet test "Testing\Backend\Backend.Tests.csproj"`** and verify all 292+ tests pass (Exit Code `0`).

---

### Task 3 (Wave 2B — Mobile Registration Flow Engineer): DOB, Atomic Tokens, Phase 03 Dedup, 65s Timeout & Capture Guards

**Files:**
- Modify: `C:\Users\provu\Desktop\ResQTrackPureMobile\src\Libs\Domain\ocrValidators.ts`
- Modify: `C:\Users\provu\Desktop\ResQTrackPureMobile\src\Endpoints\apiClient.ts`
- Modify: `C:\Users\provu\Desktop\ResQTrackPureMobile\src\Features\Auth\Endpoints\authApi.ts`
- Modify: `C:\Users\provu\Desktop\ResQTrackPureMobile\src\Features\Auth\Endpoints\identityApi.ts`
- Modify: `C:\Users\provu\Desktop\ResQTrackPureMobile\src\Types\contracts.ts`
- Modify: `C:\Users\provu\Desktop\ResQTrackPureMobile\src\Features\Auth\Pages\RegisterScreen.tsx`
- Modify: `C:\Users\provu\Desktop\ResQTrackPureMobile\src\Features\Auth\Components\GovIdCaptureCard.tsx`
- Modify: `C:\Users\provu\Desktop\ResQTrackPureMobile\src\Features\Auth\Components\BiometricLivenessCamera.tsx`

**Interfaces:**
- Consumes: Backend `POST /api/register`, `POST /api/identity/ocr/extract`, `POST /api/identity/biometrics/analyze-geometry`.
- Produces: Per-request `timeoutMs` & `disableFailoverRetry` options on `apiClient.ts`, normalized ISO DOB submission, atomic `(idVerificationToken, facialVerificationToken)` submission, deduplicated Phase 03 payload.

- [ ] **Step 1: Enhance `ocrValidators.ts`**: support ISO timestamps with time suffix, dotted months (`APR. 12, 1998`), and compact 8-digit dates (`YYYYMMDD`); remove `'1995-05-15'` and `'1996-05-14'` from `BANNED_EXACT_SPECIMEN_TOKENS`.
- [ ] **Step 2: Enhance `apiClient.ts`, `authApi.ts`, `identityApi.ts`, `contracts.ts`**:
  - Add optional `timeoutMs` and `disableFailoverRetry` to `RequestOptions`; set `65000ms` for OCR/biometrics/register and `disableFailoverRetry: true` for `POST /api/register`.
  - Forward `geometricSignatureJson` and `normalizedDescriptor128D` from `analyzeFacialGeometry` and declare them on `RegisterPayload`.
- [ ] **Step 3: Fix `RegisterScreen.tsx`**:
  - Normalize `dateOfBirth` via `normalizeFlexibleDobToIso()` on blur, age calculation, and before submit; validate non-empty DOB format in `canAdvanceFromStep(1)`; prevent stale manual `age` from masking an underage DOB.
  - Gate verification tokens atomically: send `idVerificationToken` and `facialVerificationToken` ONLY when **both** exist; omit both otherwise.
  - Reset `facePassed` and `facialVerificationToken` whenever Front/Back ID is recaptured or `idType` changes.
  - Fix Phase 03 infinite loop when `idVerificationToken === null` and backend returns `success: true, isLiveHuman: true, facialVerificationToken: null`.
  - Deduplicate Phase 03 payload (omit duplicate `frontIdDataUrl` / `centerFrameDataUrl` / duplicate `poseFramesJson` when 4 frames + `frontIdImageBase64` are already sent, and remove redundant parallel `detectRoboflowFace` & `detectRoboflowId` calls).
  - Map HTTP `429`, `500`, `502`, `503`, `504`, `0` to `PENDING_MANUAL_REVIEW`, and merge any visible OCR fields returned inside HTTP `503` `err.data`.
  - Add DB-matching `maxLength` props on inputs, clear `submitError` on `navigateToStep`, and show clear Pending Approval feedback when `response.status === 'Pending'`.
- [ ] **Step 4: Fix `GovIdCaptureCard.tsx` & `BiometricLivenessCamera.tsx`**:
  - Resize tall portrait ID images using `Math.max(sourceWidth, sourceHeight) > GOV_ID_TARGET_WIDTH`.
  - Order `framesBase64` deterministically by pose key (`CENTER`, `RIGHT`, `LEFT`, `BLINK`) and guard `Modal.onRequestClose` when `isCapturing` is true.
- [ ] **Step 5: Run `npm run typecheck`** in `C:\Users\provu\Desktop\ResQTrackPureMobile` and confirm Exit Code `0`.

---

### Task 4 (Wave 2C — Web Registration Parity Engineer): Atomic Token Pairing, DOB/Age Sync & Upload Downscaling

**Files:**
- Modify: `Project system ENGINE/Frontend/src/LANDING_PAGE/Features/Pages/RegisterPage/RegisterPage.tsx`
- Modify: `Project system ENGINE/Frontend/src/LANDING_PAGE/Features/Pages/RegisterPage/ManualFacialCapturePanel.tsx`
- Modify: `Project system ENGINE/Frontend/src/Hooks/useBackgroundIdVerification.ts`
- Modify: `Project system ENGINE/Frontend/src/Services/Verification/ClaudeSonnetOcrProvider.ts`

- [ ] **Step 1: Gate `idVerificationToken` by `isAiAutoApproveReady`** in `RegisterPage.tsx:1060-1063` so Web never sends a one-sided token pair.
- [ ] **Step 2: Normalize `dateOfBirth`** cleanly to ISO `YYYY-MM-DD` (or `undefined` when empty), and clear stale `age` when DOB changes to underage (`RegisterPage.tsx:2069-2074`).
- [ ] **Step 3: Downscale static face photo upload** in `ManualFacialCapturePanel.tsx` (max 720px JPEG @ 0.80) before populating pose frames so static fallback never exceeds Kestrel's body limit.
- [ ] **Step 4: Add `IMAGE_TOO_LARGE`** to `VALID_OCR_ERROR_CODES` (`ClaudeSonnetOcrProvider.ts`) and `KNOWN_ERROR_CODES` (`useBackgroundIdVerification.ts`).
- [ ] **Step 5: Run `tsc -b --force && npm run build`** in `Project system ENGINE/Frontend` and confirm Exit Code `0`.

---

### Task 5 (Wave 4 — Integrated Verification & Zero-Config Release APK Rebuild)

- [ ] **Step 1:** Run full Backend xUnit suite (`dotnet test "Testing\Backend\Backend.Tests.csproj"`), Web production build (`tsc -b --force && npm run build`), and Mobile TypeScript check (`npm run typecheck`).
- [ ] **Step 2:** Rebuild standalone Android Release APK (`ResQTrack-Client-PreDeploy-Release.apk`) with `EXPO_PUBLIC_API_URL=https://resqtrack-backend-9vvg.onrender.com` baked in, verify `RENDER_URL_BAKED=True`, and run live `Pixel_4a` emulator boot verification (`LIVE_APP_PID`, zero crashes).
- [ ] **Step 3:** Confirm zero `.env*` / `appsettings*.json` edits and provide exact Git push commands so Render & Vercel auto-deploy the Backend + Web fixes.
