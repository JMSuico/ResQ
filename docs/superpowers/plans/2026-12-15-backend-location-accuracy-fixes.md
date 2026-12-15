# Backend Location Accuracy & Sending Bug-Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate all backend location/coordinate inaccuracies during report submission, live distress beacons, dispatch creation, and suspect-escaping blotter creation without altering Frontend or recreating Mobile.

**Architecture:** Centralize coordinate validation, Null-Island (`0,0`) guard, Plus-Code-to-coordinate recovery, and stale-Plus-Code replacement inside `OpenLocationCodeHelper`, then consume that single source of truth across `ReportService`, `DispatchRequestService`, and `RespondersService`.

**Tech Stack:** C# .NET 10, EF Core, xUnit (`Testing/Backend/Backend.Tests.csproj`).

---

### Task 1: Fix `OpenLocationCodeHelper` Stale Plus Code Replacement & Coordinate Normalization
**Files:**
- Modify: `Project system ENGINE/Backend/Features/Helpers/Infrastructure/OpenLocationCodeHelper.cs`
- Test: `Testing/Backend/PerformChallengeAndRegressionTests.cs`

- [ ] Add `IsValidWgs84Coordinate(double latitude, double longitude)` (finite, `[-90, 90]`, `[-180, 180]`, and rejecting Null Island `(0, 0)`).
- [ ] Add `TryResolveCoordinates(double latitude, double longitude, string? locationLabel, out double resolvedLat, out double resolvedLng)` that validates coordinates or recovers them from a valid leading Plus Code when coordinates are `(0, 0)`/non-finite.
- [ ] Fix `FormatWithPlusCode` so a mismatched leading Plus Code in `barangayMunicipalityProvince` is replaced cleanly instead of prepending a duplicate Plus Code.

### Task 2: Enforce Accurate Location & Plus Code Sync in `ReportService`
**Files:**
- Modify: `Project system ENGINE/Backend/Features/Services/Implementations/ReportService.cs`
- Test: `Testing/Backend/PerformChallengeAndRegressionTests.cs`

- [ ] In `CreateReportAsync`: validate/resolve `(request.Latitude, request.Longitude)` via `OpenLocationCodeHelper.TryResolveCoordinates` (throw `ArgumentException` -> HTTP `400` if invalid/out-of-range/Null Island without recoverable Plus Code) and reconcile `LocationLabel` via `OpenLocationCodeHelper.FormatWithPlusCode`.
- [ ] In `RecordDistressBeaconAsync`: reject non-finite, out-of-range, or `(0, 0)` coordinates (`return false`) so transient GPS glitches never overwrite live map coordinates, and keep `LocationLabel`'s Plus Code synchronized when updated.

### Task 3: Fix `DispatchRequestService` & `RespondersService` Coordinate Accuracy
**Files:**
- Modify: `Project system ENGINE/Backend/Features/Services/Implementations/DispatchRequestService.cs`
- Modify: `Project system ENGINE/Backend/Features/Services/Implementations/RespondersService.cs`
- Test: `Testing/Backend/PerformChallengeAndRegressionTests.cs`

- [ ] In `DispatchRequestService.CreateAsync`: resolve valid coordinates via `OpenLocationCodeHelper.TryResolveCoordinates` (falling back to linked `IncidentId` report coordinates if `(0, 0)`), and reconcile `LocationLabel` with `FormatWithPlusCode`.
- [ ] In `RespondersService.ExecuteBlotterSaveAsync`: when `request.ReportId` links to an existing `Report`, inherit that report's `(CurrentLatitude ?? Latitude, CurrentLongitude ?? Longitude)` for any additional `[SUSPECT ESCAPING]` report instead of hardcoded `8.5147, 123.2842`.

### Task 4: TDD Regression Tests & Full Backend Verification
**Files:**
- Modify: `Testing/Backend/PerformChallengeAndRegressionTests.cs`

- [ ] Add regression tests covering: (a) stale Plus Code replacement on `CreateReportAsync`, (b) `(0, 0)` / out-of-range coordinate rejection & Plus Code recovery, (c) `(0, 0)` beacon guard on `RecordDistressBeaconAsync`, and (d) escaping-suspect blotter inheriting linked report coordinates.
- [ ] Run `dotnet test "Testing\Backend\Backend.Tests.csproj" -c Release --nologo -v minimal` (`DOTNET_TEST_EXIT=0`).
