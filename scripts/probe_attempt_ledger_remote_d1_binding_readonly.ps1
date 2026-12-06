param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9a-fA-F-]{36}$')]
    [string]$NewDatabaseId
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

$DatabaseName = "nexora-ledger-wb-20261206"
$SourceDatabaseName = "nexora-attempt-ledger-staging-20261205"
$SourceDatabaseId = "4610ae8b-7ff9-41b4-94f1-0df339cf6a4f"
$SourceConfig = Join-Path $Root "wrangler.d1-attempt-ledger-remote-test.toml"
$LocalConfig = Join-Path $Root "wrangler.d1-attempt-ledger-readonly-probe.local.toml"
$Npx = "C:\NodeJS\npx.cmd"
$Port = 8792
$BaseUrl = "http://127.0.0.1:$Port"
$Token = [guid]::NewGuid().ToString("N")
$Process = $null
$RunStamp = [DateTime]::UtcNow.ToString("yyyyMMddTHHmmssZ")
$EvidenceDir = Join-Path $Root "artifacts\remote-d1-worker-binding"
$Stdout = Join-Path $EvidenceDir "readonly-probe-$RunStamp.stdout.log"
$Stderr = Join-Path $EvidenceDir "readonly-probe-$RunStamp.stderr.log"
$EvidenceFile = Join-Path $EvidenceDir "readonly-probe-$RunStamp.txt"
$Report = New-Object System.Collections.Generic.List[string]

