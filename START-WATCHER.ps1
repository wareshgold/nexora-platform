$ErrorActionPreference = 'Stop'
$watcherPath = 'F:\NEXORA\nexora-platform-p0-stabilization-20261212\scripts\operations\runner_live_watcher.ps1'
$runnerFile = 'F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl'
$logPath = 'F:\NEXORA\_work\watcher.log'

# Kill existing
$existing = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -EA SilentlyContinue | Where-Object { $_.CommandLine -match 'runner_live_watcher' -and $_.ProcessId -ne $PID })
if ($existing.Count -gt 0) {
    Write-Host ('Killing ' + $existing.Count + ' existing watcher(s)...') -ForegroundColor Yellow
    $existing | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -EA SilentlyContinue }
    Start-Sleep -Seconds 1
}

# Ensure log dir
$logDir = Split-Path $logPath -Parent
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }

Write-Host 'Starting watcher...' -ForegroundColor Cyan
$argList = @(
    '-ExecutionPolicy', 'Bypass',
    '-NoProfile',
    '-WindowStyle', 'Hidden',
    '-File', $watcherPath,
    '-Source', $runnerFile,
    '-IntervalSeconds', '30'
)

$proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -WindowStyle Hidden -PassThru -RedirectStandardOutput "$logPath.out" -RedirectStandardError "$logPath.err"

if (-not $proc) {
    Write-Host 'FAIL: Start-Process returned null' -ForegroundColor Red
    exit 1
}

Start-Sleep -Seconds 3

if ($proc.HasExited) {
    Write-Host ('FAIL: watcher exited immediately (exit code ' + $proc.ExitCode + ')') -ForegroundColor Red
    Write-Host 'StdOut:' -ForegroundColor Yellow
    if (Test-Path "$logPath.out") { Get-Content "$logPath.out" -Tail 20 | ForEach-Object { Write-Host ('  ' + $_) } }
    Write-Host 'StdErr:' -ForegroundColor Yellow
    if (Test-Path "$logPath.err") { Get-Content "$logPath.err" -Tail 20 | ForEach-Object { Write-Host ('  ' + $_) } }
    exit 1
}

# Verify via CIM
$running = @(Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)" -EA SilentlyContinue)
if ($running.Count -gt 0) {
    Write-Host ''
    Write-Host ('✅ Watcher RUNNING (PID: ' + $proc.Id + ')') -ForegroundColor Green
    Write-Host 'Poll every 30s. Cron every 5min.' -ForegroundColor Cyan
    Write-Host ''
    Write-Host 'Stop: .\STOP-WATCHER.ps1' -ForegroundColor Gray
    Write-Host 'Status: .\WATCHER-STATUS.ps1' -ForegroundColor Gray
    Write-Host 'Log: ' + $logPath + '.out' -ForegroundColor Gray
} else {
    Write-Host ('FAIL: process ' + $proc.Id + ' not found via WMI') -ForegroundColor Red
}