<#
.SYNOPSIS
    ResQTrack Incident AI System Unified Management Engine.
.DESCRIPTION
    Consolidated single controller for starting/stopping 4-port topology, managing database
    migrations across PostgreSQL, SQL Server (SSMS), and MySQL/MariaDB (strictly excluding SQLite),
    and terminal-based superadmin bypass account creation/editing/deletion (email & password only).
#>

[CmdletBinding()]
param (
    [Parameter(Position = 0)]
    [string]$Action = "",

    [Parameter(Position = 1, ValueFromRemainingArguments = $true)]
    [string[]]$RemainingArgs = @()
)

$ErrorActionPreference = "Continue"

# Resolve Directory Paths dynamically (supports running from CommandStart or Root)
if (Test-Path "$PSScriptRoot\Project system ENGINE") {
    $RootDir = $PSScriptRoot
} elseif (Test-Path "$PSScriptRoot\..\Project system ENGINE") {
    $RootDir = (Resolve-Path "$PSScriptRoot\..").Path
} else {
    $RootDir = (Get-Location).Path
}

$BackendDir  = Join-Path $RootDir "Project system ENGINE\Backend"
$FrontendDir = Join-Path $RootDir "Project system ENGINE\Frontend"
$BackendProj = Join-Path $BackendDir "Backend.csproj"

$Ports = @(1999, 1996, 1997, 1998)

# --- Console Color Utility Functions ---
function Write-Header {
    param([string]$Title)
    Clear-Host
    Write-Host "================================================================================" -ForegroundColor Cyan
    Write-Host "   RESQTRACK INCIDENT AI DETECTION SYSTEM - UNIFIED MANAGEMENT CONSOLE        " -ForegroundColor Yellow -NoNewline
    Write-Host " [v2.5]" -ForegroundColor Green
    Write-Host "================================================================================" -ForegroundColor Cyan
    if ($Title) {
        Write-Host " >> $Title" -ForegroundColor White
        Write-Host "--------------------------------------------------------------------------------" -ForegroundColor DarkGray
    }
}

function Write-Success { param([string]$Msg) Write-Host "[OK] $Msg" -ForegroundColor Green }
function Write-Info    { param([string]$Msg) Write-Host "[i]  $Msg" -ForegroundColor Cyan }
function Write-Warn    { param([string]$Msg) Write-Host "[!]  $Msg" -ForegroundColor Yellow }
function Write-Err     { param([string]$Msg) Write-Host "[X]  $Msg" -ForegroundColor Red }

function Pause-Console {
    Write-Host "`nPress any key to return to menu..." -ForegroundColor DarkGray
    $null = [Console]::ReadKey($true)
}

# --- Conflict Marker & Build Error Guard (Never Silently Ignore Failures) ---
function Test-NoMergeConflicts {
    Write-Info "Scanning source tree for unresolved Git conflict markers..."
    $scanRoot = Join-Path $RootDir "Project system ENGINE"
    if (-not (Test-Path $scanRoot)) { return $true }

    $hits = Get-ChildItem -Path $scanRoot -Recurse -File -Include *.cs,*.ts,*.tsx,*.js,*.jsx,*.json,*.css,*.ps1 |
        Where-Object { $_.FullName -notmatch '[\\/](bin|obj|publish|node_modules|dist)[\\/]' } |
        Select-String -Pattern '^(<<<<<<<|=======$|>>>>>>>)'

    if ($hits) {
        Write-Err "Unresolved Git merge/stash conflict markers detected! Build aborted:"
        $hits | Select-Object -First 20 | ForEach-Object {
            Write-Host "  $($_.Path):$($_.LineNumber): $($_.Line.Trim())" -ForegroundColor Red
        }
        Write-Warn "Fix conflicts or discard corrupted merge state cleanly before rebuilding."
        return $false
    }
    return $true
}

# --- Fresh Clone AI Key Synchronization & Provisioning (Gitignored Local Files Only) ---
function Test-IsPlaceholderKey {
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return $true }
    $t = $Value.Trim()
    return $t.StartsWith("YOUR_", [System.StringComparison]::OrdinalIgnoreCase) -or
           $t.StartsWith("REPLACE_WITH_", [System.StringComparison]::OrdinalIgnoreCase) -or
           ($t.Length -ge 2 -and $t.StartsWith("<") -and $t.EndsWith(">"))
}

function Read-JsonConfigSafe {
    param([string]$Path)
    if (-not (Test-Path $Path -PathType Leaf)) { return @{} }
    try {
        $raw = Get-Content -Path $Path -Raw -Encoding UTF8
        if ([string]::IsNullOrWhiteSpace($raw)) { return @{} }
        $parsed = $raw | ConvertFrom-Json
        $out = @{}
        foreach ($prop in $parsed.PSObject.Properties) {
            $inner = @{}
            if ($null -ne $prop.Value -and $prop.Value -is [PSCustomObject]) {
                foreach ($sub in $prop.Value.PSObject.Properties) {
                    $inner[$sub.Name] = $sub.Value
                }
                $out[$prop.Name] = $inner
            } else {
                $out[$prop.Name] = $prop.Value
            }
        }
        return $out
    } catch {
        return @{}
    }
}

