param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9a-fA-F-]{36}$')]
    [string]$NewDatabaseId
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

$DatabaseName = "nexora-ledger-wb-20261206"
$SourceDatabaseName = "nexora-attempt-ledger-ci"
$SourceDatabaseId = "00000000-0000-0000-0000-000000000000"
$SourceConfig = Join-Path $Root "wrangler.d1-attempt-ledger-ci.toml"
$RemoteConfig = Join-Path $Root "wrangler.d1-attempt-ledger-cloudflare-preview.tmp.toml"
$Npx = "C:\NodeJS\npx.cmd"
$Port = 8793
$BaseUrl = "http://127.0.0.1:$Port"
$WorkerMain = "src/diagnostics/attempt-ledger-remote-d1-dispatch-probe-worker.mjs"
$Token = [guid]::NewGuid().ToString("N")
$WorkerName = "nexora-d1-preview-probe-" + [guid]::NewGuid().ToString("N").Substring(0, 8)
$Process = $null
$Client = $null
$HttpResponse = $null
$RunStamp = [DateTime]::UtcNow.ToString("yyyyMMddTHHmmssZ")
$EvidenceDir = Join-Path $Root "artifacts\remote-d1-worker-binding"
$Stdout = Join-Path $EvidenceDir "cloudflare-preview-probe-$RunStamp.stdout.log"
$Stderr = Join-Path $EvidenceDir "cloudflare-preview-probe-$RunStamp.stderr.log"
$EvidenceFile = Join-Path $EvidenceDir "cloudflare-preview-probe-$RunStamp.txt"
$Report = New-Object System.Collections.Generic.List[string]

function Get-SafeLogTail([string]$Path, [string]$Secret, [int]$Count = 60) {
    if (!(Test-Path -LiteralPath $Path)) { return @("<log-not-created>") }
    $Lines = @(Get-Content -LiteralPath $Path -Tail $Count)
    for ($i = 0; $i -lt $Lines.Count; $i++) {
        $Lines[$i] = [string]$Lines[$i]
        if ($Secret) { $Lines[$i] = $Lines[$i].Replace($Secret, "<REDACTED>") }
        $Lines[$i] = $Lines[$i] -replace '(?i)(ATTEMPT_LEDGER_TEST_TOKEN\s*\([^)]*?\s*)[^)]+(\))', '$1<REDACTED>$2'
        $Lines[$i] = $Lines[$i] -replace '(?i)(Bearer\s+)[A-Za-z0-9._~+/-]+', '$1<REDACTED>'
    }
    return $Lines
}

