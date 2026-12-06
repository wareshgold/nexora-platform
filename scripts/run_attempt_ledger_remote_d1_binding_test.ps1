param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9a-fA-F-]{36}$')]
    [string]$ExpectedDatabaseId
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

$DatabaseName = "nexora-attempt-ledger-staging-20261205"
$SourceConfig = Join-Path $Root "wrangler.d1-attempt-ledger-remote-test.toml"
$LocalConfig = Join-Path $Root "wrangler.d1-attempt-ledger-worker-test.local.toml"
$Npx = "C:\NodeJS\npx.cmd"
$Port = 8791
$BaseUrl = "http://127.0.0.1:$Port"
$Token = [guid]::NewGuid().ToString("N")
$Process = $null
$RunStamp = [DateTime]::UtcNow.ToString("yyyyMMddTHHmmssZ")
$EvidenceDir = Join-Path $Root "artifacts\remote-d1-worker-binding"
$Stdout = Join-Path $EvidenceDir "wrangler-$RunStamp.stdout.log"
$Stderr = Join-Path $EvidenceDir "wrangler-$RunStamp.stderr.log"
$EvidenceFile = Join-Path $EvidenceDir "remote-d1-worker-binding-$RunStamp.json"

try {
    if (!(Test-Path -LiteralPath $SourceConfig)) {
        throw "STOP: expected local staging config is missing: $SourceConfig"
    }
    if (!(Test-Path -LiteralPath $Npx)) {
        throw "STOP: expected Node npx.cmd is missing: $Npx"
    }
    if (Test-Path -LiteralPath $LocalConfig) {
        throw "STOP: local test config already exists; inspect it before retrying: $LocalConfig"
    }

    $ConfigText = [IO.File]::ReadAllText($SourceConfig)
    $NameMatch = [regex]::Match($ConfigText, '(?m)^\s*database_name\s*=\s*"([^"]+)"\s*$')
    $IdMatch = [regex]::Match($ConfigText, '(?m)^\s*database_id\s*=\s*"([^"]+)"\s*$')
    if (!$NameMatch.Success -or $NameMatch.Groups[1].Value -ne $DatabaseName) {
        throw "STOP: source config does not target the exact approved staging database name."
    }
    if (!$IdMatch.Success -or $IdMatch.Groups[1].Value -ne $ExpectedDatabaseId) {
        throw "STOP: source config database UUID does not match ExpectedDatabaseId."
    }
    if ([regex]::Matches($ConfigText, '(?m)^\s*\[\[d1_databases\]\]\s*$').Count -ne 1) {
        throw "STOP: expected exactly one D1 binding in the source config."
    }
    if ($ConfigText -match '(?m)^\s*\[vars\]\s*$') {
        throw "STOP: source config already has a [vars] section; refusing ambiguous config rewrite."
    }

    $MainPattern = '(?m)^main\s*=\s*"[^"]+"\s*$'
    if ([regex]::Matches($ConfigText, $MainPattern).Count -ne 1) {
        throw "STOP: expected exactly one Worker main entry in source config."
    }
    $ConfigText = [regex]::Replace(
        $ConfigText,
        $MainPattern,
        'main = "src/diagnostics/attempt-ledger-remote-d1-test-worker.mjs"',
        1
    )

    if ($ConfigText -match '(?m)^\s*remote\s*=') {
        throw "STOP: source D1 binding already declares remote; inspect before continuing."
    }
    $DatabaseIdLine = '(?m)^(\s*database_id\s*=\s*"[^"]+"\s*)$'
    if ([regex]::Matches($ConfigText, $DatabaseIdLine).Count -ne 1) {
        throw "STOP: could not safely locate the single D1 database_id line."
    }
    $ConfigText = [regex]::Replace($ConfigText, $DatabaseIdLine, ('$1' + [Environment]::NewLine + 'remote = true'), 1)

    $ConfigText += @"

[vars]
ATTEMPT_LEDGER_TEST_MODE = "enabled"
ATTEMPT_LEDGER_TEST_TOKEN = "$Token"
"@
    [IO.File]::WriteAllText($LocalConfig, $ConfigText, (New-Object System.Text.UTF8Encoding($false)))

    New-Item -ItemType Directory -Path $EvidenceDir -Force | Out-Null

    Write-Host "=== TARGET IDENTITY PREFLIGHT ===" -ForegroundColor Cyan
    Write-Host "DATABASE=$DatabaseName"
    Write-Host "DATABASE_ID=$ExpectedDatabaseId"
    $Info = & $Npx --yes wrangler@4.171.0 d1 info $DatabaseName --config $LocalConfig 2>&1
    $InfoCode = $LASTEXITCODE
    $InfoText = $Info -join [Environment]::NewLine
    $Info | ForEach-Object { Write-Host "$_" }
    if ($InfoCode -ne 0) { throw "STOP: Wrangler D1 info failed; no repository test was run." }
    if ($InfoText -notmatch [regex]::Escape($ExpectedDatabaseId)) {
        throw "STOP: Wrangler D1 info did not confirm the expected staging UUID; no repository test was run."
    }

    Write-Host ([Environment]::NewLine + "=== START LOCAL WORKER WITH REMOTE D1 BINDING ===") -ForegroundColor Cyan
    $Arguments = @("--yes", "wrangler@4.171.0", "dev", "--config", $LocalConfig, "--ip", "127.0.0.1", "--port", "$Port")
    $Process = Start-Process -FilePath $Npx -ArgumentList $Arguments -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput $Stdout -RedirectStandardError $Stderr

    $Headers = @{ Authorization = "Bearer $Token" }
    $Ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        if ($Process.HasExited) { break }
        try {
            $Health = Invoke-RestMethod -Method Get -Uri "$BaseUrl/__test/attempt-ledger/health" -Headers $Headers -TimeoutSec 2
            if ($Health.ready -eq $true -and $Health.databaseBinding -eq "remote") {
                $Ready = $true
                break
            }
        } catch {
            Start-Sleep -Seconds 1
        }
    }
    if (!$Ready) {
        if (Test-Path $Stdout) { Get-Content $Stdout -Tail 30 | ForEach-Object { Write-Host $_ } }
        if (Test-Path $Stderr) { Get-Content $Stderr -Tail 30 | ForEach-Object { Write-Host $_ } }
        throw "STOP: local Worker did not confirm its remote D1 binding."
    }

    Write-Host ([Environment]::NewLine + "=== REPOSITORY METHODS THROUGH WORKER / REMOTE D1 ===") -ForegroundColor Cyan
    $Report = Invoke-RestMethod -Method Post -Uri "$BaseUrl/__test/attempt-ledger/run" -Headers $Headers -TimeoutSec 90
    $Json = $Report | ConvertTo-Json -Depth 12
    [IO.File]::WriteAllText($EvidenceFile, $Json, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host $Json

    if ($Report.status -ne "PASS") {
        throw "FAIL: remote D1 Worker-binding repository test did not pass."
    }

    $Hash = (Get-FileHash -LiteralPath $EvidenceFile -Algorithm SHA256).Hash
    $Summary = @(
        "NEXORA REMOTE D1 WORKER-BINDING TEST",
        "DATABASE=$DatabaseName",
        "DATABASE_ID=$ExpectedDatabaseId",
        "STATUS=$($Report.status)",
        "CHECKS=$($Report.checks.Count)",
        "EVIDENCE=$EvidenceFile",
        "SHA256=$Hash",
        "TELEGRAM_API_CALLED=false",
        "WORKER_DEPLOYED=false",
        "PRODUCTION_TOUCHED=false"
    ) -join [Environment]::NewLine
    Write-Host ([Environment]::NewLine + $Summary) -ForegroundColor Green
    $Summary | Set-Clipboard
    Write-Host "SUMMARY_COPIED_TO_CLIPBOARD"
}
finally {
    if ($null -ne $Process -and !$Process.HasExited) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $Process.Id /T /F 2>&1 | Out-Null
    }
    if (Test-Path -LiteralPath $LocalConfig) {
        Remove-Item -LiteralPath $LocalConfig -Force
    }
}
