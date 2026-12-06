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
$LocalConfig = Join-Path $Root "wrangler.d1-attempt-ledger-dispatch-probe.local.toml"
$Npx = "C:\NodeJS\npx.cmd"
$Port = 8792
$BaseUrl = "http://127.0.0.1:$Port"
$WorkerMain = "src/diagnostics/attempt-ledger-remote-d1-dispatch-probe-worker.mjs"
$Token = [guid]::NewGuid().ToString("N")
$Process = $null
$Client = $null
$HttpResponse = $null
$RunStamp = [DateTime]::UtcNow.ToString("yyyyMMddTHHmmssZ")
$EvidenceDir = Join-Path $Root "artifacts\remote-d1-worker-binding"
$Stdout = Join-Path $EvidenceDir "dispatch-probe-$RunStamp.stdout.log"
$Stderr = Join-Path $EvidenceDir "dispatch-probe-$RunStamp.stderr.log"
$EvidenceFile = Join-Path $EvidenceDir "dispatch-probe-$RunStamp.txt"
$Report = New-Object System.Collections.Generic.List[string]

function Get-SafeLogTail([string]$Path, [string]$Secret, [int]$Count = 50) {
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
    if (Test-Path -LiteralPath $LocalConfig) { throw "STOP: temporary config already exists; inspect before retrying." }

    $Listener = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if ($Listener.Count -gt 0) { throw "STOP: port $Port is already listening; no process was terminated." }

    $ConfigText = [IO.File]::ReadAllText($SourceConfig)
    $NameMatch = [regex]::Match($ConfigText, '(?m)^\s*database_name\s*=\s*"([^"]+)"\s*$')
    $IdMatch = [regex]::Match($ConfigText, '(?m)^\s*database_id\s*=\s*"([^"]+)"\s*$')
    if (!$NameMatch.Success -or $NameMatch.Groups[1].Value -ne $SourceDatabaseName) { throw "STOP: source config is not the known CI-only template." }
    if (!$IdMatch.Success -or $IdMatch.Groups[1].Value -ne $SourceDatabaseId) { throw "STOP: source config does not contain the CI placeholder UUID." }
    if ([regex]::Matches($ConfigText, '(?m)^\s*\[\[d1_databases\]\]\s*$').Count -ne 1) { throw "STOP: expected exactly one D1 binding." }
    if ($ConfigText -match '(?m)^\s*\[vars\]\s*$') { throw "STOP: unexpected vars section in source template." }

    if (!(Test-Path -LiteralPath $EvidenceDir)) { New-Item -ItemType Directory -Path $EvidenceDir -Force | Out-Null }
    $MainPattern = '(?m)^main\s*=\s*"[^"]+"\s*$'
    if ([regex]::Matches($ConfigText, $MainPattern).Count -ne 1) { throw "STOP: expected exactly one Worker main entry." }
    $ConfigText = [regex]::Replace($ConfigText, $MainPattern, ('main = "' + $WorkerMain + '"'), 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^(\s*database_name\s*=\s*)"[^"]+"\s*$', ('$1"' + $DatabaseName + '"'), 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^(\s*database_id\s*=\s*)"[^"]+"\s*$', ('$1"' + $NewDatabaseId + '"'), 1)
    if ($ConfigText -match '(?m)^\s*remote\s*=') { throw "STOP: source template already declares remote." }
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^(\s*database_id\s*=\s*"[^"]+"\s*)$', ('$1' + [Environment]::NewLine + 'remote = true'), 1)
    $ConfigText += @"

[vars]
ATTEMPT_LEDGER_TEST_MODE = "enabled"
ATTEMPT_LEDGER_TEST_TOKEN = "$Token"
"@
    [IO.File]::WriteAllText($LocalConfig, $ConfigText, (New-Object System.Text.UTF8Encoding($false)))

    $Report.Add("NEXORA REMOTE D1 WORKER DISPATCH-BOUNDARY PROBE")
    $Report.Add("DATABASE=$DatabaseName")
    $Report.Add("DATABASE_ID=$NewDatabaseId")
    $Report.Add("WORKER_MAIN=$WorkerMain")
    $Report.Add("WORKER_MODE=local")
    $Report.Add("D1_BINDING=remote")
    $Report.Add("REQUEST_METHOD=GET")
    $Report.Add("REQUEST_COUNT=1")
    $Report.Add("QUERY=SELECT 1 only")
    $Report.Add("MIGRATIONS_APPLIED=false")
    $Report.Add("REPOSITORY_METHODS_CALLED=false")
    $Report.Add("DATABASE_WRITES=false")
    $Report.Add("DEPLOYMENT=false")

    $Info = & $Npx --yes wrangler@4.171.0 d1 info $DatabaseName --config $LocalConfig 2>&1
    $InfoCode = $LASTEXITCODE
    $InfoText = $Info -join [Environment]::NewLine
    if ($InfoCode -ne 0 -or $InfoText -notmatch [regex]::Escape($NewDatabaseId)) { throw "STOP: Wrangler did not confirm the exact isolated D1 UUID." }

    $Arguments = @("--yes", "wrangler@4.171.0", "dev", "--config", $LocalConfig, "--ip", "127.0.0.1", "--port", "$Port")
    $Process = Start-Process -FilePath $Npx -ArgumentList $Arguments -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput $Stdout -RedirectStandardError $Stderr

    $Ready = $false
    for ($i = 0; $i -lt 45; $i++) {
        if ($Process.HasExited) { throw "STOP: local Worker exited before readiness." }
        if (Test-Path $Stdout) {
            $LogText = Get-Content -LiteralPath $Stdout -Raw
            if ($LogText -match 'Ready on http://127\.0\.0\.1:8792') { $Ready = $true; break }
        }
        Start-Sleep -Seconds 1
    }
    if (!$Ready) { throw "STOP: local Worker did not report ready within 45 seconds." }

    Add-Type -AssemblyName System.Net.Http
    $Handler = New-Object System.Net.Http.HttpClientHandler
    $Client = New-Object System.Net.Http.HttpClient($Handler)
    $Client.Timeout = [TimeSpan]::FromSeconds(70)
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

    $CombinedLogs = ""
    if (Test-Path $Stdout) { $CombinedLogs += Get-Content -LiteralPath $Stdout -Raw }
    if (Test-Path $Stderr) { $CombinedLogs += Get-Content -LiteralPath $Stderr -Raw }
    $MarkerSeen = $CombinedLogs -match '\[NEXORA_REMOTE_D1_DISPATCH_PROBE\]'
    $Report.Add("WORKER_DISPATCH_MARKER=" + $(if ($MarkerSeen) { "SEEN" } else { "NOT_SEEN" }))
    $Report.Add("WORKER_STDOUT_TAIL:")
    foreach ($Line in (Get-SafeLogTail $Stdout $Token 50)) { $Report.Add($Line) }
    $Report.Add("WORKER_STDERR_TAIL:")
    foreach ($Line in (Get-SafeLogTail $Stderr $Token 50)) { $Report.Add($Line) }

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
    if (Test-Path -LiteralPath $LocalConfig) { Remove-Item -LiteralPath $LocalConfig -Force }
}
