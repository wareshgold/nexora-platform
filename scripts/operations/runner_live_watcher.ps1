<#
.SYNOPSIS
  Read-only watcher for the live Runner JSONL file.
.DESCRIPTION
  Polls the file every -IntervalSeconds seconds. When it grows, reads only
  the new bytes, parses new events, resolves signal_id via linkage, and syncs
  to remote D1. Runner is never touched, never slowed.

  Checkpoint file tracks last processed byte offset and file hash.
  INSERT OR IGNORE prevents duplicate inserts.
#>
[CmdletBinding()]
param(
    [string]$Source = 'F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl',
    [int]$IntervalSeconds = 30,
    [int]$MaxRuntimeMinutes = 0,   # 0 = run forever
    [switch]$Once,                  # process one cycle then exit (for testing)
    [string]$CheckpointPath = 'F:\NEXORA\_work\live-watcher-checkpoint.json'
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$env:CLOUDFLARE_ACCOUNT_ID = '8be2c6e89d98e96c264cb51cb1aabaf3'
$env:TEMP = 'F:\NEXORA\_tmp'
$env:TMP  = 'F:\NEXORA\_tmp'

function Info($m) { Write-Host ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $m) -ForegroundColor Cyan }
function Ok($m) { Write-Host ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $m) -ForegroundColor Green }
function Warn($m) { Write-Host ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $m) -ForegroundColor Yellow }
function Err($m) { Write-Host ("[" + (Get-Date -Format 'HH:mm:ss') + "] " + $m) -ForegroundColor Red }

# Load or init checkpoint
function Load-Checkpoint {
    if (Test-Path $CheckpointPath) {
        try {
            $cp = Get-Content $CheckpointPath -Raw | ConvertFrom-Json
            if ($cp.sourcePath -eq $Source) { return $cp }
        } catch { }
    }
    return [PSCustomObject]@{
        sourcePath = $Source
        lastOffset = 0
        lastFileSize = 0
        lastProcessedAt = $null
        totalSignalsSynced = 0
        cyclesRun = 0
    }
}

function Save-Checkpoint($cp) {
    $dirPath = Split-Path $CheckpointPath -Parent
    if (-not (Test-Path $dirPath)) { New-Item -ItemType Directory -Force -Path $dirPath | Out-Null }
    [IO.File]::WriteAllText($CheckpointPath, ($cp | ConvertTo-Json -Depth 5), $utf8)
}

