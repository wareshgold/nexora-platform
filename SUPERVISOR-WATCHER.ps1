# Supervisor - uses checkpoint mtime (watcher updates every 30s)
# This is reliable across elevation boundaries (no CIM permission issues)
$ErrorActionPreference = 'Continue'
$logPath = 'F:\NEXORA\_work\supervisor.log'
$logDir = Split-Path $logPath -Parent
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
$cpPath = 'F:\NEXORA\_work\live-watcher-checkpoint.json'
$watcherPath = 'F:\NEXORA\nexora-platform-p0-stabilization-20261212\scripts\operations\runner_live_watcher.ps1'
$runnerFile = 'F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl'
$watcherLog = 'F:\NEXORA\_work\watcher.log'

function Log($msg) {
    $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
    Add-Content -Path $logPath -Value $line -Encoding UTF8
}

Log 'Supervisor tick'

# Check 1: checkpoint file mtime
if (Test-Path $cpPath) {
    $age = ((Get-Date) - (Get-Item $cpPath).LastWriteTime).TotalSeconds
    if ($age -lt 90) {
        Log ('Watcher ALIVE (checkpoint fresh: ' + [Math]::Round($age,1) + 's)')
        exit 0
    } else {
        Log ('Checkpoint stale: ' + [Math]::Round($age,1) + 's — watcher likely DEAD')
    }
} else {
    Log 'No checkpoint file — treating as no watcher'
}

# Check 2: CIM fallback
$existing = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -EA SilentlyContinue | Where-Object { $_.CommandLine -match 'runner_live_watcher' })
if ($existing.Count -gt 0) {
    Log ('Watcher ALIVE via CIM (PIDs: ' + ($existing.ProcessId -join ',') + ')')
    exit 0
}

Log 'No watcher detected — starting new one'
if (-not (Test-Path $watcherPath)) { Log 'ERROR: watcher script missing'; exit 1 }

try {
    $argList = @('-ExecutionPolicy','Bypass','-NoProfile','-WindowStyle','Hidden','-File',$watcherPath,'-Source',$runnerFile,'-IntervalSeconds','30')
    $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -WindowStyle Hidden -PassThru -RedirectStandardOutput "$watcherLog.out" -RedirectStandardError "$watcherLog.err"
    Start-Sleep -Seconds 2
    if ($proc.HasExited) {
        Log ('ERROR: watcher exited immediately (code ' + $proc.ExitCode + ')')
    } else {
        Log ('Started watcher (PID: ' + $proc.Id + ')')
    }
} catch {
    Log ('ERROR: ' + $_.Exception.Message)
}