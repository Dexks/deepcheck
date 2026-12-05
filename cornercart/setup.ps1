<#
.SYNOPSIS
  Prepara e inicia o CornerCart (laboratorio vulneravel) no Windows.

.DESCRIPTION
  Instala o Python 3.10+ se faltar (via winget), cria o ambiente virtual em
  cornercart\.venv, instala as dependencias e prepara o banco SQLite.
  Idempotente: pode ser executado quantas vezes quiser; o que ja estiver pronto e pulado.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\cornercart\setup.ps1 -Start
#>
[CmdletBinding()]
param(
  [switch]$Reset,  # Recria o banco com os dados originais (descarta alteracoes feitas nos testes)
  [switch]$Start   # Ao final, inicia o CornerCart em http://127.0.0.1:5000
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$MinMinor = 10  # Python 3.10+

function Write-Step([string]$Message) { Write-Host "`n==> $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "    OK: $Message" -ForegroundColor Green }
function Write-Note([string]$Message) { Write-Host "    $Message" }

function Stop-Setup([string]$Message, [string]$Hint) {
  Write-Host "`nERRO: $Message" -ForegroundColor Red
  if ($Hint) { Write-Host "Como resolver: $Hint" -ForegroundColor Yellow }
  Write-Host "Depois de corrigir, execute .\cornercart\setup.ps1 novamente; as etapas ja concluidas serao puladas."
  exit 1
}

trap { Stop-Setup "Erro inesperado: $_" "Leia a mensagem acima ou siga a instalacao manual em cornercart\README.md." }

function Invoke-Native([string]$Description, [scriptblock]$Block, [string]$Hint) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $global:LASTEXITCODE = 0; & $Block; $code = $LASTEXITCODE }
  catch { $code = 1 }
  finally { $ErrorActionPreference = $old }
  if ($code -ne 0) { Stop-Setup "$Description falhou (codigo $code)." $Hint }
}

function Update-SessionPath {
  $dirs = @(
    [Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';'
    [Environment]::GetEnvironmentVariable('Path', 'User') -split ';'
  )
  $current = $env:Path -split ';'
  foreach ($dir in $dirs) {
    if ($dir -and ($current -notcontains $dir) -and (Test-Path $dir)) { $env:Path = "$env:Path;$dir"; $current += $dir }
  }
}

# Devolve o comando (array) de um Python 3.10+ que realmente executa, ou $null.
# Ignora o atalho da Microsoft Store, que existe como "python" mas nao executa nada.
function Find-Python {
  foreach ($candidate in @(@('py', '-3'), @('python'), @('python3'))) {
    if (-not (Get-Command $candidate[0] -ErrorAction SilentlyContinue)) { continue }
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $args = @($candidate | Select-Object -Skip 1) + @('-c', 'import sys; print(sys.version_info[0], sys.version_info[1])')
      $out = & $candidate[0] @args 2>$null | Select-Object -First 1
    } catch { $out = '' }
    finally { $ErrorActionPreference = $old }
    if ($out -match '^(\d+) (\d+)$' -and [int]$Matches[1] -eq 3 -and [int]$Matches[2] -ge $MinMinor) { return ,$candidate }
  }
  return $null
}

# 1. Python
Write-Step "Python 3.$MinMinor ou superior"
$python = Find-Python
if (-not $python) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Stop-Setup "Python 3.$MinMinor+ nao encontrado e o winget nao esta disponivel." "Instale o Python em https://www.python.org/downloads/ (marque 'Add python.exe to PATH'), feche e reabra o terminal."
  }
  Write-Note "Instalando Python 3.12 via winget..."
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & winget install --exact --id Python.Python.3.12 --silent --accept-source-agreements --accept-package-agreements } finally { $ErrorActionPreference = $old }
  Update-SessionPath
  $python = Find-Python
  if (-not $python) {
    Stop-Setup "O Python foi instalado, mas ainda nao esta disponivel neste terminal." "Feche e reabra o terminal. Se 'python' abrir a Microsoft Store, desative o atalho em Configuracoes > Aplicativos > Aliases de execucao do aplicativo."
  }
}
$pyExe = $python[0]; $pyArgs = @($python | Select-Object -Skip 1)
Write-Ok "$(& $pyExe @pyArgs --version)"

# 2. Ambiente virtual
Write-Step "Ambiente virtual (cornercart\.venv)"
$venvPython = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path $venvPython)) {
  Invoke-Native "Criacao do ambiente virtual" { & $pyExe @pyArgs -m venv .venv } "Apague a pasta cornercart\.venv e tente novamente."
}
Write-Ok "Ambiente virtual pronto"

# 3. Dependencias
Write-Step "Dependencias (requirements.txt)"
Invoke-Native "pip install" { & $venvPython -m pip install --disable-pip-version-check -q -r requirements.txt } "Verifique a conexao com a internet. Se persistir, apague cornercart\.venv e rode o setup de novo."
Write-Ok "Flask instalado"

# 4. Banco
Write-Step "Banco SQLite (cornercart\instance)"
$dbPath = if ($env:CORNERCART_DB) { $env:CORNERCART_DB } else { Join-Path $PSScriptRoot 'instance\cornercart.sqlite3' }
if ($Reset -or -not (Test-Path $dbPath)) {
  Invoke-Native "Criacao do banco" { & $venvPython app.py reset-db } "Leia a mensagem acima. Confira se o CornerCart nao esta aberto em outro terminal."
  Write-Ok "Banco criado com os dados originais"
} else {
  Write-Ok "Banco existente mantido (use -Reset para restaurar o estado inicial)"
}

Write-Host "`nTudo pronto!" -ForegroundColor Green
if ($Start) {
  Write-Step "Iniciando em http://127.0.0.1:5000 (Ctrl+C para parar)"
  & $venvPython app.py
  exit $LASTEXITCODE
}
Write-Host "Para iniciar: .\cornercart\setup.ps1 -Start  (abre em http://127.0.0.1:5000)"
