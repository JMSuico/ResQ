# Cloud Pre-Deploy & Standalone Mobile Release APK Implementation Plan

> **For agentic workers:** Execute disjoint parallel Wave 2 slices via `/agent-calling`, followed by Wave 3 TDD tests and Wave 4 integrated verification + Android Release APK build.

**Goal:** Make ResQTrack ready to push to GitHub and pre-deploy across Render (Backend + Admin), Vercel (Responders + Civilian), and Supabase (PostgreSQL + Storage), and build a standalone Android Release APK for Google Drive client testing.

**Architecture:** Strategy-governed Supabase Storage adapter with transparent local-disk fallback, Render reverse-proxy & dynamic `$PORT` readiness, `VITE_PORTAL_MODE` + `VITE_ADMIN_PORTAL_URL` split hosting with `vercel.json` and `render.yaml`, and Mobile `EXPO_PUBLIC_API_URL` + 15s HTTPS cold-start probe + universal Release APK.

**Spec:** `docs/superpowers/specs/2026-12-28-cloud-predeploy-and-mobile-apk-design.md`

## Tasks
- [ ] Wave 2A (`Backend Supabase Storage Engineer`): Implement `ICaptureStorageStrategy` (`SupabaseCaptureStorageStrategy` + `LocalEncryptedCaptureStorageStrategy`), wire into `CaptureStorageHelper`, replace direct `File.Exists` checks on capture paths with `CaptureStorageHelper.CaptureExistsAsync`.
- [ ] Wave 2B (`Backend Render & Proxy Readiness Engineer`): Add `UseForwardedHeaders` + `STAGING_NOINDEX` in `Program.cs`, `COOKIE_CROSS_SITE` in `SessionCookieHelper.cs`, `ADMIN_PORTAL_ORIGIN` in `SessionVerificationMiddleware.cs`, dynamic `$PORT` support in `Backend/Dockerfile`, and create `render.yaml`.
- [ ] Wave 2C (`Frontend Vercel & Render Admin Split Engineer`): Create `Frontend/vercel.json`, add `VITE_PORTAL_MODE` & `VITE_ADMIN_PORTAL_URL` support in `App.tsx`, `useSession.ts`, `LoginPage.tsx`, and `apiClient.ts`.
- [ ] Wave 2D (`Mobile Cloud Readiness Engineer`): Add `EXPO_PUBLIC_API_URL` default, Cloud HTTPS preset, 15s HTTPS health probe timeout in `ResQTrackPureMobile/src/Endpoints/apiClient.ts`, and polish Server Target modal hint in `LoginScreen.tsx`.
- [ ] Wave 3: Add `Testing/Backend/CloudPreDeployAndStorageTests.cs`.
- [ ] Wave 4: Run `dotnet test`, Web `tsc -b --force && npm run build`, Mobile `npm run typecheck`, and build `gradlew assembleRelease` copying APK to `C:\Users\provu\Desktop\ResQTrackPureMobile\ResQTrack-Client-PreDeploy-Release.apk`.