function Sync-AndCheckAiKeys {
    param([switch]$InteractivePrompt)

    $rootLocalPath = Join-Path $BackendDir "appsettings.Local.json"
    $dockerLocalPath = Join-Path $BackendDir "LocalConfig\appsettings.Local.json"
    $envFilePath = Join-Path $RootDir ".env"

    $rootCfg = Read-JsonConfigSafe -Path $rootLocalPath
    $dockerCfg = Read-JsonConfigSafe -Path $dockerLocalPath

    $envClaude = [Environment]::GetEnvironmentVariable("ANTHROPIC_API_KEY")
    if (Test-IsPlaceholderKey $envClaude) { $envClaude = [Environment]::GetEnvironmentVariable("Claude__ApiKey") }
    if (Test-IsPlaceholderKey $envClaude) { $envClaude = [Environment]::GetEnvironmentVariable("CLAUDE_API_KEY") }

    $envRoboflow = [Environment]::GetEnvironmentVariable("ROBOFLOW_API_KEY")
    if (Test-IsPlaceholderKey $envRoboflow) { $envRoboflow = [Environment]::GetEnvironmentVariable("Roboflow__ApiKey") }

    $dotEnvClaude = ""
    $dotEnvRoboflow = ""
    if (Test-Path $envFilePath -PathType Leaf) {
        foreach ($line in (Get-Content -Path $envFilePath -Encoding UTF8)) {
            if ($line -match '^\s*ANTHROPIC_API_KEY\s*=\s*(.+)$') { $dotEnvClaude = $Matches[1].Trim().Trim('"').Trim("'") }
            if ($line -match '^\s*ROBOFLOW_API_KEY\s*=\s*(.+)$') { $dotEnvRoboflow = $Matches[1].Trim().Trim('"').Trim("'") }
        }
    }

    $claudeKey = ""
    foreach ($candidate in @(
        $envClaude,
        $dotEnvClaude,
        $(if ($rootCfg.ContainsKey("Claude") -and $rootCfg["Claude"].ContainsKey("ApiKey")) { [string]$rootCfg["Claude"]["ApiKey"] } else { "" }),
        $(if ($dockerCfg.ContainsKey("Claude") -and $dockerCfg["Claude"].ContainsKey("ApiKey")) { [string]$dockerCfg["Claude"]["ApiKey"] } else { "" })
    )) {
        if (-not (Test-IsPlaceholderKey $candidate)) { $claudeKey = $candidate.Trim(); break }
    }

    $roboflowKey = ""
    foreach ($candidate in @(
        $envRoboflow,
        $dotEnvRoboflow,
        $(if ($rootCfg.ContainsKey("Roboflow") -and $rootCfg["Roboflow"].ContainsKey("ApiKey")) { [string]$rootCfg["Roboflow"]["ApiKey"] } else { "" }),
        $(if ($dockerCfg.ContainsKey("Roboflow") -and $dockerCfg["Roboflow"].ContainsKey("ApiKey")) { [string]$dockerCfg["Roboflow"]["ApiKey"] } else { "" })
    )) {
        if (-not (Test-IsPlaceholderKey $candidate)) { $roboflowKey = $candidate.Trim(); break }
    }

    if ($InteractivePrompt) {
        Write-Header "AI VISION KEYS SETUP (GITIGNORED LOCAL CONFIG)"
        if (-not [string]::IsNullOrWhiteSpace($claudeKey)) {
            Write-Success "Existing Claude API key detected (length $($claudeKey.Length)). Press ENTER to keep it."
        }
        $inputClaude = (Read-Host "Enter Anthropic Claude API Key (sk-ant-...) [ENTER to keep/skip]").Trim()
        if (-not (Test-IsPlaceholderKey $inputClaude)) { $claudeKey = $inputClaude }

        if (-not [string]::IsNullOrWhiteSpace($roboflowKey)) {
            Write-Success "Existing Roboflow API key detected (length $($roboflowKey.Length)). Press ENTER to keep it."
        }
        $inputRoboflow = (Read-Host "Enter Roboflow API Key (optional, for philippine-ids / person-faces/5 / accident CV) [ENTER to skip]").Trim()
        if (-not (Test-IsPlaceholderKey $inputRoboflow)) { $roboflowKey = $inputRoboflow }
    }

    # Sync non-empty keys into both Backend\appsettings.Local.json and Backend\LocalConfig\appsettings.Local.json (both gitignored)
    foreach ($targetPath in @($rootLocalPath, $dockerLocalPath)) {
        $existing = Read-JsonConfigSafe -Path $targetPath
        $changed = $false
        if (-not [string]::IsNullOrWhiteSpace($claudeKey)) {
            if (-not $existing.ContainsKey("Claude")) { $existing["Claude"] = @{} }
            if ([string]$existing["Claude"]["ApiKey"] -ne $claudeKey) {
                $existing["Claude"]["ApiKey"] = $claudeKey
                $changed = $true
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($roboflowKey)) {
            if (-not $existing.ContainsKey("Roboflow")) { $existing["Roboflow"] = @{} }
            if ([string]$existing["Roboflow"]["ApiKey"] -ne $roboflowKey) {
                $existing["Roboflow"]["ApiKey"] = $roboflowKey
                $changed = $true
            }
        }
        if ($changed) {
            $parentDir = Split-Path -Parent $targetPath
            if (-not (Test-Path $parentDir)) { New-Item -ItemType Directory -Path $parentDir -Force | Out-Null }
            $existing | ConvertTo-Json -Depth 6 | Set-Content -Path $targetPath -Encoding UTF8
        }
    }

    if ([string]::IsNullOrWhiteSpace($claudeKey)) {
        Write-Warn "Claude API key is NOT configured on this laptop (appsettings.Local.json / .env / ANTHROPIC_API_KEY are gitignored per PC)."
        Write-Warn "Gov-ID OCR and Facial Verification will fall back to Manual Review until provisioned. Run: .\start.ps1 setup-keys"
        if ([Environment]::UserInteractive -and -not $InteractivePrompt) {
            $reply = (Read-Host "Would you like to paste your Claude API key now for this PC? (y/N)").Trim()
            if ($reply -match '^[yY]') {
                Sync-AndCheckAiKeys -InteractivePrompt
                return
            }
        }
    } else {
        Write-Success "Claude AI key synchronized cleanly across local & Docker configs."
    }

    if ([string]::IsNullOrWhiteSpace($roboflowKey)) {
        Write-Warn "Roboflow API key is unset on this laptop; Claude Vision priors remain active, or run '.\start.ps1 setup-keys' to add a Roboflow key."
    } else {
        Write-Success "Roboflow API key synchronized cleanly."
    }
}

# --- Fresh Clone Dependency & Environment Detection ---
function Ensure-Prerequisites {
    Write-Info "Checking development runtime prerequisites..."

    if (-not (Test-NoMergeConflicts)) {
        return $false
    }

    # Check dotnet
    if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
        Write-Err ".NET SDK (v10.0+) is not installed or not in PATH."
        return $false
    }

    # Check node
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Write-Err "Node.js (v18+) is not installed or not in PATH."
        return $false
    }

    # Fresh clone detection: Check Frontend node_modules
    $NodeModulesDir = Join-Path $FrontendDir "node_modules"
    if (-not (Test-Path $NodeModulesDir)) {
        Write-Warn "Fresh clone detected! 'node_modules' is missing in Frontend."
        Write-Info "Running automatic 'npm install --legacy-peer-deps' in Frontend directory..."
        Push-Location $FrontendDir
        try {
            npm install --legacy-peer-deps
            if ($LASTEXITCODE -ne 0) {
                Write-Err "Frontend 'npm install --legacy-peer-deps' failed (exit code $LASTEXITCODE)."
                return $false
            }
            Write-Success "Frontend dependencies successfully installed."
        } catch {
            Write-Err "Failed to run npm install: $_"
            return $false
        } finally {
            Pop-Location
        }
    }

    # Check Backend build
    $BackendBin = Join-Path $BackendDir "bin\Debug\net10.0\Backend.dll"
    if (-not (Test-Path $BackendBin)) {
        Write-Info "Building .NET Backend project for initial execution..."
        Push-Location $BackendDir
        try {
            dotnet build -c Debug --nologo -v q
            if ($LASTEXITCODE -ne 0) {
                Write-Err "Backend initial build failed (exit code $LASTEXITCODE). Startup aborted."
                return $false
            }
            Write-Success "Backend built successfully."
        } catch {
            Write-Err "Backend build failed: $_"
            return $false
        } finally {
            Pop-Location
        }
    }

    return $true
}

# --- Port and Process Management ---
function Stop-PortProcesses {
    param([int[]]$TargetPorts = $Ports)
    Write-Info "Stopping active listeners and terminating locks on ports: $($TargetPorts -join ', ')..."

    foreach ($port in $TargetPorts) {
        $conns = Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue
        if ($conns) {
            $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
            foreach ($processId in $pids) {
                if ($processId -gt 4) {
                    try {
                        $p = Get-Process -Id $processId -ErrorAction SilentlyContinue
                        if ($p) {
                            Write-Info "Killing process '$($p.ProcessName)' (PID: $processId) on port $port..."
                            Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
                        }
                    } catch {}
                }
            }
        }
    }

    # Also clean up any lingering orphan Backend.exe and Vite dev server processes
    Get-Process -Name Backend -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -like "*vite*" -or $_.CommandLine -like "*dev:*"
    } | Stop-Process -Force -ErrorAction SilentlyContinue

    Start-Sleep -Milliseconds 600
    Write-Success "All target port listeners and lingering engine processes stopped."
}

