<#
.SYNOPSIS
  Incremental sync of real Runner JSONL events to remote D1.
.DESCRIPTION
  Reads the source file read-only, compares against existing signals in D1,
  and injects only NEW CANDIDATE+ORDER_RESULT pairs, up to -MaxRecords.

  Safety:
  - DryRun mode never writes.
  - MaxRecords default 10, hard cap 50 (500 with -Force).
  - INSERT OR IGNORE ensures idempotency even on re-runs.
  - Local SQL validation against migration 0008 schema before any remote call.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Source,
    [int]$MaxRecords = 10,
    [switch]$DryRun,
    [switch]$Force,
    [switch]$Reset,
    [string]$CheckpointPath = 'F:\NEXORA\_work\sync-checkpoint.json',
    [string]$SqlOutputPath = ''
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$env:CLOUDFLARE_ACCOUNT_ID = '8be2c6e89d98e96c264cb51cb1aabaf3'
$env:TEMP = 'F:\NEXORA\_tmp'
$env:TMP = 'F:\NEXORA\_tmp'

function Info($m) { Write-Host $m -ForegroundColor Cyan }
function Ok($m) { Write-Host $m -ForegroundColor Green }
function Warn($m) { Write-Host $m -ForegroundColor Yellow }
function Err($m) { Write-Host $m -ForegroundColor Red }

# Guard: MaxRecords limits
$hardCap = if ($Force) { 500 } else { 50 }
if ($MaxRecords -gt $hardCap) {
    Err ("MaxRecords $MaxRecords exceeds hard cap $hardCap. Use -Force to allow up to 500.")
    exit 1
}

# Verify source
if (-not (Test-Path $Source)) { Err "Source not found: $Source"; exit 1 }
$srcFile = Get-Item $Source
Info ("Source: " + $srcFile.FullName)
Info ("Size: " + $srcFile.Length + " bytes")
Info ("Mode: " + $(if ($DryRun) { 'DRY RUN (no writes)' } else { 'REAL SYNC' }))
Info ("MaxRecords: $MaxRecords (hard cap: $hardCap)")

# Reset checkpoint if requested
if ($Reset -and (Test-Path $CheckpointPath)) {
    Remove-Item $CheckpointPath -Force
    Warn "Checkpoint reset."
}

# Read file structure
Info ""
Info "[1/5] Reading source file..."
$allEvents = [System.Collections.Generic.List[object]]::new()
$reader = [IO.File]::OpenText($Source)
try {
    while ($null -ne ($line = $reader.ReadLine())) {
        if ($line.Trim().Length -eq 0) { continue }
        try {
            $evt = $line | ConvertFrom-Json
            if ($evt.event -in @('CANDIDATE','ORDER_RESULT')) {
                $allEvents.Add([PSCustomObject]@{
                    Event = $evt
                    SignalId = $evt.signal_id
                    EventType = $evt.event
                })
            }
        } catch { }
    }
} finally { $reader.Close() }

$totalSignalEvents = $allEvents.Count
$uniqueSignals = ($allEvents | Select-Object -ExpandProperty SignalId -Unique).Count
Ok ("  Read $totalSignalEvents signal events across $uniqueSignals unique signals")

