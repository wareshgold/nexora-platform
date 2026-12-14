$ErrorActionPreference = 'Continue'
$logPath = 'F:\NEXORA\_work\supervisor.log'
$logDir = Split-Path $logPath -Parent
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
$lockFile = 'F:\NEXORA\_work\watcher.lock'

function Log($msg) {
    $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg
    Add-Content -Path $logPath -Value $line -Encoding UTF8
}

Log 'Supervisor tick'

# Check lock file first
if (Test-Path $lockFile) {
    $lockAge = (Get-Date) - (Get-Item $lockFile).LastWriteTime
    if ($lockAge.TotalMinutes -lt 10) {
        $lockPid = (Get-Content $lockFile -Raw -EA SilentlyContinue).Trim()
        if ($lockPid) {
            $stillRunning = Get-Process -Id $lockPid -EA SilentlyContinue
            if ($stillRunning) {
                Log ('Watcher alive via lock file (PID: ' + $lockPid + ')')
                exit 0
            } else {
                Log ('Lock stale (PID ' + $lockPid + ' dead), removing')
                Remove-Item $lockFile -Force -EA SilentlyContinue
            }
        }
    } else {
        Log 'Lock older than 10 min, removing'
        Remove-Item $lockFile -Force -EA SilentlyContinue
    }
}

# Secondary check: CIM
$existing = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -EA SilentlyContinue | Where-Object { $_.CommandLine -match 'runner_live_watcher' })
if ($existing.Count -gt 0) {
    Log ('Watcher alive via CIM (PIDs: ' + ($existing.ProcessId -join ',') + ')')
    # refresh lock
    $first = $existing[0].ProcessId
    Set-Content -Path $lockFile -Value $first -Encoding UTF8
    exit 0
}

Log 'Watcher NOT running (lock + CIM both empty) - starting'

$watcherPath = 'F:\NEXORA\nexora-platform-p0-stabilization-20261212\scripts\operations\runner_live_watcher.ps1'
$runnerFile = 'F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl'
$watcherLog = 'F:\NEXORA\_work\watcher.log'

if (-not (Test-Path $watcherPath)) { Log ('ERROR: watcher script not found'); exit 1 }

try {
    $argList = @(
        '-ExecutionPolicy', 'Bypass',
        '-NoProfile',
        '-WindowStyle', 'Hidden',
        '-File', $watcherPath,
        '-Source', $runnerFile,
        '-IntervalSeconds', '30'
    )
    $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -WindowStyle Hidden -PassThru -RedirectStandardOutput "$watcherLog.out" -RedirectStandardError "$watcherLog.err"
    Start-Sleep -Seconds 2
    if ($proc.HasExited) {
        Log ('ERROR: watcher exited immediately (code ' + $proc.ExitCode + ')')
    } else {
        Set-Content -Path $lockFile -Value $proc.Id -Encoding UTF8
        Log ('Started watcher (PID: ' + $proc.Id + ')')
    }
} catch {
    Log ('ERROR: ' + $_.Exception.Message)
}