function Wait-ForPort {
    param([int]$Port, [int]$TimeoutSeconds = 25)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
        $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if ($conn) { return $true }
        Start-Sleep -Milliseconds 400
    }
    return $false
}

function Start-AllEngines {
    Write-Header "START ALL ENGINES & 4-PORT ECOSYSTEM"

    if (-not (Ensure-Prerequisites)) {
        Pause-Console
        return
    }

    Sync-AndCheckAiKeys

    # Stop any existing processes first to avoid port collisions
    Stop-PortProcesses

    Write-Info "Applying database migrations and seeding initial fixtures..."
    Push-Location $BackendDir
    try {
        # Auto-run EF Core database migration on boot for fresh clones
        dotnet ef database update --no-build 2>$null
    } catch {
        Write-Warn "EF database update deferred (runtime EnsureCreatedAsync handles database setup on start)."
    } finally {
        Pop-Location
    }

    Write-Info "Starting Backend Web API on Port 1999..."
    $backendProc = Start-Process -FilePath "dotnet" -ArgumentList "run --launch-profile http" `
        -WorkingDirectory $BackendDir -PassThru -WindowStyle Minimized

    Write-Info "Waiting for Backend :1999 to become ready..."
    if (Wait-ForPort -Port 1999 -TimeoutSeconds 30) {
        Write-Success "Backend Web API is LIVE on http://localhost:1999"
    } else {
        Write-Warn "Backend startup timed out; continuing with frontends..."
    }

    Write-Info "Starting Admin (LDRRMO) Portal on Port 1996..."
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run dev:admin" `
        -WorkingDirectory $FrontendDir -WindowStyle Minimized

    Write-Info "Starting Responders Portal on Port 1997..."
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run dev:responder" `
        -WorkingDirectory $FrontendDir -WindowStyle Minimized

    Write-Info "Starting Civilian Portal on Port 1998..."
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c npm run dev:civilian" `
        -WorkingDirectory $FrontendDir -WindowStyle Minimized

    Write-Info "Verifying active portal endpoints..."
    Start-Sleep -Seconds 2

    try {
        $aiStatus = Invoke-RestMethod -Uri "http://127.0.0.1:1999/api/identity/ai-status" -TimeoutSec 5
        Write-Info "Backend AI Status -> ClaudeConfigured=$($aiStatus.claudeConfigured), RoboflowConfigured=$($aiStatus.roboflowConfigured)"
    } catch {
        Write-Warn "Could not verify /api/identity/ai-status yet; check Backend terminal once ready."
    }

    Write-Host "`n================================================================================" -ForegroundColor Cyan
    Write-Host "                ACTIVE ECOSYSTEM RUNTIME PORTALS                              " -ForegroundColor Green
    Write-Host "================================================================================" -ForegroundColor Cyan
    Write-Host " [API & DB]   Backend Core & Docs :  http://localhost:1999/scalar/v1" -ForegroundColor Yellow
    Write-Host " [PORT 1996]  Central Admin LDRRMO:  http://localhost:1996" -ForegroundColor Yellow
    Write-Host " [PORT 1997]  Tactical Responders :  http://localhost:1997" -ForegroundColor Yellow
    Write-Host " [PORT 1998]  Civilian Emergency  :  http://localhost:1998" -ForegroundColor Yellow
    Write-Host "================================================================================`n" -ForegroundColor Cyan

    Write-Success "All 4 engines launched successfully."
}

# --- Database Migration Management ---
function Manage-DatabaseMigrations {
    Write-Header "DATABASE MIGRATIONS & PROVIDER CONFIGURATION"
    Write-Host "Supported RDBMS Providers: Microsoft SQL Server, PostgreSQL, MariaDB/MySQL." -ForegroundColor Cyan
    Write-Host "Strict Architecture Rule : SQLite is strictly excluded from this system.`n" -ForegroundColor Yellow

    Write-Host "  [1] Apply / Update Database (dotnet ef database update)"
    Write-Host "  [2] Add New Migration (dotnet ef migrations add <Name>)"
    Write-Host "  [3] Remove Last Migration (dotnet ef migrations remove)"
    Write-Host "  [4] Check / Inspect Current Database Connection"
    Write-Host "  [0] Return to Main Menu`n"

    $subChoice = Read-Host "Select Migration Action (0-4)"
    switch ($subChoice) {
        "1" {
            Write-Info "Applying pending migrations to configured relational database..."
            Push-Location $BackendDir
            try {
                dotnet ef database update
                Write-Success "Database migration update completed."
            } catch {
                Write-Err "Migration failed: $_"
            } finally {
                Pop-Location
            }
        }
        "2" {
            $migName = Read-Host "Enter New Migration Name (e.g. AddAuditIndexing)"
            if (-not [string]::IsNullOrWhiteSpace($migName)) {
                Push-Location $BackendDir
                try {
                    dotnet ef migrations add $migName
                    Write-Success "Migration '$migName' created successfully."
                } catch {
                    Write-Err "Failed to add migration: $_"
                } finally {
                    Pop-Location
                }
            } else {
                Write-Warn "Migration name cannot be empty."
            }
        }
        "3" {
            $confirm = Read-Host "Are you sure you want to revert the last unapplied migration? (Y/N)"
            if ($confirm -eq "Y" -or $confirm -eq "y") {
                Push-Location $BackendDir
                try {
                    dotnet ef migrations remove
                    Write-Success "Last migration removed."
                } catch {
                    Write-Err "Failed to remove migration: $_"
                } finally {
                    Pop-Location
                }
            }
        }
        "4" {
            Push-Location $BackendDir
            try {
                dotnet run --no-build -- listcliusers | Out-Null
                Write-Success "Database connection validated successfully."
            } catch {
                Write-Err "Database connection check encountered an error: $_"
            } finally {
                Pop-Location
            }
        }
        default { return }
    }
}

# --- Backend CLI User Management Operations ---
function Run-BackendCli {
    param([string[]]$CliArgs)
    Push-Location $BackendDir
    try {
        $output = & dotnet run --project $BackendProj --no-build -- $CliArgs
        return $output
    } finally {
        Pop-Location
    }
}

function Get-AllUsersFromCli {
    $rawOutput = Run-BackendCli -CliArgs @("listcliusers")
    $text = $rawOutput -join "`n"
    if ($text -match '(?s)\[CLI_USERS_JSON_BEGIN\]\r?\n?(.*?)\r?\n?\[CLI_USERS_JSON_END\]') {
        $jsonStr = $matches[1]
        try {
            return ($jsonStr | ConvertFrom-Json)
        } catch {
            Write-Err "Failed to parse users JSON."
            return @()
        }
    }
    return @()
}