# Read linkage maps from full file (read-only)
function Build-LinkageMaps {
    param([string]$FilePath)
    $orderToSignal = @{}
    $orderToPosition = @{}
    $positionToSignal = @{}
    $fs = [IO.File]::Open($FilePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        $reader = New-Object System.IO.StreamReader($fs, [Text.Encoding]::UTF8)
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
    # Fallback: filled pending-limit orders share the ticket with their position
    foreach ($ord in $orderToSignal.Keys) {
        if (-not $positionToSignal.ContainsKey($ord)) {
            $positionToSignal[$ord] = $orderToSignal[$ord]
        }
    }
    return @{
        orderToSignal = $orderToSignal
        orderToPosition = $orderToPosition
        positionToSignal = $positionToSignal
    }
}

# Read only new bytes from source file
function Read-NewBytes {
    param([string]$FilePath, [long]$FromOffset)
    $fs = [IO.File]::Open($FilePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    try {
        $fs.Seek($FromOffset, [IO.SeekOrigin]::Begin) | Out-Null
        $toRead = $fs.Length - $FromOffset
        if ($toRead -le 0) { return @{ bytes = [byte[]]@(); newOffset = $FromOffset } }
        $buffer = New-Object byte[] $toRead
        $read = $fs.Read($buffer, 0, $toRead)
        $newOffset = $FromOffset + $read
        if ($read -lt $toRead) {
            $buffer = $buffer[0..($read-1)]
        }
        return @{ bytes = $buffer; newOffset = $newOffset }
    } finally { $fs.Close() }
}

# Process one cycle
function Invoke-Cycle {
    $cp = Load-Checkpoint
    if (-not (Test-Path $Source)) { Warn "Source not found"; return }
    $srcFile = Get-Item $Source
    # Runner started a fresh events file (truncated or rotated): read from 0.
    if ($srcFile.Length -lt $cp.lastOffset) {
        Warn ("Source smaller than checkpoint (" + $srcFile.Length + " < " + $cp.lastOffset + "). Resetting offset to 0.")
        $cp.lastOffset = 0
        Save-Checkpoint $cp
    }
    if ($srcFile.Length -le $cp.lastOffset) {
        Info ("No new data. Size: " + $srcFile.Length + " / offset: " + $cp.lastOffset)
        $cp.cyclesRun = [int]$cp.cyclesRun + 1
        Save-Checkpoint $cp
        return
    }
    Info ("File grew from " + $cp.lastOffset + " to " + $srcFile.Length + " (+" + ($srcFile.Length - $cp.lastOffset) + " bytes)")
    
    $readResult = Read-NewBytes -FilePath $Source -FromOffset $cp.lastOffset
    if ($readResult.bytes.Length -eq 0) {
        Info "No complete lines yet"
        return
    }
    
    $text = [System.Text.Encoding]::UTF8.GetString($readResult.bytes)
    $lines = $text -split "`r?`n" | Where-Object { $_.Trim().Length -gt 0 }
    Info ("New lines: " + $lines.Count)
    
    if ($lines.Count -eq 0) {
        $cp.lastOffset = $readResult.newOffset
        Save-Checkpoint $cp
        return
    }
    
    # Build linkage from full file (needed for new events)
    Info "Building linkage maps..."
    $maps = Build-LinkageMaps -FilePath $Source
    
    # Parse new events, resolve signal_id
    $newEvents = [System.Collections.Generic.List[object]]::new()
    $unresolved = 0
    $ignoredTypes = @('CANDIDATE','ORDER_RESULT','PENDING_ORDER_LIFECYCLE','POSITION_LIFECYCLE','TRAIL_UPDATE','TRAILING_EXIT','RISK_FREE_REACHED','RISK_FREE_FINAL_EXIT','TELEGRAM_DEAL_LIFECYCLE')
    
    foreach ($line in $lines) {
        try {
            $evt = $line | ConvertFrom-Json
            if ($ignoredTypes -notcontains $evt.event) { continue }
            
            $sigId = $null
            if ($evt.signal_id) { $sigId = $evt.signal_id }
            elseif ($evt.tracked_order -and $maps.orderToSignal.ContainsKey([string]$evt.tracked_order)) { $sigId = $maps.orderToSignal[[string]$evt.tracked_order] }
            elseif ($evt.order -and $maps.orderToSignal.ContainsKey([string]$evt.order)) { $sigId = $maps.orderToSignal[[string]$evt.order] }
            elseif ($evt.position -and $maps.positionToSignal.ContainsKey([string]$evt.position)) { $sigId = $maps.positionToSignal[[string]$evt.position] }
            elseif ($evt.position_id -and $maps.positionToSignal.ContainsKey([string]$evt.position_id)) { $sigId = $maps.positionToSignal[[string]$evt.position_id] }
            
            if (-not $sigId) { $unresolved++; continue }
            
            $orderTicket = $null
            $posTicket = $null
            try { if ($evt.tracked_order -and [int64]$evt.tracked_order -gt 0) { $orderTicket = [int64]$evt.tracked_order } } catch {}
            try { if (-not $orderTicket -and $evt.order -and [int64]$evt.order -gt 0) { $orderTicket = [int64]$evt.order } } catch {}
            try { if ($evt.position -and [int64]$evt.position -gt 0) { $posTicket = [int64]$evt.position } } catch {}
            try { if (-not $posTicket -and $evt.position_id -and [int64]$evt.position_id -gt 0) { $posTicket = [int64]$evt.position_id } } catch {}
            
            $newEvents.Add([PSCustomObject]@{
                EventType = $evt.event
                SignalId = $sigId
                OrderTicket = $orderTicket
                PositionTicket = $posTicket
                RawJson = $line.Trim()
                Event = $evt
            }) | Out-Null
        } catch { }
    }
    
    Info ("Resolved: " + $newEvents.Count + "  Unresolved: " + $unresolved)
    
    if ($newEvents.Count -eq 0) {
        $cp.lastOffset = $readResult.newOffset
        Save-Checkpoint $cp
        return
    }
    
    # Build SQL
    $now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    $stmts = [System.Collections.Generic.List[string]]::new()
    foreach ($e in $newEvents) {
        $rawJsonSql = $e.RawJson.Replace("'","''")
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $shaBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($e.RawJson))
        $eventSha = ([System.BitConverter]::ToString($shaBytes) -replace '-','').ToLower()
        $sha.Dispose()
        $symbol = if ($e.Event.symbol) { $e.Event.symbol.Replace("'","''") } else { '' }
        $tsUtc = if ($e.Event.ts_utc) { $e.Event.ts_utc.Replace("'","''") } else { '' }
        $sigIdSql = $e.SignalId.Replace("'","''")
        $orderSql = if ($e.OrderTicket) { $e.OrderTicket.ToString() } else { 'NULL' }
        $posSql = if ($e.PositionTicket) { $e.PositionTicket.ToString() } else { 'NULL' }
        $stmt = "INSERT OR IGNORE INTO runner_lifecycle_event_evidence (server_namespace, account_fingerprint, symbol_name, event_type, source_ts_utc, signal_id, order_ticket, position_ticket, event_sha256, raw_event_json, first_seen_at) VALUES ('OtetGroup-MT5', 'sha256:21ced0d97e32f5e8f29b28bc60252c13ee31e25d2b8206960f0c8a442b727d86', '$symbol', '$($e.EventType)', '$tsUtc', '$sigIdSql', $orderSql, $posSql, '$eventSha', '$rawJsonSql', '$now');"
        $stmts.Add($stmt) | Out-Null
    }
    
    $sqlFile = "F:\NEXORA\_work\live-sync-" + (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ') + ".sql"
    [IO.File]::WriteAllText($sqlFile, ($stmts -join "`r`n"), $utf8)
    Info ("SQL: " + $sqlFile + " (" + $stmts.Count + " statements)")
    
    # Execute (--yes prevents npx from waiting on the install prompt)
    $exec = & cmd /c "npx --yes wrangler@4.173.1 d1 execute nexora-ledger-wb-20261206 --remote --file `"$sqlFile`" 2>&1" | Out-String
    $execExit = $LASTEXITCODE
    $execLines = $exec -split "`r?`n"
    $success = $execLines | Where-Object { $_ -match 'rows_written|"success": true' } | Select-Object -First 2
    $success | ForEach-Object { Ok ("  " + $_) }
    if ($execExit -ne 0 -or -not ($exec -match '"success": true')) {
        Err ("D1 execute failed (exit " + $execExit + "). Checkpoint NOT advanced; will retry.")
        $execLines | Where-Object { $_.Trim().Length -gt 0 } | Select-Object -Last 8 | ForEach-Object { Err ("  " + $_) }
        return
    }
    
    $cp.lastOffset = $readResult.newOffset
    $cp.lastFileSize = $srcFile.Length
    $cp.lastProcessedAt = $now
    $cp.totalSignalsSynced = [int]$cp.totalSignalsSynced + ($newEvents | Select-Object -ExpandProperty SignalId -Unique).Count
    $cp.cyclesRun = [int]$cp.cyclesRun + 1
    Save-Checkpoint $cp
    Ok ("Checkpoint saved. Offset: " + $cp.lastOffset)
}

# MAIN LOOP
Info ("WATCHER STARTED")
Info ("Source: $Source")
Info ("Interval: ${IntervalSeconds}s  MaxRuntime: ${MaxRuntimeMinutes}min  Once: $Once")
$startTime = Get-Date
while ($true) {
    try {
        Invoke-Cycle
    } catch {
        Err ("Cycle error: " + $_.Exception.Message)
    }
    if ($Once) { break }
    if ($MaxRuntimeMinutes -gt 0) {
        $elapsed = ((Get-Date) - $startTime).TotalMinutes
        if ($elapsed -ge $MaxRuntimeMinutes) {
            Info "Max runtime reached, exiting"
            break
        }
    }
    Start-Sleep -Seconds $IntervalSeconds
}
Info "WATCHER STOPPED"