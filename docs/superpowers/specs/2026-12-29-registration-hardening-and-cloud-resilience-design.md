# ResQTrack 5-Phase Registration Hardening & Cloud Resilience Design Spec

- **Date:** 2026-12-29
- **Classification:** Architectural / Cross-Stack Contract & Resilience Fix (Backend + Pure Mobile + Web Frontend)
- **Triggering Incident:** Mobile Release APK (`ResQTrackPureMobile`) failed on Phase 05 (`POST /api/register`) with HTTP 400:
  `The JSON value could not be converted to Backend.Features.Api.DTOs.RegisterRequest. Path: $.dateOfBirth`
  while Phase 03 also degraded to `Pending Manual Review`, exposing a chain of secondary blockers across Mobile, Web, PostgreSQL, and Supabase Storage.

---

## 1. Confirmed Issues Inventory (All 3 Audit Layers)

### P0 — Immediate Registration Blockers
1. **`$.dateOfBirth` HTTP 400 JSON Model-Binding Failure (Mobile + Backend + Web edge case)**
   - **Mobile:** `RegisterScreen.tsx:271-281, 522-558, 673, 1222-1231` accepts free-text DOB input without normalizing via `normalizeFlexibleDobToIso()` before submit or validating format in `canAdvanceFromStep()`. Sending `2004/02/20`, `02/20/2004`, `May 14, 2001`, or `1999-5-4` crashes ASP.NET Core `DateTime?` binding (`Requests.cs:32`).
   - **Backend:** `RegisterRequest.DateOfBirth` (`Requests.cs:32`) uses default `System.Text.Json` `DateTime?` binding, rejecting `""`, slash/US/PH/month-name formats, and unpadded ISO dates.
   - **Web:** `RegisterPage.tsx:369, 394, 1038` and `useBackgroundIdVerification.ts:455` allow unparsed OCR date strings or `""` to reach `dateOfBirth: dateOfBirth.trim()`.
   - **OCR Validator:** `ResQTrackPureMobile/src/Libs/Domain/ocrValidators.ts:95-109, 315-368, 402` fails on ISO timestamps with time suffixes, dotted month abbreviations (`APR. 12, 1998`), and compact 8-digit dates, and falsely drops legitimate DOBs `'1995-05-15'` and `'1996-05-14'` via `BANNED_EXACT_SPECIMEN_TOKENS`.

2. **Half-Token XOR Rejection (`400 INVALID_VERIFICATION_TOKEN`) on Both Mobile & Web**
   - **Backend Invariant (Locked):** `TokenVerifiedAutoApprovalStrategy` (`VerificationTokenContracts.cs:1025-1040`, verified by `RegistrationTokenAndAutoApprovalTests.cs:854-858`) intentionally rejects `hasIdToken ^ hasFacialToken` with `400 INVALID_VERIFICATION_TOKEN`.
   - **Mobile (`RegisterScreen.tsx:688-689`) & Web (`RegisterPage.tsx:1060-1063`):** Both send `idVerificationToken` even when Phase 03 falls back to `Pending Manual Review` (`facialVerificationToken` is `undefined`), causing every Phase-02-verified + Phase-03-manual-fallback registration (including the exact screenshot scenario!) to hard-fail with HTTP 400.

3. **Phase 03 Infinite Rejection Loop When Phase 02 Fell Back to `PENDING_MANUAL_REVIEW`**
   - **Mobile (`RegisterScreen.tsx:457-472`) vs Backend (`IdentityAiService.cs:952-966`):** When Phase 02 has no `idVerificationToken`, Phase 03 passes live Face-to-ID match and returns HTTP 200 with `success: true, isLiveHuman: true, facialVerificationToken: null, requiresPendingManualReview: false`. Mobile's check requires `facialVerificationToken || requiresPendingManualReview`, falsely rejecting valid live captures in an infinite loop.

4. **Phase 03 11-Duplicate-Image Payload + Redundant Parallel Roboflow Calls -> 25s Timeout Fallback**
   - **Mobile (`RegisterScreen.tsx:324, 426-444`):** `analyzeFacialGeometry` sends 11 base64 image copies (4 frames + `centerFrameDataUrl` + 4 copies inside `poseFramesJson` + `frontIdImageBase64` + `frontIdDataUrl`) AND fires redundant parallel `detectRoboflowFace` / `detectRoboflowId` calls (Backend already calls Roboflow internally). Over mobile data + Render Free Tier + 30s Claude Vision timeout, this exceeds Mobile's `25s` `REQUEST_TIMEOUT_MS` (`apiClient.ts:106`), forcing Phase 03 into `Pending Manual Review`.

5. **Render 502/504 Cold-Start Hard Rejection + Stale Paired Tokens on Edit**
   - **Mobile (`RegisterScreen.tsx:399, 490`):** Only `503` and `0` fall back to `PENDING_MANUAL_REVIEW`; Render gateway `502`/`504` or Anthropic `429`/`500` hard-reject the ID/face.
   - **Mobile (`RegisterScreen.tsx:283-293, 1065-1081`):** Retaking Front/Back ID or switching `idType` clears `idVerificationToken` without clearing `facePassed` / `facialVerificationToken`, causing HTTP 400 pairing mismatch on submit.

