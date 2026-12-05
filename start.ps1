$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
node scripts/setup.mjs
exit $LASTEXITCODE
