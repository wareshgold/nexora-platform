[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Source,
    [int]$MaxSignals = 5,
    [switch]$DryRun,
    [string[]]$TargetSignals = @(),
    [string[]]$EventTypes = @('CANDIDATE','ORDER_RESULT','PENDING_ORDER_LIFECYCLE','POSITION_LIFECYCLE','TRAIL_UPDATE','TRAILING_EXIT','RISK_FREE_REACHED','RISK_FREE_FINAL_EXIT','TELEGRAM_DEAL_LIFECYCLE')
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$env:CLOUDFLARE_ACCOUNT_ID = '8be2c6e89d98e96c264cb51cb1aabaf3'
$env:TEMP = 'F:\NEXORA\_tmp'
$env:TMP  = 'F:\NEXORA\_tmp'

function Info($m) { Write-Host $m -ForegroundColor Cyan }
function Ok($m) { Write-Host $m -ForegroundColor Green }
function Warn($m) { Write-Host $m -ForegroundColor Yellow }
function Err($m) { Write-Host $m -ForegroundColor Red }

if (-not (Test-Path $Source)) { Err "Source not found: $Source"; exit 1 }
$srcFile = Get-Item $Source
Info ("Source: " + $srcFile.FullName)
Info ("Mode: " + $(if ($DryRun) { 'DRY RUN' } else { 'REAL SYNC' }))

# ===== PASS 1: Build linkage maps =====
Info ""
Info "[1/5] PASS 1 - building linkage maps..."
$orderToSignal = @{}
$positionToSignal = @{}
$orderToPosition = @{}
$reader = [IO.File]::OpenText($Source)
try {
    while ($null -ne ($line = $reader.ReadLine())) {
        if ($line.Trim().Length -eq 0) { continue }
        try {
            $evt = $line | ConvertFrom-Json
            if ($evt.event -eq 'ORDER_RESULT' -and $evt.tracked_order -and $evt.signal_id) {
                $orderToSignal[[string]$evt.tracked_order] = $evt.signal_id
            }
            if ($evt.event -eq 'PENDING_ORDER_LIFECYCLE' -and $evt.order -and $evt.position_id) {
                $orderToPosition[[string]$evt.order] = [string]$evt.position_id
            }
        } catch { }
    }
} finally { $reader.Close() }

foreach ($ord in $orderToPosition.Keys) {
    $pos = $orderToPosition[$ord]
    if ($orderToSignal.ContainsKey($ord)) {
        $positionToSignal[$pos] = $orderToSignal[$ord]
    }
}
Ok ("  order_to_signal   : " + $orderToSignal.Count)
Ok ("  order_to_position : " + $orderToPosition.Count)
Ok ("  position_to_signal: " + $positionToSignal.Count)

# ===== Determine target signals =====
$targetSet = @{}
if ($TargetSignals.Count -gt 0) {
    foreach ($t in $TargetSignals) { $targetSet[$t] = $true }
    Ok ("  targeting " + $TargetSignals.Count + " specific signals")
} else {
    $seen = [System.Collections.Generic.HashSet[string]]::new()
    $reader = [IO.File]::OpenText($Source)
    try {
        while ($null -ne ($line = $reader.ReadLine()) -and $seen.Count -lt $MaxSignals) {
            if ($line.Trim().Length -eq 0) { continue }
            try {
                $evt = $line | ConvertFrom-Json
                if ($evt.signal_id -and -not $seen.Contains($evt.signal_id)) {
                    $seen.Add($evt.signal_id) | Out-Null
                    $targetSet[$evt.signal_id] = $true
                }
            } catch { }
        }
    } finally { $reader.Close() }
    Ok ("  targeting first $MaxSignals signals")
}

# ===== PASS 2: Collect events with linkage =====
Info ""
Info "[2/5] PASS 2 - collecting events with linkage..."
$eventsForSync = [System.Collections.Generic.List[object]]::new()
$eventTypeWhitelist = @{}
foreach ($et in $EventTypes) { $eventTypeWhitelist[$et] = $true }
$unresolvedCount = 0
$skippedTypes = @{}

$reader = [IO.File]::OpenText($Source)
try {
    while ($null -ne ($line = $reader.ReadLine())) {
        if ($line.Trim().Length -eq 0) { continue }
        try {
            $evt = $line | ConvertFrom-Json
            $evtType = $evt.event
            if (-not $eventTypeWhitelist.ContainsKey($evtType)) {
                if (-not $skippedTypes.ContainsKey($evtType)) { $skippedTypes[$evtType] = 0 }
                $skippedTypes[$evtType]++
                continue
            }

            $sigId = $null
            if ($evt.signal_id) { $sigId = $evt.signal_id }
            elseif ($evt.tracked_order -and $orderToSignal.ContainsKey([string]$evt.tracked_order)) { $sigId = $orderToSignal[[string]$evt.tracked_order] }
            elseif ($evt.order -and $orderToSignal.ContainsKey([string]$evt.order)) { $sigId = $orderToSignal[[string]$evt.order] }
            elseif ($evt.position -and $positionToSignal.ContainsKey([string]$evt.position)) { $sigId = $positionToSignal[[string]$evt.position] }
            elseif ($evt.position_id -and $positionToSignal.ContainsKey([string]$evt.position_id)) { $sigId = $positionToSignal[[string]$evt.position_id] }

            if (-not $sigId) { $unresolvedCount++; continue }
            if (-not $targetSet.ContainsKey($sigId)) { continue }

            $orderTicket = $null
            $posTicket = $null
            try { if ($evt.tracked_order -and [int64]$evt.tracked_order -gt 0) { $orderTicket = [int64]$evt.tracked_order } } catch {}
            try { if (-not $orderTicket -and $evt.order -and [int64]$evt.order -gt 0) { $orderTicket = [int64]$evt.order } } catch {}
            try { if ($evt.position -and [int64]$evt.position -gt 0) { $posTicket = [int64]$evt.position } } catch {}
            try { if (-not $posTicket -and $evt.position_id -and [int64]$evt.position_id -gt 0) { $posTicket = [int64]$evt.position_id } } catch {}

            $eventsForSync.Add([PSCustomObject]@{
                EventType = $evtType
                SignalId = $sigId
                OrderTicket = $orderTicket
                PositionTicket = $posTicket
                RawJson = $line.Trim()
                Event = $evt
            }) | Out-Null
        } catch { }
    }
} finally { $reader.Close() }

Ok ("  collected events for sync : " + $eventsForSync.Count)
Ok ("  unresolved (skipped)      : " + $unresolvedCount)

# Group by signal
$bySignal = @{}
foreach ($e in $eventsForSync) {
    if (-not $bySignal.ContainsKey($e.SignalId)) {
        $bySignal[$e.SignalId] = [System.Collections.Generic.List[object]]::new()
    }
    $bySignal[$e.SignalId].Add($e) | Out-Null
}

# ===== Verify targets have full lifecycle =====
Info ""
Info "[3/5] Verifying target signals have full lifecycle..."
$validTargets = @()
$invalidTargets = @()
foreach ($sig in $bySignal.Keys) {
    $types = $bySignal[$sig] | ForEach-Object { $_.EventType } | Select-Object -Unique
    $hasCandidate = $types -contains 'CANDIDATE'
    $hasOrderResult = $types -contains 'ORDER_RESULT'
    $hasTrail = ($types -contains 'TRAIL_UPDATE') -or ($types -contains 'TRAILING_EXIT') -or ($types -contains 'RISK_FREE_REACHED') -or ($types -contains 'RISK_FREE_FINAL_EXIT')
    $eventSummary = ($bySignal[$sig] | Group-Object -Property EventType | ForEach-Object { $_.Name + '=' + $_.Count }) -join ', '
    if ($hasCandidate -and $hasOrderResult -and $hasTrail) {
        $validTargets += $sig
        Ok ("  VALID  : " + $sig + "  ->  " + $eventSummary)
    } else {
        $invalidTargets += $sig
        Warn ("  INCOMPLETE: " + $sig + "  (CAND=$hasCandidate ORD=$hasOrderResult TRAIL=$hasTrail) -> " + $eventSummary)
    }
}

Ok ("  valid targets   : " + $validTargets.Count)
Warn ("  incomplete      : " + $invalidTargets.Count)

if ($validTargets.Count -eq 0) {
    Err "No valid targets - abort"
    exit 1
}

# ===== Build SQL =====
Info ""
Info "[4/5] Building SQL statements for " + $validTargets.Count + " signals..."
$now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
$sqlStatements = [System.Collections.Generic.List[string]]::new()
$totalEvents = 0

foreach ($sigId in $validTargets) {
    foreach ($e in $bySignal[$sigId]) {
        $rawJsonSql = $e.RawJson.Replace("'","''")
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $shaBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($e.RawJson))
        $eventSha = ([System.BitConverter]::ToString($shaBytes) -replace '-','').ToLower()
        $sha.Dispose()

        $symbol = if ($e.Event.symbol) { $e.Event.symbol.Replace("'","''") } else { '' }
        $tsUtc = if ($e.Event.ts_utc) { $e.Event.ts_utc.Replace("'","''") } else { '' }
        $sigIdSql = $sigId.Replace("'","''")
        $orderTicketSql = if ($e.OrderTicket) { $e.OrderTicket.ToString() } else { 'NULL' }
        $posTicketSql = if ($e.PositionTicket) { $e.PositionTicket.ToString() } else { 'NULL' }

        $stmt = "INSERT OR IGNORE INTO runner_lifecycle_event_evidence (server_namespace, account_fingerprint, symbol_name, event_type, source_ts_utc, signal_id, order_ticket, position_ticket, event_sha256, raw_event_json, first_seen_at) VALUES ('OtetGroup-MT5', 'sha256:21ced0d97e32f5e8f29b28bc60252c13ee31e25d2b8206960f0c8a442b727d86', '$symbol', '$($e.EventType)', '$tsUtc', '$sigIdSql', $orderTicketSql, $posTicketSql, '$eventSha', '$rawJsonSql', '$now');"
        $sqlStatements.Add($stmt) | Out-Null
        $totalEvents++
    }
}

