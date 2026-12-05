<#
.SYNOPSIS
  Prepara tudo o que o DeepCheck precisa no Windows.

.DESCRIPTION
  Instala o que estiver faltando (Node.js LTS, pnpm e Docker Desktop via winget/npm),
  as dependencias do projeto, o PostgreSQL (Docker Compose), as migracoes,
  o Chromium do Playwright e a imagem do sandbox.
  Idempotente: pode ser executado quantas vezes quiser; o que ja estiver pronto e pulado.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Start
#>
[CmdletBinding()]
param(
  [switch]$SkipDocker,   # Nao usa Docker (exige DATABASE_URL de um PostgreSQL proprio; sem sandbox)
  [switch]$SkipBrowser,  # Nao instala o Chromium do Playwright
  [switch]$SkipSandbox,  # Nao constroi a imagem do sandbox (ferramenta Bash)
  [switch]$Start         # Ao final, compila e inicia a aplicacao
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$NodeMajor = 22
$PnpmVersion = ((Get-Content package.json -Raw | ConvertFrom-Json).packageManager -split '@')[1]
$PnpmMajor = ($PnpmVersion -split '\.')[0]

function Write-Step([string]$Message) { Write-Host "`n==> $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "    OK: $Message" -ForegroundColor Green }
function Write-Note([string]$Message) { Write-Host "    $Message" }
function Write-Warn([string]$Message) { Write-Host "    Aviso: $Message" -ForegroundColor Yellow }

function Stop-Setup([string]$Message, [string]$Hint) {
  Write-Host "`nERRO: $Message" -ForegroundColor Red
  if ($Hint) { Write-Host "Como resolver: $Hint" -ForegroundColor Yellow }
  Write-Host "Depois de corrigir, execute .\setup.ps1 novamente; as etapas ja concluidas serao puladas."
  exit 1
}

trap { Stop-Setup "Erro inesperado: $_" "Leia a mensagem acima. Se persistir, execute o setup novamente ou siga a instalacao manual no README." }

function Test-Command([string]$Name) { [bool](Get-Command $Name -ErrorAction SilentlyContinue) }

# Executa um comando nativo em silencio e diz se terminou com sucesso.
function Test-NativeSuccess([scriptblock]$Block) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $global:LASTEXITCODE = 0; & $Block *> $null; return ($LASTEXITCODE -eq 0) }
  catch { return $false }
  finally { $ErrorActionPreference = $old }
}

# Executa um comando nativo mostrando a saida; em caso de falha, para com uma mensagem amigavel.
function Invoke-Native([string]$Description, [scriptblock]$Block, [string]$Hint) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $global:LASTEXITCODE = 0; & $Block; $code = $LASTEXITCODE }
  catch { $code = 1 }
  finally { $ErrorActionPreference = $old }
  if ($code -ne 0) { Stop-Setup "$Description falhou (codigo $code)." $Hint }
}

# Recarrega o PATH para enxergar programas recem-instalados sem reabrir o terminal.
function Update-SessionPath {
  $candidates = @(
    [Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';'
    [Environment]::GetEnvironmentVariable('Path', 'User') -split ';'
    "$env:APPDATA\npm"
    "$env:ProgramFiles\nodejs"
    "$env:ProgramFiles\Docker\Docker\resources\bin"
  )
  $current = $env:Path -split ';'
  foreach ($dir in $candidates) {
    if ($dir -and ($current -notcontains $dir) -and (Test-Path $dir)) { $env:Path = "$env:Path;$dir"; $current += $dir }
  }
}

function Install-WingetPackage([string]$Id, [string]$Label, [string]$Url) {
  if (-not (Test-Command winget)) {
    Stop-Setup "$Label nao foi encontrado e o winget nao esta disponivel para instala-lo." "Instale $Label manualmente em $Url, feche e reabra o terminal. (Para ter o winget, instale o 'App Installer' pela Microsoft Store.)"
  }
  Write-Note "Instalando $Label via winget (pode pedir permissao de administrador)..."
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & winget install --exact --id $Id --silent --accept-source-agreements --accept-package-agreements }
  finally { $ErrorActionPreference = $old }
  Update-SessionPath
}