try {
    if (!(Test-Path -LiteralPath $SourceConfig)) { throw "STOP: CI template config is missing." }
    if (!(Test-Path -LiteralPath $Npx)) { throw "STOP: expected npx.cmd is missing." }
    if (Test-Path -LiteralPath $RemoteConfig) { throw "STOP: temporary config already exists; inspect before retrying." }

    $Listener = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if ($Listener.Count -gt 0) { throw "STOP: port $Port is already listening; no process was terminated." }

    $ConfigText = [IO.File]::ReadAllText($SourceConfig)
    $NameMatch = [regex]::Match($ConfigText, '(?m)^name\s*=\s*"([^"]+)"\s*$')
    $MainMatch = [regex]::Match($ConfigText, '(?m)^main\s*=\s*"[^"]+"\s*$')
    $DbNameMatch = [regex]::Match($ConfigText, '(?m)^\s*database_name\s*=\s*"([^"]+)"\s*$')
    $IdMatch = [regex]::Match($ConfigText, '(?m)^\s*database_id\s*=\s*"([^"]+)"\s*$')
    if (!$NameMatch.Success -or $NameMatch.Groups[1].Value -ne $SourceDatabaseName) { throw "STOP: source config is not the known CI-only template." }
    if (!$MainMatch.Success) { throw "STOP: source config has no single Worker main entry." }
    if (!$DbNameMatch.Success -or $DbNameMatch.Groups[1].Value -ne $SourceDatabaseName) { throw "STOP: source config database name is not the CI placeholder." }
    if (!$IdMatch.Success -or $IdMatch.Groups[1].Value -ne $SourceDatabaseId) { throw "STOP: source config does not contain the CI placeholder UUID." }
    if ([regex]::Matches($ConfigText, '(?m)^\s*\[\[d1_databases\]\]\s*
    if ([regex]::Matches($ConfigText, '(?m)^\s*\[vars\]\s*$').Count -gt 0) { throw "STOP: unexpected vars section in source template." }
    if ($ConfigText -match '(?im)^\s*(routes|route|workers_dev|preview_urls|triggers)\s*=') { throw "STOP: source template contains route, preview URL, or trigger configuration." }

    if (!(Test-Path -LiteralPath $EvidenceDir)) { New-Item -ItemType Directory -Path $EvidenceDir -Force | Out-Null }
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^name\s*=\s*"[^"]+"\s*$', ('name = "' + $WorkerName + '"'), 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^main\s*=\s*"[^"]+"\s*$', ('main = "' + $WorkerMain + '"'), 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^(\s*database_name\s*=\s*)"[^"]+"\s*$', ('$1"' + $DatabaseName + '"'), 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^(\s*database_id\s*=\s*)"[^"]+"\s*$', ('$1"' + $NewDatabaseId + '"'), 1)
    if ($ConfigText -match '(?m)^\s*remote\s*=') { throw "STOP: source template unexpectedly declares a remote flag; remote mode is selected only by the explicit CLI flag." }
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^\s*migrations_dir\s*=.*(?:\r?\n|$)', '')
    $ConfigText += @"

[vars]
ATTEMPT_LEDGER_TEST_MODE = "enabled"
ATTEMPT_LEDGER_TEST_TOKEN = "$Token"
"@
    [IO.File]::WriteAllText($RemoteConfig, $ConfigText, (New-Object System.Text.UTF8Encoding($false)))

    $Report.Add("NEXORA REMOTE D1 CLOUDFLARE PREVIEW PROBE")
    $Report.Add("DATABASE=$DatabaseName")
    $Report.Add("DATABASE_ID=$NewDatabaseId")
    $Report.Add("WORKER_NAME=$WorkerName")
    $Report.Add("WORKER_MAIN=$WorkerMain")
    $Report.Add("WORKER_MODE=cloudflare_remote_preview")
    $Report.Add("WRANGLER_REMOTE_FLAG=passed")
    $Report.Add("D1_BINDING=remote_by_remote_dev_mode")
    $Report.Add("REQUEST_METHOD=GET")
    $Report.Add("REQUEST_COUNT=1")
    $Report.Add("QUERY=SELECT 1 only")
    $Report.Add("MIGRATIONS_APPLIED=false")
    $Report.Add("MIGRATIONS_DIR_CONFIGURED=false")
    $Report.Add("REPOSITORY_METHODS_CALLED=false")
    $Report.Add("DATABASE_WRITES=false")
    $Report.Add("TELEGRAM_CALLS=false")
    $Report.Add("PRODUCTION_DEPLOYMENT=false")
    $Report.Add("TEMPORARY_PREVIEW_UPLOAD=true")

    $Info = & $Npx --yes wrangler@4.171.0 d1 info $DatabaseName --config $RemoteConfig 2>&1
    $InfoCode = $LASTEXITCODE
    $InfoText = $Info -join [Environment]::NewLine
    if ($InfoCode -ne 0 -or $InfoText -notmatch [regex]::Escape($NewDatabaseId)) { throw "STOP: Wrangler did not confirm the exact isolated D1 UUID." }

    $Arguments = @("--yes", "wrangler@4.171.0", "dev", "--remote", "--config", $RemoteConfig, "--ip", "127.0.0.1", "--port", "$Port", "--show-interactive-dev-session=false")
    $Process = Start-Process -FilePath $Npx -ArgumentList $Arguments -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput $Stdout -RedirectStandardError $Stderr

    $Ready = $false
    for ($i = 0; $i -lt 90; $i++) {
        if ($Process.HasExited) { throw "STOP: Wrangler remote preview session exited before readiness." }
        $Listener = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
        if ($Listener.Count -gt 0) { $Ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (!$Ready) { throw "STOP: remote preview proxy did not listen on port $Port within 90 seconds." }

    Add-Type -AssemblyName System.Net.Http
    $Handler = New-Object System.Net.Http.HttpClientHandler
    $Client = New-Object System.Net.Http.HttpClient($Handler)
    $Client.Timeout = [TimeSpan]::FromSeconds(90)
    $Request = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Get, "$BaseUrl/__test/attempt-ledger/health")
    [void]$Request.Headers.TryAddWithoutValidation("Authorization", "Bearer $Token")

    try {
        $HttpResponse = $Client.SendAsync($Request).GetAwaiter().GetResult()
        $Body = $HttpResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        $Report.Add("HTTP_STATUS=$([int]$HttpResponse.StatusCode)")
        $Report.Add("RESPONSE_BODY=$Body")
        $Report.Add("RESPONSE_CONTENT_TYPE=$($HttpResponse.Content.Headers.ContentType)")
        foreach ($HeaderName in @("server", "cf-ray")) {
            if ($HttpResponse.Headers.Contains($HeaderName)) {
                $Report.Add("RESPONSE_HEADER_" + $HeaderName + "=" + [string]::Join(',', $HttpResponse.Headers.GetValues($HeaderName)))
            }
        }
    } catch {
        $Report.Add("HTTP_STATUS=NO_RESPONSE")
        $Report.Add("REQUEST_ERROR=$($_.Exception.GetBaseException().Message)")
    }

    Start-Sleep -Seconds 2
    $CombinedLogs = ""
    if (Test-Path $Stdout) { $CombinedLogs += Get-Content -LiteralPath $Stdout -Raw }
    if (Test-Path $Stderr) { $CombinedLogs += Get-Content -LiteralPath $Stderr -Raw }
    $MarkerSeen = $CombinedLogs -match '\[NEXORA_REMOTE_D1_DISPATCH_PROBE\]'
    $Report.Add("WORKER_DISPATCH_MARKER=" + $(if ($MarkerSeen) { "SEEN" } else { "NOT_SEEN_IN_STREAMED_LOGS" }))
    $Report.Add("WORKER_STDOUT_TAIL:")
    foreach ($Line in (Get-SafeLogTail $Stdout $Token 60)) { $Report.Add($Line) }
    $Report.Add("WORKER_STDERR_TAIL:")
    foreach ($Line in (Get-SafeLogTail $Stderr $Token 60)) { $Report.Add($Line) }

    $Output = $Report -join [Environment]::NewLine
    [IO.File]::WriteAllText($EvidenceFile, $Output, (New-Object System.Text.UTF8Encoding($false)))
    $Hash = (Get-FileHash -LiteralPath $EvidenceFile -Algorithm SHA256).Hash
    $Summary = $Output + [Environment]::NewLine + "EVIDENCE=$EvidenceFile" + [Environment]::NewLine + "SHA256=$Hash"
    Write-Host $Summary
    Set-Clipboard -Value $Summary
    Write-Host "DIAGNOSTICS_COPIED_TO_CLIPBOARD" -ForegroundColor Green
}
catch {
    $Report.Add("PROBE_ERROR=$($_.Exception.GetBaseException().Message)")
    $Output = $Report -join [Environment]::NewLine
    Write-Host $Output
    Set-Clipboard -Value $Output
    Write-Host "DIAGNOSTICS_COPIED_TO_CLIPBOARD" -ForegroundColor Yellow
    throw
}
finally {
    if ($null -ne $HttpResponse) { $HttpResponse.Dispose() }
    if ($null -ne $Client) { $Client.Dispose() }
    if ($null -ne $Process -and !$Process.HasExited) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $Process.Id /T /F 2>&1 | Out-Null
    }
    if (Test-Path -LiteralPath $RemoteConfig) { Remove-Item -LiteralPath $RemoteConfig -Force }
}
).Count -ne 1) { throw "STOP: expected exactly one D1 binding." }
    if ([regex]::Matches($ConfigText, '(?m)^\s*\[\[').Count -ne 1) { throw "STOP: source config contains an unexpected additional binding." }
    if ([regex]::Matches($ConfigText, '(?m)^\s*\[vars\]\s*$').Count -gt 0) { throw "STOP: unexpected vars section in source template." }
    if ($ConfigText -match '(?im)^\s*(routes|route|workers_dev|preview_urls|triggers)\s*=') { throw "STOP: source template contains route, preview URL, or trigger configuration." }

    if (!(Test-Path -LiteralPath $EvidenceDir)) { New-Item -ItemType Directory -Path $EvidenceDir -Force | Out-Null }
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^name\s*=\s*"[^"]+"\s*$', ('name = "' + $WorkerName + '"'), 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^main\s*=\s*"[^"]+"\s*$', ('main = "' + $WorkerMain + '"'), 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^(\s*database_name\s*=\s*)"[^"]+"\s*$', ('$1"' + $DatabaseName + '"'), 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^(\s*database_id\s*=\s*)"[^"]+"\s*$', ('$1"' + $NewDatabaseId + '"'), 1)
    if ($ConfigText -match '(?m)^\s*remote\s*=') { throw "STOP: source template unexpectedly declares a remote flag; remote mode is selected only by the explicit CLI flag." }
    $ConfigText += @"