Ok ("  total INSERT statements: " + $sqlStatements.Count)

$sqlFile = "F:\NEXORA\_work\lifecycle-sync-" + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ') + ".sql"
[IO.File]::WriteAllText($sqlFile, ($sqlStatements -join "`r`n"), $utf8)
Ok ("  SQL written: " + $sqlFile)

Info ""
Info "[5/5] " + $(if ($DryRun) { 'DRY RUN - not executing' } else { 'Executing on remote D1...' })

if (-not $DryRun) {
    $exec = & cmd /c "npx wrangler d1 execute nexora-ledger-wb-20261206 --remote --file `"$sqlFile`" 2>&1" | Out-String
    ($exec -split "`r?`n" | Select-Object -Last 8) | ForEach-Object { Info ("  " + $_) }
    Start-Sleep -Seconds 2
    $q = "SELECT COUNT(*) AS c FROM runner_lifecycle_event_evidence WHERE signal_id IN ('" + ($validTargets -join "','") + "');"
    $tmp = Join-Path $env:TEMP 'v2.json'
    & cmd /c "npx wrangler d1 execute nexora-ledger-wb-20261206 --remote --json --command `"$q`" > `"$tmp`" 2>&1" | Out-Null
    $raw = Get-Content $tmp -Raw -EA SilentlyContinue
    Remove-Item $tmp -Force -EA SilentlyContinue
    $idx = $raw.IndexOf('[')
    if ($idx -ge 0) {
        try {
            $p = $raw.Substring($idx) | ConvertFrom-Json
            Ok ("  events for target signals in D1: " + $p[0].results[0].c)
        } catch { }
    }
}

Info ""
Info "=== SUMMARY ==="
Info ("  valid targets        : " + $validTargets.Count)
Info ("  total events to sync : " + $totalEvents)
Info ("  SQL file             : " + $sqlFile)
Info ""
Info "  Valid signals:"
$validTargets | ForEach-Object { Info ("    - " + $_) }