function Get-NodeMajor {
  if (-not (Test-Command node)) { return 0 }
  try { $version = & node -p process.versions.node | Select-Object -First 1 } catch { return 0 }
  if ($version -match '^(\d+)\.') { return [int]$Matches[1] }
  return 0
}

function Get-PnpmVersion {
  if (-not (Test-Command pnpm)) { return '' }
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { return [string](& pnpm --version 2>$null | Select-Object -Last 1) }
  catch { return '' }
  finally { $ErrorActionPreference = $old }
}

Update-SessionPath

# Le o .env (sem sobrescrever variaveis ja definidas), como scripts/setup.mjs.
if (Test-Path .env) {
  foreach ($line in Get-Content .env) {
    if ($line -match '^([A-Z_]+)=(.*)$' -and -not [Environment]::GetEnvironmentVariable($Matches[1])) {
      [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2])
    }
  }
}
$databaseUrl = $env:DATABASE_URL
if ($SkipDocker -and -not $databaseUrl) {
  Stop-Setup "-SkipDocker exige um PostgreSQL proprio." "Copie .env.example para .env e ajuste DATABASE_URL para o seu PostgreSQL, ou execute sem -SkipDocker."
}
$needDocker = (-not $SkipDocker) -and ((-not $databaseUrl) -or (-not $SkipSandbox))

# 1. Node.js
Write-Step "Node.js $NodeMajor ou superior"
$major = Get-NodeMajor
if ($major -lt $NodeMajor) {
  if ($major -gt 0) { Write-Warn "Node.js $major encontrado; e necessario $NodeMajor ou superior." }
  Install-WingetPackage 'OpenJS.NodeJS.LTS' 'Node.js LTS' 'https://nodejs.org/en/download'
  if ((Get-NodeMajor) -lt $NodeMajor -and (Test-Command winget)) {
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & winget upgrade --exact --id OpenJS.NodeJS.LTS --silent --accept-source-agreements --accept-package-agreements } finally { $ErrorActionPreference = $old }
    Update-SessionPath
  }
  if ((Get-NodeMajor) -lt $NodeMajor) {
    Stop-Setup "Nao foi possivel obter o Node.js $NodeMajor+." "Instale o Node.js LTS em https://nodejs.org/en/download (ou: winget install -e --id OpenJS.NodeJS.LTS), feche e reabra o terminal."
  }
}
Write-Ok "Node.js $(& node --version)"

# 2. pnpm
Write-Step "pnpm $PnpmMajor"
$pnpm = Get-PnpmVersion
if (($pnpm -split '\.')[0] -ne $PnpmMajor) {
  if ($pnpm) { Write-Warn "pnpm $pnpm encontrado; o projeto usa pnpm $PnpmVersion." }
  Write-Note "Instalando pnpm@$PnpmVersion via npm..."
  Invoke-Native "Instalacao do pnpm" { npm install -g "pnpm@$PnpmVersion" } "Execute manualmente: npm install -g pnpm@$PnpmVersion  (outras formas: https://pnpm.io/installation)"
  Update-SessionPath
  $pnpm = Get-PnpmVersion
  if (($pnpm -split '\.')[0] -ne $PnpmMajor) {
    Stop-Setup "pnpm $PnpmMajor nao ficou disponivel neste terminal (encontrado: '$pnpm')." "Feche e reabra o terminal. Se outro pnpm aparecer antes no PATH (where.exe pnpm), remova-o."
  }
}
Write-Ok "pnpm $pnpm"