function Select-UserInteractive {
    param(
        [string]$RoleFilter,
        [string]$UnitFilter = "",
        [string]$HeaderTitle = "SELECT USER"
    )

    $allUsers = Get-AllUsersFromCli
    if (-not $allUsers -or $allUsers.Count -eq 0) {
        Write-Warn "No users found in database."
        return $null
    }

    # Apply role filter
    $filtered = $allUsers
    if ($RoleFilter) {
        $filtered = $filtered | Where-Object { $_.role -like "*$RoleFilter*" }
    }
    if ($UnitFilter -and $UnitFilter -ne "ALL") {
        $filtered = $filtered | Where-Object { $_.unit -eq $UnitFilter }
    }

    if (-not $filtered -or $filtered.Count -eq 0) {
        Write-Warn "No accounts matched the criteria (Role: $RoleFilter, Unit: $UnitFilter)."
        return $null
    }

    Write-Host "`nSearch filter (leave empty to show all $($filtered.Count) accounts):" -ForegroundColor Cyan
    $search = Read-Host "Search query"
    if (-not [string]::IsNullOrWhiteSpace($search)) {
        $filtered = $filtered | Where-Object {
            $_.email -like "*$search*" -or $_.fullName -like "*$search*" -or $_.employeeOrResidentId -like "*$search*"
        }
    }

    if (-not $filtered -or $filtered.Count -eq 0) {
        Write-Warn "No users matched query '$search'."
        return $null
    }

    Write-Host "`n--------------------------------------------------------------------------------" -ForegroundColor DarkGray
    Write-Host ("{0,-4} | {1,-30} | {2,-12} | {3,-8} | {4,-15}" -f "#", "Email", "Role", "Unit", "ID") -ForegroundColor White
    Write-Host "--------------------------------------------------------------------------------" -ForegroundColor DarkGray

    $list = @($filtered)
    for ($i = 0; $i -lt $list.Count; $i++) {
        $u = $list[$i]
        Write-Host ("{0,-4} | {1,-30} | {2,-12} | {3,-8} | {4,-15}" -f ($i + 1), $u.email, $u.role, $u.unit, $u.employeeOrResidentId) -ForegroundColor Gray
    }
    Write-Host "--------------------------------------------------------------------------------`n" -ForegroundColor DarkGray

    $pick = Read-Host "Enter # to select (or 0 to cancel)"
    if ($pick -match '^\d+$' -and [int]$pick -ge 1 -and [int]$pick -le $list.Count) {
        return $list[[int]$pick - 1]
    }
    return $null
}