6. **PostgreSQL `25P02` Aborted-Transaction Crash + Blanket `409 EMAIL_CONFLICT` (`AuthService.cs:347-356`)**
   - Inside `catch (DbUpdateException)`, `AuthService.cs:353` calls `ReleaseConsumedPairAsync(...)` (SQL `ExecuteUpdateAsync` on the same aborted PostgreSQL transaction) **before** `regTransaction.RollbackAsync(ct)` on line 354, causing an unhandled `PostgresException 25P02` -> HTTP 500.
   - All `DbUpdateException` errors (including `22001` string truncation on unbounded DTO fields) are misreported as `409 EMAIL_CONFLICT`.
   - Uncaught second `SaveChangesAsync(ct)` (line 463) leaves tokens permanently marked consumed in `StandbyCache`; uncaught post-commit `auditRepo.AddAsync` (line 484) returns 500 after committing the user.

### P1 — Cloud, Storage & Request-Limit Failure Modes
7. **HTTP 503 OCR Response Body Discarded on Mobile (`RegisterScreen.tsx:385-405`):** When Backend returns HTTP 503 with extracted OCR fields (`requiresPendingManualReview: true`), `apiClient.ts` throws `ApiError` and Mobile discards `err.data` instead of populating the visible extracted fields for manual review.
8. **Unbounded DTO Field Lengths, Unvalidated `Age`/`Unit`, & `413` Masked as `500`:**
   - `AuthService.cs:280` throws `ArgumentOutOfRangeException` on extreme `Age`; `Unit` enum is unchecked; `User`/`UserConsent`/`IdentityVerificationRecord` tight `varchar(N)` columns (`20`/`30`/`50`/`80`/`100`/`150`) have no pre-insert validation/clamping.
   - `AuthController.RegisterAsync` lacks `[RequestSizeLimit]`, and `GlobalExceptionMiddleware.cs:34` turns `BadHttpRequestException` (`413`) into `500`.
   - Web static face upload fallback (`ManualFacialCapturePanel.tsx:1389, 1460-1462`) duplicates an unscaled 5 MB image 8x (~52 MB JSON), blowing past Kestrel's 30 MB default limit.
9. **Supabase Storage Observability & Near-5MB Overhead (`SupabaseCaptureStorageStrategy.cs`, `CaptureStorageHelper.cs`):**
   - `SaveEncryptedAsync` logs zero diagnostics on non-2xx HTTP responses or timeouts; AES-256-GCM adds 32 bytes to a 5,242,880-byte image (exceeding a strict 5 MB bucket cap).
10. **Mobile Non-Idempotent `POST /api/register` Auto-Retry & 25s Timeout (`apiClient.ts:106, 475-480`):**
    - `POST /api/register` uploads ~2–3.5 MB + triggers 3 Supabase uploads; a 25s client timeout can leave the account created server-side while retrying hits `409 EMAIL_CONFLICT`, and failover re-probe can switch away from Render.

### P2 — Parity, Validation & UX Issues
11. **Tall Portrait ID Resize Bug (`GovIdCaptureCard.tsx:50-73`):** Only checks `sourceWidth > 1400`, skipping tall images with `height > 8192`.
12. **Mobile Phase 03 Biometric Descriptor Stripped (`identityApi.ts:128-178`):** `geometricSignatureJson` and `normalizedDescriptor128D` are not forwarded to `POST /api/register`, and `framesBase64` is not ordered by pose key (`BiometricLivenessCamera.tsx:290`).
13. **Web/Mobile Underage DOB Bypass & Minor UX Polish:**
    - Stale manual `age` masks underage DOB changes (`RegisterScreen.tsx:228`, `RegisterPage.tsx:313, 2069-2074`).
    - Web `VALID_OCR_ERROR_CODES` / `KNOWN_ERROR_CODES` omit `IMAGE_TOO_LARGE`.
    - Mobile `navigateToStep` leaves stale `submitError`, `Modal.onRequestClose` allows hardware back mid-liveness capture, and `Pending` registration redirects without a clear pending-approval confirmation notice.

---

## 2. Recommended Architecture & Design

