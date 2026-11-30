# ResQTrack Option 1 Mobile Design Specification (Easy: PWA + Optional Android WebView APK)

- **Date**: `2026-11-30`
- **Status**: Draft — Pending User Scope Confirmation & Design Approval (`/superpowers:brainstorming`)
- **Decision Record**: `Obsidian Memory Engine/10 - Projects/Incident-AI-System-Detection/Mobile-App-Strategy-And-Approach-Decision.md`
- **Target Backend**: Existing `.NET 10` API (`http://127.0.0.1:1999`, SQL Server 2022 `ResQTrackDb`, unmodified database schema)
- **Target Frontend**: Existing `React 19 + TypeScript + Vite` application (`Project system ENGINE/Frontend`)

---

## 1. Goal & Architectural Boundaries

Deliver a mobile version of **ResQTrack** using **Option 1 (Easy Way)** with minimal adjustments to the existing backend and frontend:
1. **Option 1A — Mobile-Ready Installable Web App (PWA Core Layer)**: Adapt the existing Vite/React 19 bundle so Civilians and Responders (or optional Admin quick-view) can install ResQTrack onto Android and iOS home screens via HTTPS, preserve login state across restarts, resolve API base URLs and roles without relying on localhost dev ports (`1996`/`1997`/`1998`), and operate smoothly on touchscreens (`getUserMedia`, `navigator.geolocation`, Leaflet maps).
2. **Option 1B — Optional Thin Native Android WebView APK Shell**: Wrap the HTTPS Option 1A web app in a minimal single-activity Kotlin Android WebView container so users can install a distributable `.apk` file with native Android runtime permission prompts for Camera, Audio/Microphone, Precise GPS Location, and File Chooser (Gov-ID Front/Back photos).

### Non-Goals (Out of Scope for Option 1)
- Rebuilding React UI components in React Native or Flutter (that belongs to **Option 3**).
- Background headless OS GPS tracking while the phone is locked for hours (requires native foreground service / **Option 2** Capacitor or **Option 3** native).
- Creating a separate mobile backend database or altering `SessionCookieHelper.ExtractToken` Bearer-token semantics.

---

## 2. Current-System Fit & Minimal Adjustments Needed

Based on inspection of the current codebase:

| Layer | Current Behavior | Required Adjustment for Option 1 |
| :--- | :--- | :--- |
| **Token Auth (`Backend/Features/Helpers/Infrastructure/SessionCookieHelper.cs`)** | `ExtractToken` checks `Authorization: Bearer <token>` first, then `X-Session-Token`, then cookies. | **No auth rewrite needed.** Ensure mobile login persists token/session consistently and attaches `Authorization: Bearer` + `X-Session-Token` across restarts. |
| **CORS (`Backend/Features/Helpers/Infrastructure/RuntimePortabilityHelper.cs`)** | `IsAllowedOrigin` permits configured `Cors:AllowedOrigins`, `localhost`, `*.local`, loopback, and RFC1918 LAN IPs over `http`/`https`. | Keep using `Cors:AllowedOrigins` / `ALLOWED_ORIGINS` for production HTTPS domain(s); optionally allow configured WebView wrapper scheme (if local asset hosting is ever used) via configuration without relaxing wildcards. |
| **API Base URL (`Frontend/src/Endpoints/apiClient.ts`)** | `getApiBaseUrl()` uses `import.meta.env.VITE_API_BASE_URL` or empty string (`''`) for Vite `/api` proxy. | Build mobile bundles with `VITE_API_BASE_URL` pointing to the HTTPS API origin (or reverse-proxy `/api` under the same HTTPS origin to avoid CORS preflight overhead). |
| **Portal / Role Detection (`Frontend/src/App.tsx`, `Frontend/src/Endpoints/apiClient.ts`)** | `getStoredSessionData()` falls back to `window.location.port \|\| '1997'`. `getAuthToken()` uses `sessionStorage` + `resqtrack_token_${tabUnit}` / `resqtrack_token_${port}`. | **Must decouple mobile from localhost port numbers.** On standard HTTPS `:443` (where `window.location.port === ''`), resolve active portal/token cleanly for Civilian and Responder roles without assuming `:1997` only, and persist mobile session in `localStorage` so closing the installed PWA/APK doesn't log users out immediately. |
| **Secure Context (`https://`)** | Local LAN HTTP (`http://192.168.x.x:1997`) works on localhost only; mobile browsers block camera & GPS on plain HTTP LAN IPs. | Serve Option 1A/1B strictly behind an **HTTPS** endpoint (reverse proxy / TLS tunnel / LAN local CA or reverse proxy) in real-device deployment. |
| **Viewport & Touch Layout** | Desktop-first widths in some modals/sidebars and lack of mobile PWA metadata. | Add `viewport-fit=cover`, safe-area CSS (`env(safe-area-inset-*)`), responsive bottom-nav/drawer ergonomics for mobile viewports, `manifest.webmanifest`, and service worker registration. |

