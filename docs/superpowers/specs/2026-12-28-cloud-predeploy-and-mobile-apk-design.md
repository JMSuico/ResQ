# Cloud Pre-Deploy (Render + Vercel + Supabase) & Client Mobile APK Design Spec

Date: 2026-12-28
Status: Approved

## 1. Topology
- **Render Docker Web Service (`resqtrack-backend`)**: .NET 10 + Python Roboflow backend connected to Supabase PostgreSQL (Session Pooler `:5432`) and Supabase Storage private bucket (`resqtrack-captures`).
- **Render Static Site (`resqtrack-admin`)**: LDRRMO Admin Executive Portal built from `Project system ENGINE/Frontend` with `VITE_PORTAL_MODE=admin`.
- **Vercel (`Project system ENGINE/Frontend`)**: Responders (RHU/FIRE/PNP) + Civilian Portal built with `VITE_PORTAL_MODE=public` and `VITE_ADMIN_PORTAL_URL` pointing to `resqtrack-admin` on Render.
- **Supabase**: Managed PostgreSQL + Private Storage bucket for AES-256-GCM encrypted `.enc` uploads (`supabase://<bucket>/<key>`), with automatic local-disk fallback when Supabase env vars are unset.
- **Mobile Release APK (`ResQTrackPureMobile`)**: Universal standalone Android Release APK (`gradlew assembleRelease`) supporting `EXPO_PUBLIC_API_URL` and in-app Login -> `API: CONFIGURE` HTTPS Render URL entry with 15s cold-start probe tolerance.

## 2. Guardrails
- Strategy Pattern (OCP) for capture storage (`ICaptureStorageStrategy`).
- 100% arrow lambdas (`=>`) where idiomatic, zero `any`, zero emojis, zero edits to `.env*` / `appsettings*.json`.
- 100% backward compatibility for local multi-port dev (`:1996`/`:1997`/`:1998`/`:1999`) and all 288 existing xUnit tests.
