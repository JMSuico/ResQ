# ResQTrack Database Reset & Empty Guide (`EMPTYDB.md`)

Reference commands for emptying `ResQTrackDb` in **Docker (PostgreSQL)** or **Local SQL Server (`localhost\SQLEXPRESS01`)**.

> **Note on Auto-Seeding:** `DatabaseSeeder.SeedAsync` runs automatically whenever `resqtrack-backend` starts up. To keep the database empty (or keep only the default Admin), run the SQL/truncate commands below **while the backend container is already running**, rather than restarting it afterward.

---

## 1. Docker (PostgreSQL `resqtrack-postgres-primary` + Redis)

Make sure Docker Desktop is running and the containers are up (`docker compose up -d`).

### Option A: Empty Everything **Except the Default Admin** (`ldrrmo.admin@resqtrack.gov.ph`)
Wipes all reports, dispatches, biometric enrollments, alert read states, tokens, audit logs, and all non-admin users while keeping `ldrrmo.admin@resqtrack.gov.ph` (`Role = 1`) **AND** preserving operational `DutyUnits`, `IncidentFixtures`, and `Settings` (resetting unit statuses back to `OnDuty = 1` so Responder Roster, Admin Dispatch, Map Hydrants, and Auto-Dispatch keep working cleanly):

```powershell
@'
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename NOT IN ('__EFMigrationsHistory', 'Users', 'Settings', 'DutyUnits', 'IncidentFixtures')
  ) LOOP
    EXECUTE 'TRUNCATE TABLE "' || r.tablename || '" RESTART IDENTITY CASCADE;';
  END LOOP;
END $$;

UPDATE "DutyUnits" SET "Status" = 1;
DELETE FROM "Users" WHERE "Email" <> 'ldrrmo.admin@resqtrack.gov.ph' OR "Role" <> 1;
'@ | docker exec -i resqtrack-postgres-primary psql -U postgres -d ResQTrackDb

docker exec resqtrack-redis-cache redis-cli FLUSHALL
```

> **Biometric Note After Emptying DB:** Because Option A truncates `BiometricEnrollments`, the default Admin (`ldrrmo.admin@resqtrack.gov.ph`) can sign in via email/password on `:1996/admin/login`, and any new Civilian or Responder must complete Registration (or Admin verification if offline) before signing in with Biometric Login.

Verify only the default Admin remains:

```powershell
docker exec -i resqtrack-postgres-primary psql -U postgres -d ResQTrackDb -c 'SELECT "Email", "Role", "Status" FROM "Users";'
```

### Option B: Empty **100% of All Tables** (0 Rows Everywhere)
```powershell
@'
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN (
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename <> '__EFMigrationsHistory'
  ) LOOP
    EXECUTE 'TRUNCATE TABLE "' || r.tablename || '" RESTART IDENTITY CASCADE;';
  END LOOP;
END $$;
'@ | docker exec -i resqtrack-postgres-primary psql -U postgres -d ResQTrackDb

docker exec resqtrack-redis-cache redis-cli FLUSHALL
```

### Option C: Full Docker Volume Wipe (Rebuilds & Re-Seeds Defaults on Boot)
```powershell
docker compose down -v
docker compose up -d --build
```

### Option D: Delete Users Interactively via Backend CLI
```powershell
docker compose exec -it resqtrack-backend dotnet Backend.dll userdelete
```

### Option E: Clear All Sent Reports ONLY (Keep All User Accounts, Biometrics, DutyUnits & Settings)
Use this when you want to wipe all submitted incident reports, closure evidences, feedbacks, police blotters, dispatch requests, and broadcast alerts **without touching any `Users`, `BiometricEnrollments`, `IdentityVerificationRecords`, `UserConsents`, `DutyUnits`, `IncidentFixtures`, or `Settings`**:

```powershell
docker exec -i resqtrack-postgres-primary psql -U postgres -d ResQTrackDb -c "TRUNCATE TABLE \"ReportEvidences\", \"ReportFeedbacks\", \"AlertReadStates\", \"PoliceBlotterEntries\", \"DispatchRequests\", \"Reports\" RESTART IDENTITY CASCADE; UPDATE \"DutyUnits\" SET \"Status\" = 1;"
docker exec -i resqtrack-redis-cache redis-cli FLUSHALL
```

*(Note: `"DutyUnits"."Status" = 1` resets all units back to `OnDuty` so previously dispatched units become available again.)*

---

## 2. Local SQL Server (`localhost\SQLEXPRESS01` / `ResQTrackDb`)

If running without Docker against local SQL Server Express:

Full database recreate:
```powershell
sqlcmd -S "localhost\SQLEXPRESS01" -E -Q "IF DB_ID('ResQTrackDb') IS NOT NULL BEGIN ALTER DATABASE [ResQTrackDb] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [ResQTrackDb]; END; CREATE DATABASE [ResQTrackDb];"
```

Clear sent reports ONLY (keep all User accounts):
```powershell
sqlcmd -S "localhost\SQLEXPRESS01" -E -d "ResQTrackDb" -Q "DELETE FROM [ReportEvidences]; DELETE FROM [ReportFeedbacks]; DELETE FROM [AlertReadStates]; DELETE FROM [PoliceBlotterEntries]; DELETE FROM [DispatchRequests]; DELETE FROM [Reports]; UPDATE [DutyUnits] SET [Status] = 1;"
```