# 3. Docker
if ($needDocker) {
  Write-Step "Docker"
  if (-not (Test-Command docker)) {
    Install-WingetPackage 'Docker.DockerDesktop' 'Docker Desktop' 'https://www.docker.com/products/docker-desktop/'
    if (-not (Test-Command docker)) {
      Stop-Setup "O Docker Desktop foi instalado, mas o comando docker ainda nao esta disponivel." "Reinicie o Windows (o Docker Desktop pode exigir o WSL 2), abra o Docker Desktop uma vez e aceite os termos."
    }
  }
  if (-not (Test-NativeSuccess { docker info })) {
    $exe = "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe"
    if (Test-Path $exe) { Write-Note "Iniciando o Docker Desktop..."; Start-Process $exe }
    Write-Note "Aguardando o Docker ficar pronto (ate 3 minutos)..."
    $deadline = (Get-Date).AddMinutes(3)
    while (-not (Test-NativeSuccess { docker info })) {
      if ((Get-Date) -gt $deadline) {
        Stop-Setup "O Docker nao respondeu." "Abra o Docker Desktop, aceite os termos na primeira execucao e aguarde 'Engine running'. Se ele pedir o WSL 2, execute 'wsl --install' como administrador e reinicie."
      }
      Start-Sleep -Seconds 3
    }
  }
  if (-not (Test-NativeSuccess { docker compose version })) {
    Stop-Setup "Docker Compose v2 nao encontrado." "Atualize o Docker Desktop: https://www.docker.com/products/docker-desktop/"
  }
  Write-Ok "Docker em execucao"
}

# 4. Dependencias
Write-Step "Dependencias do projeto"
Invoke-Native "pnpm install" { pnpm install --frozen-lockfile } "Verifique a conexao com a internet. Se o erro citar o lockfile, atualize o repositorio (git pull)."
Write-Ok "Dependencias instaladas"

# 5. PostgreSQL e migracoes
Write-Step "PostgreSQL"
if ($databaseUrl) {
  Write-Ok "DATABASE_URL definida; usando esse PostgreSQL (o container nao sera iniciado)."
} else {
  Invoke-Native "Inicializacao do PostgreSQL" { docker compose up -d --wait postgres } "Se a porta 5432 ja estiver em uso por outro PostgreSQL, pare-o, ou use-o definindo DATABASE_URL em .env."
  Write-Ok "PostgreSQL do Docker Compose em execucao"
}
Write-Step "Migracoes do banco"
Invoke-Native "pnpm migrate" { pnpm migrate } "Confirme que o PostgreSQL esta acessivel (docker compose ps) e que DATABASE_URL esta correta."
Write-Ok "Banco atualizado"

# 6. Chromium
if ($SkipBrowser) {
  Write-Step "Chromium: pulado (-SkipBrowser). Configure CHROME_PATH para usar um Chrome instalado."
} else {
  Write-Step "Chromium (crawler AJAX e navegador)"
  Invoke-Native "Instalacao do Chromium" { pnpm --filter '@deepcheck/server' exec playwright install chromium } "Tente novamente; ou use -SkipBrowser e configure CHROME_PATH com o caminho de um Chrome instalado."
  Write-Ok "Chromium instalado"
}

# 7. Sandbox
if ($needDocker -and -not $SkipSandbox) {
  Write-Step "Imagem do sandbox (ferramenta Bash)"
  Invoke-Native "Build da imagem deepcheck-sandbox" { pnpm sandbox:build } "Confira se o Docker esta em execucao e com acesso a internet; ou use -SkipSandbox."
  Write-Ok "Imagem deepcheck-sandbox pronta"
} else {
  Write-Step "Sandbox: pulado. A ferramenta Bash ficara indisponivel ate executar 'pnpm sandbox:build'."
}

Write-Host "`nTudo pronto!" -ForegroundColor Green
if ($Start) {
  Write-Step "Compilando e iniciando em http://127.0.0.1:3001"
  & node scripts/setup.mjs
  exit $LASTEXITCODE
}
Write-Host "Para iniciar: .\start.ps1  (abre em http://127.0.0.1:3001)"
