<#
.SYNOPSIS
  Derive the NEXORA account fingerprint on the Runner host, read-only.

.DESCRIPTION
  Calls the existing derivation in scripts/reporting/collect_mt5_history_readonly.py
  with the MT5 account that the open terminal already uses. It prints only the
  fingerprint and two checks. The login and the server name are never printed,
  logged or written to a file. The HMAC key is read from the environment variable
  NEXORA_ACCOUNT_FINGERPRINT_KEY, or from a secure prompt when that is unset.

  The script calls only mt5.initialize() and mt5.account_info(). It sends no
  order, reads no history, and never changes the terminal or the account.

.PARAMETER ExpectedServerNamespace
  Optional. When given, the script reports only whether the terminal server
  matches this namespace. The server name itself is not printed.

.PARAMETER KeyEnvName
  Name of the environment variable that holds the HMAC key.

.PARAMETER NonInteractive
  Fail instead of prompting for the key. Use this in an unattended check.

.EXAMPLE
  .\derive_account_fingerprint.ps1 -ExpectedServerNamespace 'OtetGroup-MT5'
#>
[CmdletBinding()]
param(
  [string]$ExpectedServerNamespace = '',
  [string]$KeyEnvName = 'NEXORA_ACCOUNT_FINGERPRINT_KEY',
  [switch]$NonInteractive
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$collectorDir = Join-Path $repoRoot 'scripts/reporting'
$collector = Join-Path $collectorDir 'collect_mt5_history_readonly.py'

function Write-Result([hashtable]$Value) {
  $Value | ConvertTo-Json -Compress
}

if (-not (Test-Path -LiteralPath $collector)) {
  Write-Result @{ status = 'COLLECTOR_NOT_FOUND'; detail = 'scripts/reporting/collect_mt5_history_readonly.py is missing' }
  exit 2
}

$python = $null
foreach ($candidate in @('python', 'py')) {
  $command = Get-Command $candidate -ErrorAction SilentlyContinue
  if ($command) { $python = $command.Source; break }
}
if (-not $python) {
  Write-Result @{ status = 'PYTHON_NOT_FOUND' }
  exit 2
}

$keyFromPrompt = $null
if (-not [Environment]::GetEnvironmentVariable($KeyEnvName)) {
  if ($NonInteractive) {
    Write-Result @{ status = 'FINGERPRINT_KEY_MISSING'; envName = $KeyEnvName }
    exit 2
  }
  $secure = Read-Host -AsSecureString "Paste $KeyEnvName (input is hidden)"
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $keyFromPrompt = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  [Environment]::SetEnvironmentVariable($KeyEnvName, $keyFromPrompt, 'Process')
}

$helperPath = Join-Path ([IO.Path]::GetTempPath()) ('nexora-fingerprint-' + [Guid]::NewGuid().ToString('n') + '.py')
$helper = @'
import json
import os
import re
import sys

collector_dir = sys.argv[1]
expected_server = sys.argv[2]
key_env_name = sys.argv[3]

sys.path.insert(0, collector_dir)

try:
    from collect_mt5_history_readonly import _resolve_account_fingerprint
except Exception:
    print(json.dumps({"status": "COLLECTOR_IMPORT_FAILED"}))
    sys.exit(2)

try:
    import MetaTrader5 as mt5
except ImportError:
    print(json.dumps({"status": "METATRADER5_PACKAGE_UNAVAILABLE"}))
    sys.exit(2)

class Args:
    account_fingerprint = None
    fingerprint_key_env = key_env_name

initialized = False
try:
    if not mt5.initialize():
        print(json.dumps({"status": "MT5_INITIALIZE_FAILED", "code": str(mt5.last_error()[0])}))
        sys.exit(2)
    initialized = True
    account = mt5.account_info()
    if account is None:
        print(json.dumps({"status": "ACCOUNT_INFO_UNAVAILABLE"}))
        sys.exit(2)
    args = Args()
    args.fingerprint_key_env = key_env_name
    try:
        fingerprint = _resolve_account_fingerprint(account, args)
    except ValueError as exc:
        code = str(exc).upper()
        print(json.dumps({"status": code if code in (
            "INVALID_ACCOUNT_FINGERPRINT", "ACCOUNT_FINGERPRINT_KEY_UNAVAILABLE") else "FINGERPRINT_DERIVATION_FAILED"}))
        sys.exit(2)
    server = getattr(account, "server", None)
    login = getattr(account, "login", None)
    result = {
        "status": "OK",
        "fingerprint": fingerprint,
        "formatValid": bool(re.fullmatch(r"sha256:[a-f0-9]{64}", fingerprint)),
        "loginPrinted": False,
        "terminalConnected": True,
    }
    if expected_server:
        result["serverMatchesExpected"] = (server == expected_server)
    result["accountPresent"] = login is not None
    print(json.dumps(result, separators=(",", ":")))
finally:
    if initialized:
        try:
            mt5.shutdown()
        except Exception:
            pass
'@

Set-Content -LiteralPath $helperPath -Value $helper -Encoding UTF8
try {
  & $python $helperPath $collectorDir $ExpectedServerNamespace $KeyEnvName
  $exitCode = $LASTEXITCODE
}
finally {
  Remove-Item -LiteralPath $helperPath -Force -ErrorAction SilentlyContinue
  if ($null -ne $keyFromPrompt) {
    [Environment]::SetEnvironmentVariable($KeyEnvName, $null, 'Process')
    $keyFromPrompt = $null
  }
}
exit $exitCode
