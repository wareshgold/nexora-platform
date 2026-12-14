$existing = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -EA SilentlyContinue | Where-Object { $_.CommandLine -match 'runner_live_watcher' -and $_.ProcessId -ne $PID })
if ($existing.Count -gt 0) {
    Write-Host ('Stopping ' + $existing.Count + ' watcher(s)...') -ForegroundColor Yellow
    $existing | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -EA SilentlyContinue
        Write-Host ('  Stopped PID ' + $_.ProcessId) -ForegroundColor Green
    }
} else {
    Write-Host 'No watcher running' -ForegroundColor Gray
}