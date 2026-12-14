Write-Host 'NEXORA Watcher Status' -ForegroundColor Cyan
Write-Host '=====================' -ForegroundColor Cyan

$existing = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -EA SilentlyContinue | Where-Object { $_.CommandLine -match 'runner_live_watcher' -and $_.ProcessId -ne $PID })
if ($existing.Count -gt 0) {
    Write-Host ('✅ RUNNING (' + $existing.Count + ' process)') -ForegroundColor Green
    $existing | ForEach-Object {
        $started = $_.CreationDate
        Write-Host ('   PID ' + $_.ProcessId + '  started ' + $started)
    }
} else {
    Write-Host '❌ NOT running' -ForegroundColor Red
}

Write-Host ''
$cp = 'F:\NEXORA\_work\live-watcher-checkpoint.json'
if (Test-Path $cp) {
    Write-Host 'Checkpoint:' -ForegroundColor Yellow
    $data = Get-Content $cp -Raw | ConvertFrom-Json
    Write-Host ('   offset       : ' + $data.lastOffset)
    Write-Host ('   lastProcessed: ' + $data.lastProcessedAt)
    Write-Host ('   cyclesRun    : ' + $data.cyclesRun)
}

Write-Host ''
$logPath = 'F:\NEXORA\_work\watcher.log'
$errPath = 'F:\NEXORA\_work\watcher.log.err'
if (Test-Path $logPath) {
    Write-Host 'Last 10 log lines (stdout):' -ForegroundColor Yellow
    Get-Content $logPath -Tail 10 | ForEach-Object { Write-Host ('   ' + $_) }
}
if ((Test-Path $errPath) -and (Get-Item $errPath).Length -gt 0) {
    Write-Host ''
    Write-Host 'Last 10 ERR lines:' -ForegroundColor Yellow
    Get-Content $errPath -Tail 10 | ForEach-Object { Write-Host ('   ' + $_) -ForegroundColor Red }
}