---

## 3. Sectioned Design Architecture

### Section A: Backend Strategy & Security Compatibility (`.NET 10`)
1. **Preserve Strict Auth & RBAC**:
   - Mobile clients continue authenticating via `POST /api/login`, `POST /api/login/biometric`, and `POST /api/register` returning the signed session token.
   - Keep `SessionVerificationMiddleware.IsAdminPortRequest` restricted cleanly: mobile builds targeting Civilian + Responder **never** unlock the Admin portal unless accessed from an explicitly authorized Admin origin (`:1996`/`:5174` or dedicated Admin host). If Admin mobile view is ever enabled, require explicit `LDRRMO_Admin` authenticated role verification on the server (already enforced).
2. **Configurable HTTPS Origins (`Cors:AllowedOrigins`)**:
   - Deployments expose the frontend + `/api` reverse proxy over a single `https://<domain>` origin OR list the mobile frontend `https://` origin in `Cors:AllowedOrigins` / `ALLOWED_ORIGINS`.
   - When served via HTTPS (`Request.IsHttps`), cookies and `Bearer` headers continue working without lowering `SameSite` or credential protections.

### Section B: Frontend Mobile Layer (`Option 1A — PWA + Mobile Adaptation`)
1. **Explicit Mobile Portal Resolution Strategy**:
   - Introduce an isolated mobile runtime helper (e.g., `src/Utils/mobilePortalConfig.ts`) checking `VITE_MOBILE_PORTAL_MODE` (`'unified'` for single mobile Civilian+Responder portal vs `'port-bound'` desktop default).
   - In `'unified'` mobile mode:
     - `App.tsx` and `apiClient.ts` read/store tokens under explicit role-neutral or role-scoped mobile keys (`localStorage` + `sessionStorage` mirror for active tab) rather than assuming `port === '' -> '1997'`.
     - Unified mobile login & registration let a user select `Civilian` or `Responder` (`RHU`/`FIRE`/`PNP`) on the same HTTPS mobile origin, routing after login by verified backend `role` (`2` Responder, `3` Civilian). **Admin login/routes (`/admin/*`, `LDRRMO_Admin` `role === 1`) are strictly hidden and blocked in the WebView / mobile app.**
     - Send explicit `X-Client-Portal` / normalized `X-Client-Port` aligned with the authenticated role so existing middleware telemetry stays accurate.
2. **PWA Assets (`Frontend/public/`) & Lifecycle**:
   - `manifest.webmanifest`: `"name": "ResQTrack Emergency System"`, `"short_name": "ResQTrack"`, `"display": "standalone"`, `"orientation": "portrait-primary"`, `"theme_color": "#..."`, `"background_color": "#..."`, plus 192x192 and 512x512 app icons (exported cleanly without emojis).
   - Lightweight Service Worker (`sw.js`) registered only in production (`import.meta.env.PROD`): caches static UI shell assets and provides an explicit **offline safety screen** ("Connection lost — call local emergency hotline") when network drops; **never caches** `/api/*` auth, triage, OCR, biometric, or beacon responses (`NetworkOnly`).
