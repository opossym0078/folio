param(
    [int]$Port = 8765,
    [switch]$NoBrowser,
    [switch]$Reinstall
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

Write-Host "=== Folio English Reader ===" -ForegroundColor Cyan

# 1. Locate Python 3
$PythonCmd = $null
if (Get-Command python -ErrorAction SilentlyContinue) {
    $PythonCmd = "python"
} elseif (Get-Command py -ErrorAction SilentlyContinue) {
    $PythonCmd = "py"
} else {
    Write-Host "ERROR: Python 3 not found in PATH. Install Python 3.11+ from python.org." -ForegroundColor Red
    exit 1
}

# 2. Pick or create virtual environment (.venv in project dir, with fallback to LOCALAPPDATA if Protected Folder blocks it)
$LocalVenv = Join-Path $ProjectRoot ".venv"
$FallbackVenv = Join-Path $env:LOCALAPPDATA "FolioReader\.venv"
$VenvPython = $null

if (Test-Path (Join-Path $LocalVenv "Scripts\python.exe")) {
    $VenvPython = Join-Path $LocalVenv "Scripts\python.exe"
} elseif (Test-Path (Join-Path $FallbackVenv "Scripts\python.exe")) {
    $VenvPython = Join-Path $FallbackVenv "Scripts\python.exe"
} else {
    Write-Host "Creating virtual environment..." -ForegroundColor Yellow
    $created = $false
    try {
        & $PythonCmd -m venv $LocalVenv 2>$null
        if ($LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $LocalVenv "Scripts\python.exe"))) {
            $VenvPython = Join-Path $LocalVenv "Scripts\python.exe"
            $created = $true
        }
    } catch {
        $created = $false
    }

    if (-not $created) {
        Write-Host "Note: Local .venv blocked (e.g. Windows Protected Folder / OneDrive); using $FallbackVenv" -ForegroundColor DarkYellow
        & $PythonCmd -m venv $FallbackVenv
        if ($LASTEXITCODE -ne 0) {
            Write-Host "ERROR: Failed to create Python virtual environment." -ForegroundColor Red
            exit 1
        }
        $VenvPython = Join-Path $FallbackVenv "Scripts\python.exe"
    }
}

# 3. Install dependencies if missing or -Reinstall requested
$needInstall = $Reinstall.IsPresent
if (-not $needInstall) {
    & $VenvPython -c "import fastapi, uvicorn, httpx, edge_tts, pypdf, multipart" 2>$null
    if ($LASTEXITCODE -ne 0) {
        $needInstall = $true
    }
}

if ($needInstall) {
    Write-Host "Installing server dependencies from server\requirements.txt..." -ForegroundColor Yellow
    & $VenvPython -m pip install -r (Join-Path $ProjectRoot "server\requirements.txt")
    if ($LASTEXITCODE -ne 0) {
        Write-Host "ERROR: pip install failed." -ForegroundColor Red
        exit 1
    }
}

$Url = "http://127.0.0.1:$Port"
Write-Host "Starting Folio server at $Url (Ctrl+C to stop)..." -ForegroundColor Green

# 4. Open browser asynchronously once server responds
if (-not $NoBrowser) {
    Start-Job -ArgumentList $Url -ScriptBlock {
        param($TargetUrl)
        for ($i = 0; $i -lt 30; $i++) {
            Start-Sleep -Milliseconds 300
            try {
                $r = Invoke-WebRequest -Uri "$TargetUrl/api/health" -UseBasicParsing -TimeoutSec 1
                if ($r.StatusCode -eq 200) {
                    Start-Process $TargetUrl
                    break
                }
            } catch {
                # wait for server boot
            }
        }
    } | Out-Null
}

# 5. Run FastAPI app via uvicorn
& $VenvPython -m uvicorn server.main:app --host 127.0.0.1 --port $Port
