<#
.SYNOPSIS
  Read-only preflight for the real Runner event file and account identity.

.DESCRIPTION
  Runs two read-only checks and prints one JSON object:

  1. File and JSONL structure, through the canonical parser in
     scripts/reporting/v31_runner_jsonl_relay_core.py. The file is opened
     read-only. No byte is written.
  2. Account fingerprint, through scripts/operations/derive_account_fingerprint.ps1,
     which calls only mt5.initialize() and mt5.account_info().

  It sends no order, changes no position, does not restart the Runner, the
  terminal or any process, and does not touch the Worker, D1 or Telegram.

  The HMAC key is read from NEXORA_ACCOUNT_FINGERPRINT_KEY. If it is unset, the
  script prompts for it with a hidden input. Only the fingerprint is printed.
  The login and the server name are never printed.

.PARAMETER EventFile
  Full path of the Runner JSONL event file.

.PARAMETER ExpectedServerNamespace
  Namespace used by NEXORA, e.g. OtetGroup-MT5. Only a match boolean is reported.

.PARAMETER SkipAccountCheck
  Run only the file and JSONL check. No MT5 call is made.

.EXAMPLE
  .\runner_source_preflight.ps1 -EventFile 'D:\runner\artifacts\forward-test\events.jsonl' -ExpectedServerNamespace 'OtetGroup-MT5'
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$EventFile,
  [string]$ExpectedServerNamespace = '',
  [switch]$SkipAccountCheck
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$inspector = Join-Path $repoRoot 'scripts/operations/runner_source_preflight.py'
$fingerprintScript = Join-Path $repoRoot 'scripts/operations/derive_account_fingerprint.ps1'

function Invoke-JsonScript([string]$FilePath, [string[]]$Arguments) {
  $raw = & $FilePath @Arguments 2>&1 | Out-String
  $exitCode = $LASTEXITCODE
  try {
    return @{ exitCode = $exitCode; value = ($raw | ConvertFrom-Json) }
  } catch {
    return @{ exitCode = $exitCode; value = [pscustomobject]@{ status = 'UNPARSEABLE_OUTPUT' } }
  }
}

$result = [ordered]@{
  report = 'RUNNER_SOURCE_IDENTITY_AND_PREFLIGHT'
  fileCheckedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
  dryRunOnly = $true
  workerRouteEnabled = $false
  d1Writes = 0
  mt5OrdersSent = 0
}

if (-not (Test-Path -LiteralPath $EventFile -PathType Leaf)) {
  $result['file'] = [pscustomobject]@{ status = 'EVENT_FILE_NOT_FOUND' }
  $result | ConvertTo-Json -Depth 8
  exit 2
}

$item = Get-Item -LiteralPath $EventFile
$result['file'] = [pscustomobject]@{
  status = 'PRESENT'
  sizeBytes = $item.Length
  lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
}

$python = $null
foreach ($candidate in @('python', 'py')) {
  $command = Get-Command $candidate -ErrorAction SilentlyContinue
  if ($command) { $python = $command.Source; break }
}
if (-not $python) {
  $result['fileCheck'] = [pscustomobject]@{ status = 'PYTHON_NOT_FOUND' }
} else {
  $check = Invoke-JsonScript $python @($inspector, '--event-file', $EventFile)
  $result['fileCheck'] = $check.value
  if ($check.exitCode -ne 0) {
    $result['status'] = 'FILE_CHECK_FAILED'
    $result | ConvertTo-Json -Depth 8
    exit 1
  }
}

if ($SkipAccountCheck) {
  $result['account'] = [pscustomobject]@{ status = 'SKIPPED' }
} else {
  $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $fingerprintScript)
  if ($ExpectedServerNamespace) { $arguments += @('-ExpectedServerNamespace', $ExpectedServerNamespace) }
  $account = Invoke-JsonScript 'powershell.exe' $arguments
  $result['account'] = $account.value
}

$result['status'] = 'OK'
$result | ConvertTo-Json -Depth 8