### Approach Selected (Recommended): Cross-Stack Contract Hardening + Strategy-Compliant Tolerant Parsing
Instead of patching only the Mobile DOB input (which would immediately hit Bug #2 XOR token rejection, Bug #4 Phase 03 timeout, and Bug #6 PostgreSQL `25P02` crash), we harden all 3 layers cleanly with zero UI/color regressions:

1. **Backend (`Project system ENGINE/Backend`):**
   - **Strategy/Converter:** Add `FlexibleNullableDateTimeJsonConverter` (`Features/Helpers/Infrastructure/FlexibleNullableDateTimeJsonConverter.cs`) and apply `[JsonConverter(typeof(FlexibleNullableDateTimeJsonConverter))]` to `RegisterRequest.DateOfBirth`. Accepts ISO (`YYYY-MM-DD`, timestamps), slash (`YYYY/MM/DD`, `MM/DD/YYYY`, `DD/MM/YYYY`), month-name (`MMM dd, yyyy`, `dd MMM yyyy`), and empty/null -> UTC midnight `DateTime`, rejecting unparseable gibberish with a clean message.
   - **Transaction & Postgres Safety (`AuthService.cs`):**
     - Always `RollbackAsync` **before** `ReleaseConsumedPairAsync` on any DB failure.
     - Inspect inner `PostgresException.SqlState == "23505"` / `SqlException.Number is 2601 or 2627` before returning `409 EMAIL_CONFLICT`; return `400 VALIDATION_ERROR` on `22001` or pre-validate/clamp field lengths before insert.
     - Guard `Age` (`0..150`), `Enum.IsDefined(typeof(ResponderUnitType), request.Unit)`, second `SaveChangesAsync` (rollback + release tokens), and post-commit `auditRepo.AddAsync` (non-fatal warning log).
   - **HTTP Pipeline & Storage (`AuthController.cs`, `GlobalExceptionMiddleware.cs`, `SupabaseCaptureStorageStrategy.cs`, `CaptureStorageHelper.cs`):**
     - Add `[RequestSizeLimit(52_428_800)]` on `RegisterAsync`; preserve `BadHttpRequestException.StatusCode` (413/400) in `GlobalExceptionMiddleware`.
     - Add safe non-secret diagnostic logging (`Console.Error` / `ILogger`) on Supabase Storage non-2xx / timeout failures; keep plaintext upload cap at `MaxUploadSizeBytes - 64` or document 10 MB bucket cap.
   - **Preserve Locked Security Contract:** Keep `TokenVerifiedAutoApprovalStrategy`'s `hasIdToken ^ hasFacialToken` -> `400 INVALID_VERIFICATION_TOKEN` invariant intact (all 292 existing tests stay green).

2. **Mobile (`ResQTrackPureMobile`):**
   - **DOB & OCR Normalization:** Normalize `dateOfBirth` via enhanced `normalizeFlexibleDobToIso` on blur, age computation, and before submit; validate DOB format in `canAdvanceFromStep(1)` when non-empty; remove `'1995-05-15'` and `'1996-05-14'` from specimen banlist; derive age strictly from valid DOB when DOB is present.
   - **Atomic Token Pairing & Clean Phase 03 Flow:**
     - Send `(idVerificationToken, facialVerificationToken)` ONLY when both are present.
     - Reset `facePassed` and `facialVerificationToken` whenever Front/Back ID is recaptured or `idType` changes.
     - Allow Phase 03 to pass cleanly into manual-review mode when Phase 02 had no `idVerificationToken` and Backend returns `success: true, isLiveHuman: true`.
     - Deduplicate Phase 03 payload (send 4 pose frames + front ID once, drop redundant parallel `detectRoboflowFace` & `detectRoboflowId` calls).
     - Add per-request `timeoutMs` (65s for OCR/biometrics/register) and `disableFailoverRetry: true` on non-idempotent `POST /api/register` in `apiClient.ts`.
     - Map `429/500/502/503/504/0` to `PENDING_MANUAL_REVIEW` and preserve any OCR fields returned in HTTP `503` `err.data`.
   - **Input & Capture Hardening:** Add DB-aligned `maxLength` props, resize tall ID images by `Math.max(width, height)`, forward `geometricSignatureJson` + `normalizedDescriptor128D`, order `framesBase64` by pose key, block back-close while capturing, clear `submitError` on step navigation, and display clear Pending Review feedback.

3. **Web Frontend (`Project system ENGINE/Frontend`):**
   - Gate `idVerificationToken` by `isAiAutoApproveReady` in `RegisterPage.tsx:1060-1063` (atomic pair).
   - Normalize `dateOfBirth` to ISO `YYYY-MM-DD` or `undefined` before submit, clear stale `age` when DOB becomes underage, downscale static face fallback image cleanly (single deduplicated copy under Kestrel limit), and add `IMAGE_TOO_LARGE` to `VALID_OCR_ERROR_CODES` / `KNOWN_ERROR_CODES`.

---

## 3. Global Constraints
- Follow Strategy/OCP, universal arrow lambdas (`=>`), zero `any`, zero emojis.
- Zero modifications to `.env*`, `appsettings*.json`, or `LocalConfig/appsettings.Local.json`.
- Zero visual redesign, color changes, or JSX layout restructuring (`REF-PROD`).
- Zero changes to existing locked security invariants (`hasIdToken ^ hasFacialToken` stays `400 INVALID_VERIFICATION_TOKEN` on Backend).
- Binary verification required after final edit:
  1. `dotnet test "Testing\Backend\Backend.Tests.csproj"` (all existing 292 + new TDD tests green)
  2. Web `tsc -b --force && npm run build` (Exit Code `0`)
  3. Mobile `npm run typecheck` (Exit Code `0`)
  4. Mobile Release APK rebuild with `EXPO_PUBLIC_API_URL=https://resqtrack-backend-9vvg.onrender.com` baked in + live emulator boot verification (`RENDER_URL_BAKED=True`, zero crashes).