try {
    if (!(Test-Path -LiteralPath $SourceConfig)) { throw "STOP: source Wrangler config is missing." }
    if (!(Test-Path -LiteralPath $Npx)) { throw "STOP: expected Node npx.cmd is missing." }
    if (Test-Path -LiteralPath $LocalConfig) { throw "STOP: temporary config already exists; inspect before retrying." }

    $ConfigText = [IO.File]::ReadAllText($SourceConfig)
    $NameMatch = [regex]::Match($ConfigText, '(?m)^\s*database_name\s*=\s*"([^"]+)"\s*$')
    $IdMatch = [regex]::Match($ConfigText, '(?m)^\s*database_id\s*=\s*"([^"]+)"\s*$')
    if (!$NameMatch.Success -or $NameMatch.Groups[1].Value -ne $SourceDatabaseName) {
        throw "STOP: source config is not the known isolated staging config."
    }
    if (!$IdMatch.Success -or $IdMatch.Groups[1].Value -ne $SourceDatabaseId) {
        throw "STOP: source config UUID does not match the known isolated staging database."
    }
    if ([regex]::Matches($ConfigText, '(?m)^\s*\[\[d1_databases\]\]\s*$').Count -ne 1) {
        throw "STOP: expected exactly one D1 binding."
    }
    if ($ConfigText -match '(?m)^\s*\[vars\]\s*$') { throw "STOP: unexpected [vars] section." }
    if (!(Test-Path -LiteralPath $EvidenceDir)) {
        New-Item -ItemType Directory -Path $EvidenceDir -Force | Out-Null
    }

    $MainPattern = '(?m)^main\s*=\s*"[^"]+"\s*$'
    if ([regex]::Matches($ConfigText, $MainPattern).Count -ne 1) { throw "STOP: expected exactly one Worker main entry." }
    $ConfigText = [regex]::Replace($ConfigText, $MainPattern, 'main = "src/diagnostics/attempt-ledger-remote-d1-test-worker.mjs"', 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^(\s*database_name\s*=\s*)"[^"]+"\s*$', ('$1"' + $DatabaseName + '"'), 1)
    $ConfigText = [regex]::Replace($ConfigText, '(?m)^(\s*database_id\s*=\s*)"[^"]+"\s*$', ('$1"' + $NewDatabaseId + '"'), 1)
    if ($ConfigText -match '(?m)^\s*remote\s*=') { throw "STOP: source binding already declares remote." }
    $DatabaseIdLine = '(?m)^(\s*database_id\s*=\s*"[^"]+"\s*)$'
    $ConfigText = [regex]::Replace($ConfigText, $DatabaseIdLine, ('$1' + [Environment]::NewLine + 'remote = true'), 1)
    $ConfigText += @"

[vars]
ATTEMPT_LEDGER_TEST_MODE = "enabled"
ATTEMPT_LEDGER_TEST_TOKEN = "$Token"
"@
    [IO.File]::WriteAllText($LocalConfig, $ConfigText, (New-Object System.Text.UTF8Encoding($false)))

    $Report.Add("NEXORA REMOTE D1 READ-ONLY WORKER PROBE")
    $Report.Add("DATABASE=$DatabaseName")
    $Report.Add("DATABASE_ID=$NewDatabaseId")
    $Report.Add("WORKER_MODE=local")
    $Report.Add("D1_BINDING=remote")
    $Report.Add("MIGRATIONS_APPLIED=false")
    $Report.Add("REPOSITORY_METHODS_CALLED=false")
    $Report.Add("DATABASE_WRITES=false")

    $Info = & $Npx --yes wrangler@4.171.0 d1 info $DatabaseName --config $LocalConfig 2>&1
    $InfoCode = $LASTEXITCODE
    $InfoText = $Info -join [Environment]::NewLine
    if ($InfoCode -ne 0 -or $InfoText -notmatch [regex]::Escape($NewDatabaseId)) {
        throw "STOP: Wrangler did not confirm the exact isolated D1 UUID."
    }

    $Arguments = @("--yes", "wrangler@4.171.0", "dev", "--config", $LocalConfig, "--ip", "127.0.0.1", "--port", "$Port")
    $Process = Start-Process -FilePath $Npx -ArgumentList $Arguments -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput $Stdout -RedirectStandardError $Stderr

    $ReadyOnLog = $false
    for ($i = 0; $i -lt 30; $i++) {
        if ($Process.HasExited) { throw "STOP: local Worker exited before becoming ready." }
        if (Test-Path $Stdout) {
            $LogText = Get-Content -LiteralPath $Stdout -Raw
            if ($LogText -match 'Ready on http://127\.0\.0\.1:8792') { $ReadyOnLog = $true; break }
        }
        Start-Sleep -Seconds 1
    }
    if (!$ReadyOnLog) { throw "STOP: local Worker did not report ready within 30 seconds." }

    $Headers = @{ Authorization = "Bearer $Token" }
    try {
        $Response = Invoke-WebRequest -UseBasicParsing -Method Get -Uri "$BaseUrl/__test/attempt-ledger/health" -Headers $Headers -TimeoutSec 60
        $Report.Add("HTTP_STATUS=$([int]$Response.StatusCode)")
        $Report.Add("RESPONSE_BODY=$($Response.Content)")
    } catch {
        $HttpResponse = $_.Exception.Response
        if ($null -ne $HttpResponse) {
            $Report.Add("HTTP_STATUS=$([int]$HttpResponse.StatusCode)")
            $Stream = $HttpResponse.GetResponseStream()
            if ($null -ne $Stream) {
                $Reader = New-Object System.IO.StreamReader($Stream)
                try { $Body = $Reader.ReadToEnd() } finally { $Reader.Dispose() }
                $Report.Add("RESPONSE_BODY=$Body")
            }
        } else {
            $Report.Add("HTTP_STATUS=NO_RESPONSE")
            $Report.Add("REQUEST_ERROR=$($_.Exception.Message)")
        }
    }

    if (Test-Path $Stdout) {
        $Report.Add("WORKER_STDOUT_TAIL:")
        $Report.Add((Get-Content -LiteralPath $Stdout -Tail 35 | Out-String))
    }
    if (Test-Path $Stderr) {
        $Report.Add("WORKER_STDERR_TAIL:")
        $Report.Add((Get-Content -LiteralPath $Stderr -Tail 35 | Out-String))
    }

    $Output = $Report -join [Environment]::NewLine
    [IO.File]::WriteAllText($EvidenceFile, $Output, (New-Object System.Text.UTF8Encoding($false)))
    $Hash = (Get-FileHash -LiteralPath $EvidenceFile -Algorithm SHA256).Hash
    $Summary = $Output + [Environment]::NewLine + "EVIDENCE=$EvidenceFile" + [Environment]::NewLine + "SHA256=$Hash"
    Write-Host $Summary
    Set-Clipboard -Value $Summary
    Write-Host "DIAGNOSTICS_COPIED_TO_CLIPBOARD" -ForegroundColor Green
}
catch {
    $Report.Add("PROBE_ERROR=$($_.Exception.Message)")
    $Output = $Report -join [Environment]::NewLine
    Write-Host $Output
    Set-Clipboard -Value $Output
    Write-Host "DIAGNOSTICS_COPIED_TO_CLIPBOARD" -ForegroundColor Yellow
    throw
}
finally {
    if ($null -ne $Process -and !$Process.HasExited) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $Process.Id /T /F 2>&1 | Out-Null
    }
    if (Test-Path -LiteralPath $LocalConfig) {
        Remove-Item -LiteralPath $LocalConfig -Force
    }
}