[vars]
ATTEMPT_LEDGER_TEST_MODE = "enabled"
ATTEMPT_LEDGER_TEST_TOKEN = "$Token"
"@
    [IO.File]::WriteAllText($RemoteConfig, $ConfigText, (New-Object System.Text.UTF8Encoding($false)))

    $Report.Add("NEXORA REMOTE D1 CLOUDFLARE PREVIEW PROBE")
    $Report.Add("DATABASE=$DatabaseName")
    $Report.Add("DATABASE_ID=$NewDatabaseId")
    $Report.Add("WORKER_NAME=$WorkerName")
    $Report.Add("WORKER_MAIN=$WorkerMain")
    $Report.Add("WORKER_MODE=cloudflare_remote_preview")
    $Report.Add("WRANGLER_REMOTE_FLAG=passed")
    $Report.Add("D1_BINDING=remote_by_remote_dev_mode")
    $Report.Add("REQUEST_METHOD=GET")
    $Report.Add("REQUEST_COUNT=1")
    $Report.Add("QUERY=SELECT 1 only")
    $Report.Add("MIGRATIONS_APPLIED=false")
    $Report.Add("REPOSITORY_METHODS_CALLED=false")
    $Report.Add("DATABASE_WRITES=false")
    $Report.Add("TELEGRAM_CALLS=false")
    $Report.Add("PRODUCTION_DEPLOYMENT=false")
    $Report.Add("TEMPORARY_PREVIEW_UPLOAD=true")

    $Info = & $Npx --yes wrangler@4.171.0 d1 info $DatabaseName --config $RemoteConfig 2>&1
    $InfoCode = $LASTEXITCODE
    $InfoText = $Info -join [Environment]::NewLine
    if ($InfoCode -ne 0 -or $InfoText -notmatch [regex]::Escape($NewDatabaseId)) { throw "STOP: Wrangler did not confirm the exact isolated D1 UUID." }

    $Arguments = @("--yes", "wrangler@4.171.0", "dev", "--remote", "--config", $RemoteConfig, "--ip", "127.0.0.1", "--port", "$Port", "--show-interactive-dev-session=false")
    $Process = Start-Process -FilePath $Npx -ArgumentList $Arguments -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput $Stdout -RedirectStandardError $Stderr

    $Ready = $false
    for ($i = 0; $i -lt 90; $i++) {
        if ($Process.HasExited) { throw "STOP: Wrangler remote preview session exited before readiness." }
        $Listener = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
        if ($Listener.Count -gt 0) { $Ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (!$Ready) { throw "STOP: remote preview proxy did not listen on port $Port within 90 seconds." }

    Add-Type -AssemblyName System.Net.Http
    $Handler = New-Object System.Net.Http.HttpClientHandler
    $Client = New-Object System.Net.Http.HttpClient($Handler)
    $Client.Timeout = [TimeSpan]::FromSeconds(90)
    $Request = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Get, "$BaseUrl/__test/attempt-ledger/health")
    [void]$Request.Headers.TryAddWithoutValidation("Authorization", "Bearer $Token")

    try {
        $HttpResponse = $Client.SendAsync($Request).GetAwaiter().GetResult()
        $Body = $HttpResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        $Report.Add("HTTP_STATUS=$([int]$HttpResponse.StatusCode)")
        $Report.Add("RESPONSE_BODY=$Body")
        $Report.Add("RESPONSE_CONTENT_TYPE=$($HttpResponse.Content.Headers.ContentType)")
        foreach ($HeaderName in @("server", "cf-ray")) {
            if ($HttpResponse.Headers.Contains($HeaderName)) {
                $Report.Add("RESPONSE_HEADER_" + $HeaderName + "=" + [string]::Join(',', $HttpResponse.Headers.GetValues($HeaderName)))
            }
        }
    } catch {
        $Report.Add("HTTP_STATUS=NO_RESPONSE")
        $Report.Add("REQUEST_ERROR=$($_.Exception.GetBaseException().Message)")
    }

    Start-Sleep -Seconds 2
    $CombinedLogs = ""
    if (Test-Path $Stdout) { $CombinedLogs += Get-Content -LiteralPath $Stdout -Raw }
    if (Test-Path $Stderr) { $CombinedLogs += Get-Content -LiteralPath $Stderr -Raw }
    $MarkerSeen = $CombinedLogs -match '\[NEXORA_REMOTE_D1_DISPATCH_PROBE\]'
    $Report.Add("WORKER_DISPATCH_MARKER=" + $(if ($MarkerSeen) { "SEEN" } else { "NOT_SEEN_IN_STREAMED_LOGS" }))
    $Report.Add("WORKER_STDOUT_TAIL:")
    foreach ($Line in (Get-SafeLogTail $Stdout $Token 60)) { $Report.Add($Line) }
    $Report.Add("WORKER_STDERR_TAIL:")
    foreach ($Line in (Get-SafeLogTail $Stderr $Token 60)) { $Report.Add($Line) }

    $Output = $Report -join [Environment]::NewLine
    [IO.File]::WriteAllText($EvidenceFile, $Output, (New-Object System.Text.UTF8Encoding($false)))
    $Hash = (Get-FileHash -LiteralPath $EvidenceFile -Algorithm SHA256).Hash
    $Summary = $Output + [Environment]::NewLine + "EVIDENCE=$EvidenceFile" + [Environment]::NewLine + "SHA256=$Hash"
    Write-Host $Summary
    Set-Clipboard -Value $Summary
    Write-Host "DIAGNOSTICS_COPIED_TO_CLIPBOARD" -ForegroundColor Green
}
catch {
    $Report.Add("PROBE_ERROR=$($_.Exception.GetBaseException().Message)")
    $Output = $Report -join [Environment]::NewLine
    Write-Host $Output
    Set-Clipboard -Value $Output
    Write-Host "DIAGNOSTICS_COPIED_TO_CLIPBOARD" -ForegroundColor Yellow
    throw
}
finally {
    if ($null -ne $HttpResponse) { $HttpResponse.Dispose() }
    if ($null -ne $Client) { $Client.Dispose() }
    if ($null -ne $Process -and !$Process.HasExited) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $Process.Id /T /F 2>&1 | Out-Null
    }
    if (Test-Path -LiteralPath $RemoteConfig) { Remove-Item -LiteralPath $RemoteConfig -Force }
}