3. **Mobile UI & Hardware Ergonomics**:
   - Update `index.html` meta tags: `viewport-fit=cover`, `apple-mobile-web-app-capable`, `theme-color`.
   - Apply `env(safe-area-inset-top)` / `env(safe-area-inset-bottom)` padding to fixed headers, emergency SOS FAB (`Camera FAB`), bottom nav bars, and capture modals (`ManualFacialCapturePanel.tsx`, accident scene capture, map attribution controls).
   - Ensure `input#front-id-input`, `input#back-id-input`, and scene photo inputs work reliably with Android/iOS camera + gallery pickers (`accept="image/*"`, optional `capture="environment"` only on live scene capture while keeping photo library + camera selectable on Gov-ID upload).
   - Add touch-friendly hit targets (`>= 44px`) on Responder dispatch action buttons, Incident Drawer toggles, and 1-BPM SOS button.

### Section C: Optional Thin Native Android WebView Shell (`Option 1B`)
> Included if user wants a downloadable Android `.apk` instead of browser "Add to Home Screen".

```text
[ Android APK (Kotlin MainActivity + WebView) ]
   ├── Loads HTTPS URL (https://<your-hosted-resqtrack-url>)
   ├── AndroidManifest Permissions: INTERNET, CAMERA, RECORD_AUDIO, ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION
   ├── WebChromeClient Bridges:
   │     ├── onPermissionRequest -> Request & grant RESOURCE_VIDEO_CAPTURE / RESOURCE_AUDIO_CAPTURE
   │     ├── onGeolocationPermissionsShowPrompt -> Request & grant FINE_LOCATION
   │     └── onShowFileChooser -> Open Android gallery / camera intent for Gov-ID Front/Back inputs
   ├── WebViewClient Navigation:
   │     ├── Keep ResQTrack host inside WebView; open external links (tel:, maps) in OS dialer/maps
   │     ├── Handle hardware Back button via webView.canGoBack()
   │     └── Offline/SSL error fallback view with Retry button
   └── Communicates exclusively over HTTPS with existing .NET 10 API on :1999 (via reverse proxy)
```

---

## 4. Verification & Testing Plan

Once implemented, verification will cover:
1. **Automated Desktop & Mobile Viewport Checks (`Frontend` + `Backend`)**:
   - `dotnet build -c Release` (`0 errors, 0 warnings`) & `dotnet test` (existing `153+` tests pass + unit tests for any CORS/middleware helper adjustment).
   - `npx tsc -b --force && npm run build` (`vite` production build generates `dist/manifest.webmanifest` and `dist/sw.js` cleanly).
   - Playwright mobile viewport emulation (`390x844` Pixel/iPhone sizes): verify Registration (`01 Role -> 02 Choose ID Type Gate -> 03 4-Pose Facial Capture`), Civilian Login + 1-BPM SOS / Camera capture layout, Responder HUD responsive controls, zero horizontal overflow, zero console/page errors, and zero desktop port regression (`1996`/`1997`/`1998`).
2. **Real-Device HTTPS Smoke Verification**:
   - Serve production bundle + `/api` behind HTTPS, open on physical Android phone (and optionally Option 1B `.apk`):
     - Verify `Install App` / PWA standalone launch.
     - Verify front camera (`4-Pose Facial Capture`), rear camera (accident scene capture), Gov-ID file picker (`Front/Back`), and GPS coordinate updates for the 1-BPM distress beacon.

---

## 5. Decisions & Remaining Confirmations Before Implementation (`writing-plans`)

1. **Target Mobile Roles (CONFIRMED)**:
   - **Civilians + Responders (`RHU`/`FIRE`/`PNP`) ONLY.** Admin login, `/admin/login`, and `LDRRMO_Admin` UI routes MUST NOT be exposed in the WebView / mobile app.
2. **Delivery Scope (`1A` vs `1A + 1B`)**:
   - Confirm whether to implement **Option 1A + Option 1B** (Mobile-Ready PWA **plus** Android Kotlin WebView `.apk` wrapper) or **Option 1A only** (PWA in mobile browser).
3. **Target Hosting URL Strategy**:
   - Confirm whether we should include a local HTTPS reverse-proxy setup guide for testing on phones or target an existing HTTPS domain.