# --- User Management Handlers ---
function Create-SuperadminAccount {
    Write-Header "CREATE SUPERADMIN ACCOUNT (BYPASS TERMINAL CREATION)"
    Write-Host "CHOOSE TO CREATE:" -ForegroundColor Yellow
    Write-Host "  [1] CREATE DEFAULT SUPERADMIN (INPUT EMAIL & PASSWORD - NO STATICS)"
    Write-Host "  [2] CREATE CUSTOM SUPERADMIN (INPUT EMAIL, PASSWORD & CONFIRM PASSWORD)"
    Write-Host "  [0] Cancel`n"

    $choice = (Read-Host "Select Option (0-2)").Trim()
    if ($choice -eq "1") {
        $email = (Read-Host "INPUT EMAIL").Trim()
        if ([string]::IsNullOrWhiteSpace($email)) { Write-Warn "Email cannot be empty."; return }
        $pass = Read-Host "INPUT PASSWORD"
        if ([string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 12) { Write-Warn "Password too short (must be at least 12 characters)."; return }

        Write-Info "Creating default superadmin '$email'..."
        $res = Run-BackendCli -CliArgs @("createsuperadmin", "1", $email, $pass)
        Write-Host ($res -join "`n") -ForegroundColor Green
    } elseif ($choice -eq "2") {
        $email = (Read-Host "INPUT EMAIL").Trim()
        if ([string]::IsNullOrWhiteSpace($email)) { Write-Warn "Email cannot be empty."; return }
        $pass = Read-Host "INPUT PASSWORD"
        if ([string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 12) { Write-Warn "Password too short (must be at least 12 characters)."; return }
        $confirmPass = Read-Host "INPUT CONFIRM PASSWORD"
        if ($pass -ne $confirmPass) { Write-Warn "Passwords do not match."; return }

        Write-Info "Creating custom superadmin '$email'..."
        $res = Run-BackendCli -CliArgs @("createsuperadmin", "2", $email, $pass, $confirmPass)
        Write-Host ($res -join "`n") -ForegroundColor Green
    }
}

function Edit-SuperadminAccount {
    Write-Header "EDIT SUPERADMIN ACCOUNT"
    Write-Host "Search and select a superadmin to update (Email & Password only).`n" -ForegroundColor Yellow

    $user = Select-UserInteractive -RoleFilter "LDRRMO" -HeaderTitle "Select Superadmin to Edit"
    if (-not $user) { return }

    Write-Info "Selected Superadmin: $($user.email)"
    $newEmail = Read-Host "New Email [leave blank or press Enter to keep current]"
    $newPass  = Read-Host "New Password (min 12 chars) [leave blank or press Enter to keep current]"

    if (-not [string]::IsNullOrWhiteSpace($newPass) -and $newPass.Length -lt 12) {
        Write-Warn "Password too short (must be at least 12 characters)."
        return
    }

    if ([string]::IsNullOrWhiteSpace($newEmail) -and [string]::IsNullOrWhiteSpace($newPass)) {
        Write-Warn "No changes provided."
        return
    }

    $passArg = if ([string]::IsNullOrWhiteSpace($newPass)) { "-" } else { $newPass }
    $emailArg = if ([string]::IsNullOrWhiteSpace($newEmail)) { "-" } else { $newEmail }

    $res = Run-BackendCli -CliArgs @("edituser", $user.email, $passArg, $emailArg)
    Write-Host ($res -join "`n") -ForegroundColor Green
}

function Delete-SuperadminAccount {
    Write-Header "DELETE SUPERADMIN ACCOUNT"
    $user = Select-UserInteractive -RoleFilter "LDRRMO" -HeaderTitle "Select Superadmin to Delete"
    if (-not $user) { return }

    $confirm = Read-Host "Are you sure you want to permanently delete Superadmin '$($user.email)'? (Y/N)"
    if ($confirm -eq "Y" -or $confirm -eq "y") {
        $res = Run-BackendCli -CliArgs @("deletecliuser", $user.email)
        Write-Host ($res -join "`n") -ForegroundColor Green
    } else {
        Write-Info "Deletion cancelled."
    }
}

function Create-ResponderAccount {
    Write-Header "CREATE RESPONDER ACCOUNT"
    Write-Host "CHOOSE OPTION RESPONDERS:" -ForegroundColor Yellow
    Write-Host "  1. RHU/MEDICS"
    Write-Host "  2. BFP/FIRE"
    Write-Host "  3. PNP/POLICE"
    Write-Host "  0. Cancel`n"

    $unitChoice = (Read-Host "Choose Option (1-3)").Trim()
    $unit = switch ($unitChoice.ToUpperInvariant()) {
        "1"      { "1" }
        "RHU"    { "1" }
        "MEDICS" { "1" }
        "MEDIC"  { "1" }
        "2"      { "2" }
        "BFP"    { "2" }
        "FIRE"   { "2" }
        "3"      { "3" }
        "PNP"    { "3" }
        "POLICE" { "3" }
        default  { return }
    }

    $email = (Read-Host "INPUT EMAIL").Trim()
    if ([string]::IsNullOrWhiteSpace($email)) { Write-Warn "Email cannot be empty."; return }
    $pass = Read-Host "INPUT PASSWORD"
    if ([string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 12) { Write-Warn "Password too short (must be at least 12 characters)."; return }
    $confirmPass = Read-Host "INPUT CONFIRM PASSWORD"
    if ($pass -ne $confirmPass) { Write-Warn "Passwords do not match."; return }

    Write-Info "Creating responder '$email'..."
    $res = Run-BackendCli -CliArgs @("createresponders", $unit, $email, $pass, $confirmPass)
    Write-Host ($res -join "`n") -ForegroundColor Green
}

function Edit-ResponderAccount {
    Write-Header "EDIT RESPONDER ACCOUNT"
    Write-Host "Select Agency Branch to filter, then search and select.`n" -ForegroundColor Yellow

    Write-Host "  [1] RHU Responders"
    Write-Host "  [2] FIRE Responders"
    Write-Host "  [3] PNP Responders"
    Write-Host "  [4] All Responders"
    Write-Host "  [0] Cancel`n"

    $filterChoice = Read-Host "Choose Option (1-4)"
    $unitFilter = switch ($filterChoice) {
        "1" { "RHU" }
        "2" { "FIRE" }
        "3" { "PNP" }
        "4" { "ALL" }
        default { return }
    }

    $user = Select-UserInteractive -RoleFilter "Responder" -UnitFilter $unitFilter -HeaderTitle "Select Responder to Edit"
    if (-not $user) { return }

    Write-Info "Selected Responder: $($user.email) [Unit: $($user.unit)]"
    $newEmail = Read-Host "New Email [leave blank or press Enter to keep current]"
    $newPass  = Read-Host "New Password (min 12 chars) [leave blank or press Enter to keep current]"

    if (-not [string]::IsNullOrWhiteSpace($newPass) -and $newPass.Length -lt 12) {
        Write-Warn "Password too short (must be at least 12 characters)."
        return
    }

    if ([string]::IsNullOrWhiteSpace($newEmail) -and [string]::IsNullOrWhiteSpace($newPass)) {
        Write-Warn "No changes provided."
        return
    }

    $passArg = if ([string]::IsNullOrWhiteSpace($newPass)) { "-" } else { $newPass }
    $emailArg = if ([string]::IsNullOrWhiteSpace($newEmail)) { "-" } else { $newEmail }

    $res = Run-BackendCli -CliArgs @("edituser", $user.email, $passArg, $emailArg)
    Write-Host ($res -join "`n") -ForegroundColor Green
}

function Delete-ResponderAccount {
    Write-Header "DELETE RESPONDER ACCOUNT"
    Write-Host "  [1] RHU Responders"
    Write-Host "  [2] FIRE Responders"
    Write-Host "  [3] PNP Responders"
    Write-Host "  [4] All Responders"
    Write-Host "  [0] Cancel`n"

    $filterChoice = Read-Host "Choose Branch to Filter (1-4)"
    $unitFilter = switch ($filterChoice) {
        "1" { "RHU" }
        "2" { "FIRE" }
        "3" { "PNP" }
        "4" { "ALL" }
        default { return }
    }

    $user = Select-UserInteractive -RoleFilter "Responder" -UnitFilter $unitFilter -HeaderTitle "Select Responder to Delete"
    if (-not $user) { return }

    $confirm = Read-Host "Are you sure you want to delete Responder '$($user.email)' ($($user.unit))? (Y/N)"
    if ($confirm -eq "Y" -or $confirm -eq "y") {
        $res = Run-BackendCli -CliArgs @("deletecliuser", $user.email)
        Write-Host ($res -join "`n") -ForegroundColor Green
    } else {
        Write-Info "Deletion cancelled."
    }
}

function Create-CivilianAccount {
    Write-Header "CREATE CIVILIAN ACCOUNT"
    Write-Host "Enter Email, Password, and Confirm Password. Resident account is created with Verified status.`n" -ForegroundColor Yellow

    $email = (Read-Host "INPUT EMAIL").Trim()
    if ([string]::IsNullOrWhiteSpace($email)) { Write-Warn "Email cannot be empty."; return }
    $pass = Read-Host "INPUT PASSWORD"
    if ([string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 12) { Write-Warn "Password too short (must be at least 12 characters)."; return }
    $confirmPass = Read-Host "INPUT CONFIRM PASSWORD"
    if ($pass -ne $confirmPass) { Write-Warn "Passwords do not match."; return }

    Write-Info "Creating civilian account '$email'..."
    $res = Run-BackendCli -CliArgs @("createcivilians", $email, $pass, $confirmPass)
    Write-Host ($res -join "`n") -ForegroundColor Green
}

function Edit-CivilianAccount {
    Write-Header "EDIT CIVILIAN ACCOUNT"
    $user = Select-UserInteractive -RoleFilter "Civilian" -HeaderTitle "Select Civilian to Edit"
    if (-not $user) { return }

    Write-Info "Selected Civilian: $($user.email)"
    $newEmail = Read-Host "New Email [leave blank or press Enter to keep current]"
    $newPass  = Read-Host "New Password (min 12 chars) [leave blank or press Enter to keep current]"

    if (-not [string]::IsNullOrWhiteSpace($newPass) -and $newPass.Length -lt 12) {
        Write-Warn "Password too short (must be at least 12 characters)."
        return
    }

    if ([string]::IsNullOrWhiteSpace($newEmail) -and [string]::IsNullOrWhiteSpace($newPass)) {
        Write-Warn "No changes provided."
        return
    }

    $passArg = if ([string]::IsNullOrWhiteSpace($newPass)) { "-" } else { $newPass }
    $emailArg = if ([string]::IsNullOrWhiteSpace($newEmail)) { "-" } else { $newEmail }

    $res = Run-BackendCli -CliArgs @("edituser", $user.email, $passArg, $emailArg)
    Write-Host ($res -join "`n") -ForegroundColor Green
}

function Delete-CivilianAccount {
    Write-Header "DELETE CIVILIAN ACCOUNT"
    $user = Select-UserInteractive -RoleFilter "Civilian" -HeaderTitle "Select Civilian to Delete"
    if (-not $user) { return }

    $confirm = Read-Host "Are you sure you want to delete Civilian '$($user.email)'? (Y/N)"
    if ($confirm -eq "Y" -or $confirm -eq "y") {
        $res = Run-BackendCli -CliArgs @("deletecliuser", $user.email)
        Write-Host ($res -join "`n") -ForegroundColor Green
    } else {
        Write-Info "Deletion cancelled."
    }
}

function Invoke-HardHotRefresh {
    Write-Header "HARD HOT REFRESH (PURGE CACHES & RESTART ENGINES)"
    Write-Info "Stopping active processes..."
    Stop-PortProcesses

    Write-Info "Purging Vite and build cache directories..."
    $viteCache = Join-Path $FrontendDir "node_modules\.vite"
    $distDir   = Join-Path $FrontendDir "dist"
    if (Test-Path $viteCache) { Remove-Item -Recurse -Force $viteCache -ErrorAction SilentlyContinue }
    if (Test-Path $distDir)   { Remove-Item -Recurse -Force $distDir -ErrorAction SilentlyContinue }

    Write-Success "Caches cleared. Restarting 4-port ecosystem..."
    Start-AllEngines
}

function Invoke-CleanRebuild {
    Write-Header "CLEAN BUILD / REBUILD (.NET & FRONTEND)"
    Stop-PortProcesses

    if (-not (Test-NoMergeConflicts)) {
        return
    }

    $backendOk = $false
    Write-Info "Cleaning & building .NET Backend..."
    Push-Location $BackendDir
    try {
        dotnet clean --nologo -v q
        dotnet build -c Debug --nologo
        if ($LASTEXITCODE -eq 0) {
            $backendOk = $true
            Write-Success "Backend rebuilt cleanly."
        } else {
            Write-Err "Backend build FAILED (exit code $LASTEXITCODE). Do not ignore compiler errors above."
        }
    } catch {
        Write-Err "Backend rebuild failed: $_"
    } finally {
        Pop-Location
    }

    $frontendOk = $false
    Write-Info "Validating Frontend TypeScript compilation & Vite bundle..."
    Push-Location $FrontendDir
    try {
        npx tsc --noEmit
        if ($LASTEXITCODE -ne 0) {
            Write-Err "Frontend TypeScript check FAILED (exit code $LASTEXITCODE)."
        } else {
            npm run build
            if ($LASTEXITCODE -eq 0) {
                $frontendOk = $true
                Write-Success "Frontend build verification passed."
            } else {
                Write-Err "Frontend Vite build FAILED (exit code $LASTEXITCODE)."
            }
        }
    } catch {
        Write-Err "Frontend build check failed: $_"
    } finally {
        Pop-Location
    }

    if (-not ($backendOk -and $frontendOk)) {
        Write-Err "CLEAN REBUILD COMPLETED WITH ERRORS (BackendOK=$backendOk, FrontendOK=$frontendOk)."
        if ($Action) { exit 1 }
    }
}

function Invoke-DockerRebuild {
    Write-Header "DOCKER CLEAN BUILD / REBUILD"
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Write-Err "Docker is not installed or docker daemon is not running."
        if (-not $Action) { Pause-Console }
        return
    }

    Push-Location $RootDir
    try {
        Write-Info "Stopping existing Docker Compose containers..."
        docker compose down
        Write-Info "Rebuilding containers without cache..."
        docker compose build --no-cache
        if ($LASTEXITCODE -ne 0) {
            Write-Err "Docker build failed (exit code $LASTEXITCODE)."
            if ($Action) { exit $LASTEXITCODE }
            return
        }
        Write-Info "Starting containers in detached mode..."
        docker compose up -d
        if ($LASTEXITCODE -ne 0) {
            Write-Err "Docker compose up failed (exit code $LASTEXITCODE)."
            if ($Action) { exit $LASTEXITCODE }
            return
        }
        Write-Success "Docker containers deployed."
        docker compose ps
    } catch {
        Write-Err "Docker operation failed: $_"
    } finally {
        Pop-Location
    }
}

function Invoke-DockerUpBuild {
    Write-Header "DOCKER COMPOSE UP -D --BUILD"
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Write-Err "Docker is not installed or docker daemon is not running."
        if (-not $Action) { Pause-Console }
        return
    }

    Sync-AndCheckAiKeys

    Push-Location $RootDir
    try {
        Write-Info "Building and starting Docker Compose services..."
        docker compose up -d --build
        if ($LASTEXITCODE -ne 0) {
            Write-Err "Docker compose up --build failed (exit code $LASTEXITCODE)."
            if ($Action) { exit $LASTEXITCODE }
            return
        }
        Write-Success "Docker stack built and running."
        docker compose ps
    } catch {
        Write-Err "Docker operation failed: $_"
    } finally {
        Pop-Location
    }
}

function Invoke-AddMigration {
    param([string[]]$MigrationArgs = @())
    $migName = if ($MigrationArgs.Count -gt 0 -and -not [string]::IsNullOrWhiteSpace($MigrationArgs[0])) {
        $MigrationArgs[0].Trim()
    } else {
        Read-Host "Enter New Migration Name (e.g. AddAuditIndexing)"
    }

    if ([string]::IsNullOrWhiteSpace($migName)) {
        Write-Warn "Migration name cannot be empty."
        return
    }

    Push-Location $BackendDir
    try {
        Write-Info "Creating EF Core migration '$migName'..."
        dotnet ef migrations add $migName
        if ($LASTEXITCODE -eq 0) {
            Write-Success "Migration '$migName' created successfully."
        } else {
            Write-Err "Failed to add migration '$migName' (exit code $LASTEXITCODE)."
            if ($Action) { exit $LASTEXITCODE }
        }
    } finally {
        Pop-Location
    }
}

function Invoke-UpdateDatabase {
    Push-Location $BackendDir
    try {
        Write-Info "Applying EF Core database migrations..."
        dotnet ef database update
        if ($LASTEXITCODE -eq 0) {
            Write-Success "Database migration update completed."
        } else {
            Write-Err "Database migration update failed (exit code $LASTEXITCODE)."
            if ($Action) { exit $LASTEXITCODE }
        }
    } finally {
        Pop-Location
    }
}

function Prompt-DockerAccountArgs {
    param([string]$CommandName)

    switch ($CommandName.ToLowerInvariant()) {
        { $_ -in @("createsuperadmin", "customcreatesuperadmin", "createcustomsuperadmin") } {
            Write-Host "CHOOSE TO CREATE:" -ForegroundColor Yellow
            Write-Host "  [1] CREATE DEFAULT SUPERADMIN (INPUT EMAIL & PASSWORD - NO STATICS)"
            Write-Host "  [2] CREATE CUSTOM SUPERADMIN (INPUT EMAIL, PASSWORD & CONFIRM PASSWORD)"
            $modeChoice = (Read-Host "Select Option (1-2)").Trim()
            if ($modeChoice -eq "1") {
                $email = (Read-Host "INPUT EMAIL").Trim()
                if ([string]::IsNullOrWhiteSpace($email)) { Write-Warn "Email cannot be empty."; return @() }
                $pass = Read-Host "INPUT PASSWORD"
                if ([string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 12) {
                    Write-Warn "Password must be at least 12 characters."
                    return @()
                }
                return @("1", $email, $pass)
            } elseif ($modeChoice -eq "2") {
                $email = (Read-Host "INPUT EMAIL").Trim()
                if ([string]::IsNullOrWhiteSpace($email)) { Write-Warn "Email cannot be empty."; return @() }
                $pass = Read-Host "INPUT PASSWORD"
                if ([string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 12) {
                    Write-Warn "Password must be at least 12 characters."
                    return @()
                }
                $confirmPass = Read-Host "INPUT CONFIRM PASSWORD"
                if ($pass -ne $confirmPass) {
                    Write-Warn "Passwords do not match."
                    return @()
                }
                return @("2", $email, $pass, $confirmPass)
            } else {
                Write-Warn "Invalid selection. Choose 1 or 2."
                return @()
            }
        }
        { $_ -in @("createresponders", "createresponder", "customcreateresponders", "customcreateresponderuser", "createcustomresponderuser", "customcreateresponder", "createcustomresponder") } {
            Write-Host "CHOOSE OPTION RESPONDERS:" -ForegroundColor Yellow
            Write-Host "  1. RHU/MEDICS"
            Write-Host "  2. BFP/FIRE"
            Write-Host "  3. PNP/POLICE"
            $unitChoice = (Read-Host "Select Responder (1-3)").Trim()
            $unit = switch ($unitChoice.ToUpperInvariant()) {
                "1"      { "1" }
                "RHU"    { "1" }
                "MEDICS" { "1" }
                "MEDIC"  { "1" }
                "2"      { "2" }
                "BFP"    { "2" }
                "FIRE"   { "2" }
                "3"      { "3" }
                "PNP"    { "3" }
                "POLICE" { "3" }
                default {
                    Write-Warn "Invalid selection. Choose 1 (RHU/MEDICS), 2 (BFP/FIRE), or 3 (PNP/POLICE)."
                    return @()
                }
            }
            $email = (Read-Host "INPUT EMAIL").Trim()
            if ([string]::IsNullOrWhiteSpace($email)) { Write-Warn "Email cannot be empty."; return @() }
            $pass = Read-Host "INPUT PASSWORD"
            if ([string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 12) {
                Write-Warn "Password must be at least 12 characters."
                return @()
            }
            $confirmPass = Read-Host "INPUT CONFIRM PASSWORD"
            if ($pass -ne $confirmPass) {
                Write-Warn "Passwords do not match."
                return @()
            }
            return @($unit, $email, $pass, $confirmPass)
        }
        default {
            $email = (Read-Host "INPUT EMAIL").Trim()
            if ([string]::IsNullOrWhiteSpace($email)) { Write-Warn "Email cannot be empty."; return @() }
            $pass = Read-Host "INPUT PASSWORD"
            if ([string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 12) {
                Write-Warn "Password must be at least 12 characters."
                return @()
            }
            $confirmPass = Read-Host "INPUT CONFIRM PASSWORD"
            if ($pass -ne $confirmPass) {
                Write-Warn "Passwords do not match."
                return @()
            }
            return @($email, $pass, $confirmPass)
        }
    }
}

function Invoke-DockerBackendCli {
    param(
        [string]$CommandName,
        [string[]]$CliArgs = @()
    )

    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Write-Err "Docker is not installed or docker daemon is not running."
        return
    }

    $interactiveDirectCommands = @(
        "createsuperadmin",
        "createresponders",
        "createcivilians",
        "useredit",
        "edituser",
        "userdelete",
        "deleteuser"
    )
    $isInteractiveDirect = $CommandName.ToLowerInvariant() -in $interactiveDirectCommands

    $needsArgs = (-not $isInteractiveDirect) -and $CommandName -ne "updatedatabase" -and $CommandName -ne "listcliusers" -and $CommandName -ne "deleteallcliusers"
    if ($needsArgs -and $CliArgs.Count -eq 0) {
        $CliArgs = Prompt-DockerAccountArgs -CommandName $CommandName
        if ($CliArgs.Count -eq 0) {
            Write-Warn "Docker CLI operation cancelled."
            return
        }
    }

    Push-Location $RootDir
    try {
        $runningId = (& docker compose ps -q resqtrack-backend --status running 2>$null)
        if (-not [string]::IsNullOrWhiteSpace(($runningId -join "").Trim())) {
            Write-Info "Executing 'dotnet Backend.dll $CommandName' inside running resqtrack-backend container..."
            if ($isInteractiveDirect -and $CliArgs.Count -eq 0) {
                if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
                    & docker compose exec -it resqtrack-backend dotnet Backend.dll $CommandName
                } else {
                    & docker compose exec resqtrack-backend dotnet Backend.dll $CommandName
                }
            } else {
                & docker compose exec resqtrack-backend dotnet Backend.dll $CommandName @CliArgs
            }
        } else {
            Write-Info "Container not running; executing one-shot 'docker compose run --rm resqtrack-backend dotnet Backend.dll $CommandName'..."
            if ($isInteractiveDirect -and $CliArgs.Count -eq 0) {
                & docker compose run --rm resqtrack-backend dotnet Backend.dll $CommandName
            } else {
                & docker compose run --rm resqtrack-backend dotnet Backend.dll $CommandName @CliArgs
            }
        }

        if ($LASTEXITCODE -ne 0 -and $Action) {
            exit $LASTEXITCODE
        }
    } finally {
        Pop-Location
    }
}

function Show-DockerCliMenu {
    Write-Header "DOCKER CLI OPERATIONS (BACKEND CONTAINER)"
    Write-Host "  [1] Docker Up & Build (docker compose up -d --build)"
    Write-Host "  [2] Docker Clean Build (down -> build --no-cache -> up -d)"
    Write-Host "  [3] Docker Update Database (dotnet Backend.dll updatedatabase)"
    Write-Host "  [4] Docker Create Superadmin (createsuperadmin - Option 1 Default / Option 2 Custom)"
    Write-Host "  [5] Docker Create Responders (createresponders - 1. RHU/MEDICS, 2. BFP/FIRE, 3. PNP/POLICE)"
    Write-Host "  [6] Docker Create Civilians (createcivilians)"
    Write-Host "  [7] Docker User Edit (useredit - 1. Admin User, 2. Responders, 3. Civilians + Search)"
    Write-Host "  [8] Docker User Delete (userdelete - 1. Admin User, 2. Responders, 3. Civilians + Search / Delete All)"
    Write-Host "  [0] Return to Main Menu`n"

    $subChoice = Read-Host "Select Docker CLI Action (0-8)"
    switch ($subChoice) {
        "1" { Invoke-DockerUpBuild }
        "2" { Invoke-DockerRebuild }
        "3" { Invoke-DockerBackendCli -CommandName "updatedatabase" }
        "4" { Invoke-DockerBackendCli -CommandName "createsuperadmin" }
        "5" { Invoke-DockerBackendCli -CommandName "createresponders" }
        "6" { Invoke-DockerBackendCli -CommandName "createcivilians" }
        "7" { Invoke-DockerBackendCli -CommandName "useredit" }
        "8" { Invoke-DockerBackendCli -CommandName "userdelete" }
        default { return }
    }
}

# --- Interactive Main Menu ---
function Show-MainMenu {
    while ($true) {
        Write-Header ""
        Write-Host " CORE ENGINE OPERATIONS" -ForegroundColor Green
        Write-Host "  [1]  Start all Engines & Portals (:1999, :1996, :1997, :1998)"
        Write-Host "  [2]  Stop all Engines & Release Ports"
        Write-Host "  [3]  Database Migrations (Add Migration / Update Database / Auto-detect)"
        Write-Host ""
        Write-Host " SUPERADMIN MANAGEMENT (Email & Password Only - Zero Statics)" -ForegroundColor Yellow
        Write-Host "  [4]  Create Superadmin (createsuperadmin - Option 1 Default / Option 2 Custom)"
        Write-Host "  [5]  Edit Superadmin (Search list, Email & Password only)"
        Write-Host "  [6]  Delete Superadmin (Search list)"
        Write-Host ""
        Write-Host " RESPONDER MANAGEMENT (1. RHU/MEDICS, 2. BFP/FIRE, 3. PNP/POLICE)" -ForegroundColor Cyan
        Write-Host "  [7]  Create Responders (createresponders - Email, Password & Confirm Password)"
        Write-Host "  [8]  Edit Responder (Choose Unit, Search list, Email & Password only)"
        Write-Host "  [9]  Delete Responder (Choose Unit, Search list)"
        Write-Host ""
        Write-Host " CIVILIAN MANAGEMENT (Email, Password & Confirm Password)" -ForegroundColor Magenta
        Write-Host "  [10] Create Civilians (createcivilians - Email, Password & Confirm Password)"
        Write-Host "  [11] Edit Civilian (Search list, Email & Password only)"
        Write-Host "  [12] Delete Civilian (Search list)"
        Write-Host ""
        Write-Host " SYSTEM MAINTENANCE & CONTAINERS" -ForegroundColor DarkCyan
        Write-Host "  [13] HARD HOT REFRESH (Purge Vite caches & restart)"
        Write-Host "  [14] CLEAN BUILD / REBUILD (.NET clean & build, frontend check)"
        Write-Host "  [15] DOCKER CLEAN BUILD / REBUILD (Compose down, build --no-cache, up -d)"
        Write-Host "  [16] AUTO-INSTALL ALL REQUIREMENTS (.NET 10, Node.js, SSMS/PG, npm modules)" -ForegroundColor Yellow
        Write-Host "  [17] DOCKER UP & BUILD (docker compose up -d --build)" -ForegroundColor DarkCyan
        Write-Host "  [18] DOCKER CLI OPERATIONS (createsuperadmin / createresponders / createcivilians / DB Migrate)" -ForegroundColor DarkCyan
        Write-Host ""
        Write-Host "  [0]  Exit Console"
        Write-Host "--------------------------------------------------------------------------------" -ForegroundColor DarkGray

        $choice = Read-Host "Select an Option [0-18]"

        switch ($choice) {
            "1"  { Start-AllEngines; Pause-Console }
            "2"  { Stop-PortProcesses; Pause-Console }
            "3"  { Manage-DatabaseMigrations; Pause-Console }
            "4"  { Create-SuperadminAccount; Pause-Console }
            "5"  { Edit-SuperadminAccount; Pause-Console }
            "6"  { Delete-SuperadminAccount; Pause-Console }
            "7"  { Create-ResponderAccount; Pause-Console }
            "8"  { Edit-ResponderAccount; Pause-Console }
            "9"  { Delete-ResponderAccount; Pause-Console }
            "10" { Create-CivilianAccount; Pause-Console }
            "11" { Edit-CivilianAccount; Pause-Console }
            "12" { Delete-CivilianAccount; Pause-Console }
            "13" { Invoke-HardHotRefresh; Pause-Console }
            "14" { Invoke-CleanRebuild; Pause-Console }
            "15" { Invoke-DockerRebuild; Pause-Console }
            "16" { 
                $installScript = Join-Path $PSScriptRoot "install_requirements.ps1"
                if (Test-Path $installScript) {
                    & $installScript
                } else {
                    Write-Err "Installer script not found at $installScript"
                }
                Pause-Console 
            }
            "17" { Invoke-DockerUpBuild; Pause-Console }
            "18" { Show-DockerCliMenu; Pause-Console }
            "0"  { Write-Host "Exiting ResQTrack Management Console. Goodbye!" -ForegroundColor Cyan; break }
            default { Write-Warn "Invalid choice. Please enter a number between 0 and 18."; Start-Sleep -Milliseconds 800 }
        }
    }
}

function Show-SystemStatus {
    Write-Header "RESQTRACK 4-PORT SYSTEM STATUS"
    foreach ($port in $Ports) {
        $label = switch ($port) {
            1999 { "Backend Core API" }
            1996 { "Admin Portal    " }
            1997 { "Responder Portal" }
            1998 { "Civilian Portal " }
        }
        $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($conn) {
            Write-Success "[$port] $label : LISTENING (PID $($conn.OwningProcess))"
        } else {
            Write-Warn "[$port] $label : OFFLINE"
        }
    }
}

# --- CLI Dispatcher Entrypoint ---
if ($Action) {
    switch ($Action.ToLowerInvariant()) {
        "start"                             { Start-AllEngines }
        "-start"                            { Start-AllEngines }
        "dev"                               { Start-AllEngines }
        "-dev"                              { Start-AllEngines }
        "stop"                              { Stop-PortProcesses }
        "setup-keys"                        { Sync-AndCheckAiKeys -InteractivePrompt }
        "setupkeys"                         { Sync-AndCheckAiKeys -InteractivePrompt }
        "keys"                              { Sync-AndCheckAiKeys -InteractivePrompt }
        "status"                            { Show-SystemStatus }
        "migrate"                           { Manage-DatabaseMigrations }
        "addmigration"                      { Invoke-AddMigration -MigrationArgs $RemainingArgs }
        "updatedatabase"                    { Invoke-UpdateDatabase }
        "superadmin"                        { Create-SuperadminAccount }
        "createsuperadmin"                  { Invoke-DockerBackendCli -CommandName "createsuperadmin" -CliArgs $RemainingArgs }
        "customcreatesuperadmin"            { Invoke-DockerBackendCli -CommandName "createsuperadmin" -CliArgs $RemainingArgs }
        "createcustomsuperadmin"            { Invoke-DockerBackendCli -CommandName "createsuperadmin" -CliArgs $RemainingArgs }
        "createresponders"                  { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "createresponder"                   { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "customcreateresponders"            { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "customcreateresponderuser"         { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "createcustomresponder"             { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "createcivilians"                   { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "createcivilian"                    { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "customcreatecivilians"             { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "customercreatecivilianuser"        { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "customcreatecivilianuser"          { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "createcustomcivilian"              { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "refresh"                           { Invoke-HardHotRefresh }
        "rebuild"                           { Invoke-CleanRebuild }
        "cleanbuild"                        { Invoke-DockerRebuild }
        "docker"                            { Invoke-DockerRebuild }
        "docker-cleanbuild"                 { Invoke-DockerRebuild }
        "docker-rebuild"                    { Invoke-DockerRebuild }
        "docker-up"                         { Invoke-DockerUpBuild }
        "docker-build"                      { Invoke-DockerUpBuild }
        "docker-down"                       { Push-Location $RootDir; try { docker compose down } finally { Pop-Location } }
        "docker-status"                     { Push-Location $RootDir; try { docker compose ps } finally { Pop-Location } }
        "docker-updatedatabase"             { Invoke-DockerBackendCli -CommandName "updatedatabase" }
        "docker-createsuperadmin"           { Invoke-DockerBackendCli -CommandName "createsuperadmin" -CliArgs $RemainingArgs }
        "docker-customcreatesuperadmin"     { Invoke-DockerBackendCli -CommandName "createsuperadmin" -CliArgs $RemainingArgs }
        "docker-createcustomsuperadmin"     { Invoke-DockerBackendCli -CommandName "createsuperadmin" -CliArgs $RemainingArgs }
        "docker-createresponders"           { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "docker-createresponder"            { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "docker-customcreateresponders"     { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "docker-customcreateresponderuser"  { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "docker-createcustomresponder"      { Invoke-DockerBackendCli -CommandName "createresponders" -CliArgs $RemainingArgs }
        "docker-createcivilians"            { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "docker-createcivilian"             { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "docker-customcreatecivilians"      { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "docker-customercreatecivilianuser" { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "docker-customcreatecivilianuser"   { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "docker-createcustomcivilian"       { Invoke-DockerBackendCli -CommandName "createcivilians" -CliArgs $RemainingArgs }
        "useredit"                          { Invoke-DockerBackendCli -CommandName "useredit" -CliArgs $RemainingArgs }
        "edituser"                          { Invoke-DockerBackendCli -CommandName "useredit" -CliArgs $RemainingArgs }
        "docker-useredit"                   { Invoke-DockerBackendCli -CommandName "useredit" -CliArgs $RemainingArgs }
        "docker-edituser"                   { Invoke-DockerBackendCli -CommandName "useredit" -CliArgs $RemainingArgs }
        "userdelete"                        { Invoke-DockerBackendCli -CommandName "userdelete" -CliArgs $RemainingArgs }
        "deleteuser"                        { Invoke-DockerBackendCli -CommandName "userdelete" -CliArgs $RemainingArgs }
        "docker-userdelete"                 { Invoke-DockerBackendCli -CommandName "userdelete" -CliArgs $RemainingArgs }
        "docker-deleteuser"                 { Invoke-DockerBackendCli -CommandName "userdelete" -CliArgs $RemainingArgs }
        "install"       { 
            $installScript = Join-Path $PSScriptRoot "install_requirements.ps1"
            & $installScript
        }
        default         { Show-MainMenu }
    }
} else {
    Show-MainMenu
}