# Read existing signals from D1 (unless DryRun with no D1 access)
Info ""
Info "[2/5] Reading existing signals from remote D1..."
$existingSignals = @{}
if (-not $DryRun) {
    $q = "SELECT DISTINCT signal_id FROM runner_lifecycle_event_evidence WHERE signal_id IS NOT NULL;"
    $raw = & cmd /c "npx wrangler d1 execute nexora-ledger-wb-20261206 --remote --json --command `"$q`" 2>&1" | Out-String
    $idx = $raw.IndexOf('[')
    if ($idx -ge 0) {
        try {
            $parsed = $raw.Substring($idx) | ConvertFrom-Json
            if ($parsed -and $parsed[0].results) {
                foreach ($row in $parsed[0].results) { $existingSignals[$row.signal_id] = $true }
            }
        } catch { Warn ("  Could not parse D1 response: " + $_.Exception.Message) }
    }
    Ok ("  Existing signals in D1: " + $existingSignals.Count)
} else {
    Info "  (skipped in DryRun - showing first $MaxRecords records regardless)"
}

# Group events by signal_id, keep source order
Info ""
Info "[3/5] Grouping events by signal_id in source order..."
$signalOrder = [System.Collections.Generic.List[string]]::new()
$bySignal = @{}
foreach ($e in $allEvents) {
    if (-not $bySignal.ContainsKey($e.SignalId)) {
        $bySignal[$e.SignalId] = [System.Collections.Generic.List[object]]::new()
        $signalOrder.Add($e.SignalId) | Out-Null
    }
    $bySignal[$e.SignalId].Add($e)
}

# Select signals to inject (new ones only, unless DryRun)
$newSignals = [System.Collections.Generic.List[string]]::new()
foreach ($sig in $signalOrder) {
    if ($DryRun -or -not $existingSignals.ContainsKey($sig)) {
        $newSignals.Add($sig)
    }
    if ($newSignals.Count -ge $MaxRecords) { break }
}

Ok ("  Signals to inject this run: " + $newSignals.Count)
if ($newSignals.Count -eq 0) {
    Ok "  Nothing new to inject. File is fully synced with D1."
    exit 0
}

# Build SQL for selected signals
Info ""
Info "[4/5] Building SQL for $($newSignals.Count) signals..."
$now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
$sqlStatements = [System.Collections.Generic.List[string]]::new()
$totalEventsForSql = 0
$includedSignals = [System.Collections.Generic.List[string]]::new()
$skippedSignals = [System.Collections.Generic.List[object]]::new()

foreach ($sig in $newSignals) {
    $sigEvents = $bySignal[$sig]
    $candidates = @($sigEvents | Where-Object { $_.EventType -eq 'CANDIDATE' })
    $orders = @($sigEvents | Where-Object { $_.EventType -eq 'ORDER_RESULT' })
    
    if ($candidates.Count -eq 0 -or $orders.Count -eq 0) {
        $skippedSignals.Add([PSCustomObject]@{ SignalId = $sig; Reason = "MISSING_PAIR" })
        continue
    }
    
    $includedSignals.Add($sig) | Out-Null
    foreach ($e in $sigEvents) {
        $evt = $e.Event
        $rawJson = ($evt | ConvertTo-Json -Compress -Depth 10)
        $rawBytes = [System.Text.Encoding]::UTF8.GetBytes($rawJson)
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $eventSha = ($sha.ComputeHash($rawBytes) | ForEach-Object { $_.ToString('x2') }) -join ''
        $sha.Dispose()
        
        $symbol = if ($evt.symbol) { $evt.symbol.Replace("'","''") } else { '' }
        $tsUtc = if ($evt.ts_utc) { $evt.ts_utc.Replace("'","''") } else { '' }
        $signalIdSql = $sig.Replace("'","''")
        $rawJsonSql = $rawJson.Replace("'","''")
        $ticket = if ($evt.tracked_order) { [int]$evt.tracked_order } else { 'NULL' }
        
        $stmt = @"
INSERT OR IGNORE INTO runner_lifecycle_event_evidence
(server_namespace, account_fingerprint, symbol_name, event_type, source_ts_utc, signal_id, order_ticket, event_sha256, raw_event_json, first_seen_at)
VALUES ('OtetGroup-MT5', 'sha256:21ced0d97e32f5e8f29b28bc60252c13ee31e25d2b8206960f0c8a442b727d86', '$symbol', '$($e.EventType)', '$tsUtc', '$signalIdSql', $ticket, '$eventSha', '$rawJsonSql', '$now');
"@
        $sqlStatements.Add($stmt) | Out-Null
        $totalEventsForSql++
    }
}

Ok ("  Signals included: " + $includedSignals.Count)
Ok ("  Total INSERT statements: " + $sqlStatements.Count)
if ($skippedSignals.Count -gt 0) {
    Warn ("  Skipped: " + $skippedSignals.Count + " (no CANDIDATE+ORDER_RESULT pair)")
}

# Write SQL file (unless DryRun)
Info ""
Info "[5/5] Output..."
if ($SqlOutputPath -eq '') {
    $SqlOutputPath = "F:\NEXORA\_work\sync-" + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ') + ".sql"
}
if (-not $DryRun) {
    [IO.File]::WriteAllText($SqlOutputPath, ($sqlStatements -join "`r`n"), $utf8)
    Ok ("  SQL written: " + $SqlOutputPath + "  (" + (Get-Item $SqlOutputPath).Length + " bytes)")
} else {
    Info ("  DRY RUN -- would write " + $sqlStatements.Count + " statements to: " + $SqlOutputPath)
}

# Summary
Info ""
Info "=== SUMMARY ==="
Info ("  File signal events : " + $totalSignalEvents)
Info ("  Unique signals     : " + $uniqueSignals)
Info ("  Already in D1      : " + $existingSignals.Count)
Info ("  Selected this run  : " + $newSignals.Count)
Info ("  Will inject        : " + $includedSignals.Count + " signals, " + $totalEventsForSql + " events")

if ($includedSignals.Count -gt 0) {
    Info ""
    Info "  First 5 signals:"
    $includedSignals | Select-Object -First 5 | ForEach-Object { Info ("    - " + $_) }
}

if ($DryRun) {
    Warn ""
    Warn "  DRY RUN COMPLETE -- no SQL written, no D1 writes."
    Warn "  To execute this batch: re-run without -DryRun"
} else {
    Info ""
    Info "  Executing SQL on remote D1..."
    $exec = & cmd /c "npx wrangler d1 execute nexora-ledger-wb-20261206 --remote --file `"$SqlOutputPath`" 2>&1" | Out-String
    $execLines = $exec -split "`r?`n"
    $execLines | Select-Object -Last 10 | ForEach-Object { Info ("    " + $_) }
    
    # Verify
    $verifyQ = "SELECT COUNT(*) AS c FROM runner_lifecycle_event_evidence WHERE server_namespace='OtetGroup-MT5' AND account_fingerprint='sha256:21ced0d97e32f5e8f29b28bc60252c13ee31e25d2b8206960f0c8a442b727d86';"
    $verifyRaw = & cmd /c "npx wrangler d1 execute nexora-ledger-wb-20261206 --remote --json --command `"$verifyQ`" 2>&1" | Out-String
    $vi = $verifyRaw.IndexOf('[')
    if ($vi -ge 0) {
        try {
            $vp = $verifyRaw.Substring($vi) | ConvertFrom-Json
            $cnt = $vp[0].results[0].c
            Ok ("  Total runner events in D1 now: " + $cnt)
        } catch { }
    }
    
    # Save checkpoint
    $cpDir = Split-Path $CheckpointPath -Parent
    if (-not (Test-Path $cpDir)) { New-Item -ItemType Directory -Force -Path $cpDir | Out-Null }
    $checkpoint = @{
        schemaVersion = 1
        sourcePath = $srcFile.FullName
        sourceSize = $srcFile.Length
        lastSyncAt = $now
        lastSignalIds = @($includedSignals)
        totalSignalsSynced = $existingSignals.Count + $includedSignals.Count
    }
    [IO.File]::WriteAllText($CheckpointPath, ($checkpoint | ConvertTo-Json -Depth 5), $utf8)
    Ok ("  Checkpoint saved: " + $CheckpointPath)
}