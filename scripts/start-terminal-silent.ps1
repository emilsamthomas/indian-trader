$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# Skip if port 3000 is already listening
$listening = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
if ($listening) {
  exit 0
}

$logDir = Join-Path $root 'trader-in'
if (-not (Test-Path $logDir)) {
  New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}
$logOut = Join-Path $logDir 'server-live.out.log'
$logErr = Join-Path $logDir 'server-live.err.log'
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodeExe) { $nodeExe = 'C:\Program Files\nodejs\node.exe' }

Start-Process -FilePath $nodeExe `
  -ArgumentList '--env-file-if-exists=.env', 'server.mjs' `
  -WorkingDirectory $root `
  -RedirectStandardOutput $logOut `
  -RedirectStandardError $logErr `
  -WindowStyle Hidden
