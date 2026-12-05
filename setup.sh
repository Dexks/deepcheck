#!/usr/bin/env bash
# Prepara tudo o que o DeepCheck precisa no Linux e no macOS.
# Instala o que estiver faltando (Node.js LTS via nvm, pnpm via npm e, no macOS com
# Homebrew, o Docker Desktop), as dependencias, o PostgreSQL (Docker Compose), as
# migracoes, o Chromium do Playwright e a imagem do sandbox.
# Idempotente: pode ser executado quantas vezes quiser; o que ja estiver pronto e pulado.
#
# Uso: bash setup.sh [--start] [--skip-docker] [--skip-browser] [--skip-sandbox]
set -euo pipefail
cd "$(dirname "$0")"

NODE_MAJOR=22
NVM_VERSION=v0.40.3
PNPM_VERSION=$(sed -n 's/.*"packageManager": *"pnpm@\([^"]*\)".*/\1/p' package.json)
PNPM_MAJOR=${PNPM_VERSION%%.*}
OS=$(uname -s)

step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }
ok() { printf '    \033[32mOK:\033[0m %s\n' "$1"; }
note() { printf '    %s\n' "$1"; }
warn() { printf '    \033[33mAviso:\033[0m %s\n' "$1"; }
fail() {
  printf '\n\033[31mERRO:\033[0m %s\n' "$1" >&2
  if [ -n "${2:-}" ]; then printf '\033[33mComo resolver:\033[0m %s\n' "$2" >&2; fi
  printf 'Depois de corrigir, execute bash setup.sh novamente; as etapas ja concluidas serao puladas.\n' >&2
  exit 1
}
# run "descricao" "dica" comando args...
run() {
  local desc=$1 hint=$2
  shift 2
  if ! "$@"; then fail "$desc falhou." "$hint"; fi
}
have() { command -v "$1" >/dev/null 2>&1; }
node_major() {
  if have node; then node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; else echo 0; fi
}
pnpm_version() {
  if have pnpm; then pnpm --version 2>/dev/null | tail -n 1 || true; fi
}
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
load_nvm() {
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    set +eu
    . "$NVM_DIR/nvm.sh"
    set -eu
  fi
}
usage() { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; }

SKIP_DOCKER=0 SKIP_BROWSER=0 SKIP_SANDBOX=0 START=0
for arg in "$@"; do
  case "$arg" in
    --skip-docker) SKIP_DOCKER=1 ;;
    --skip-browser) SKIP_BROWSER=1 ;;
    --skip-sandbox) SKIP_SANDBOX=1 ;;
    --start) START=1 ;;
    -h | --help) usage; exit 0 ;;
    *) fail "Opcao desconhecida: $arg" "Use bash setup.sh --help" ;;
  esac
done

if [ -d "$HOME/.local/bin" ]; then export PATH="$HOME/.local/bin:$PATH"; fi

# Le o .env (sem sobrescrever variaveis ja definidas), como scripts/setup.mjs.
if [ -f .env ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    if [[ $line =~ ^([A-Z_]+)=(.*)$ ]] && [ -z "${!BASH_REMATCH[1]:-}" ]; then
      export "${BASH_REMATCH[1]}=${BASH_REMATCH[2]}"
    fi
  done <.env
fi
DATABASE_URL=${DATABASE_URL:-}
if [ "$SKIP_DOCKER" = 1 ] && [ -z "$DATABASE_URL" ]; then
  fail "--skip-docker exige um PostgreSQL proprio." "Copie .env.example para .env e ajuste DATABASE_URL para o seu PostgreSQL, ou execute sem --skip-docker."
fi
NEED_DOCKER=0
if [ "$SKIP_DOCKER" = 0 ] && { [ -z "$DATABASE_URL" ] || [ "$SKIP_SANDBOX" = 0 ]; }; then NEED_DOCKER=1; fi

# 1. Node.js
step "Node.js $NODE_MAJOR ou superior"
if [ "$(node_major)" -lt "$NODE_MAJOR" ]; then load_nvm; fi
if [ "$(node_major)" -lt "$NODE_MAJOR" ]; then
  if [ "$(node_major)" -gt 0 ]; then warn "Node.js $(node_major) encontrado; e necessario $NODE_MAJOR ou superior."; fi
  if [ ! -s "$NVM_DIR/nvm.sh" ]; then
    have curl || fail "curl nao encontrado (necessario para baixar o nvm)." "Instale o curl (ex.: sudo apt install curl) ou instale o Node.js $NODE_MAJOR+ manualmente: https://nodejs.org/en/download"
    note "Instalando o nvm $NVM_VERSION (gerenciador de versoes do Node, sem sudo)..."
    curl -fsSL "https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSION/install.sh" | bash ||
      fail "Instalacao do nvm falhou." "Verifique a conexao ou instale o Node.js $NODE_MAJOR+ manualmente: https://nodejs.org/en/download"
    load_nvm
  fi
  note "Instalando o Node.js LTS via nvm..."
  set +eu
  nvm install --lts && nvm alias default 'lts/*' >/dev/null
  rc=$?
  set -eu
  if [ "$rc" -ne 0 ] || [ "$(node_major)" -lt "$NODE_MAJOR" ]; then
    fail "Nao foi possivel instalar o Node.js $NODE_MAJOR+." "Instale manualmente: https://nodejs.org/en/download e abra um novo terminal."
  fi
  warn "Node.js instalado via nvm. Abra um novo terminal para usa-lo fora deste script."
fi
ok "Node.js $(node --version)"

# 2. pnpm
step "pnpm $PNPM_MAJOR"
current=$(pnpm_version)
if [ "${current%%.*}" != "$PNPM_MAJOR" ]; then
  if [ -n "$current" ]; then warn "pnpm $current encontrado; o projeto usa pnpm $PNPM_VERSION."; fi
  npm_prefix=$(npm config get prefix)
  if [ -w "$npm_prefix/lib/node_modules" ] || { [ ! -e "$npm_prefix/lib/node_modules" ] && [ -w "$npm_prefix" ]; }; then
    note "Instalando pnpm@$PNPM_VERSION via npm..."
    run "Instalacao do pnpm" "Execute manualmente: npm install -g pnpm@$PNPM_VERSION (outras formas: https://pnpm.io/installation)" \
      npm install -g "pnpm@$PNPM_VERSION"
  else
    note "A pasta global do npm exige sudo; instalando pnpm@$PNPM_VERSION em ~/.local..."
    run "Instalacao do pnpm" "Veja https://pnpm.io/installation" npm install -g --prefix "$HOME/.local" "pnpm@$PNPM_VERSION"
    export PATH="$HOME/.local/bin:$PATH"
    warn "Adicione ~/.local/bin ao PATH: echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.bashrc"
  fi
  hash -r
  current=$(pnpm_version)
  if [ "${current%%.*}" != "$PNPM_MAJOR" ]; then
    fail "pnpm $PNPM_MAJOR nao ficou disponivel (encontrado: '${current:-nenhum}')." "Abra um novo terminal. Se outro pnpm aparecer antes no PATH (which -a pnpm), remova-o."
  fi
fi
ok "pnpm $current"

# 3. Docker
docker_ready() { docker info >/dev/null 2>&1; }
if [ "$NEED_DOCKER" = 1 ]; then
  step "Docker"
  if ! have docker; then
    if [ "$OS" = Darwin ] && have brew; then
      note "Instalando o Docker Desktop via Homebrew..."
      run "Instalacao do Docker Desktop" "Baixe em https://www.docker.com/products/docker-desktop/" brew install --cask docker-desktop
      hash -r
    elif [ "$OS" = Darwin ]; then
      fail "Docker nao encontrado." "Instale o Docker Desktop: https://www.docker.com/products/docker-desktop/ (ou instale o Homebrew, https://brew.sh, e execute o setup novamente)."
    else
      fail "Docker nao encontrado (no Linux a instalacao exige sudo e nao e feita automaticamente)." "Execute: curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker \$USER  e depois saia e entre novamente na sessao. Guia: https://docs.docker.com/engine/install/  (ou use --skip-docker com um PostgreSQL proprio)."
    fi
  fi
  if ! docker_ready; then
    if [ "$OS" = Darwin ]; then
      note "Iniciando o Docker Desktop e aguardando (ate 3 minutos)..."
      open -a Docker >/dev/null 2>&1 || true
      for _ in $(seq 60); do docker_ready && break; sleep 3; done
      docker_ready || fail "O Docker nao respondeu." "Abra o Docker Desktop, aceite os termos na primeira execucao e aguarde 'Engine running'."
    elif docker info 2>&1 | grep -qi 'permission denied'; then
      fail "Sem permissao para acessar o Docker." "Execute: sudo usermod -aG docker \$USER  e depois saia e entre novamente na sessao (ou use: newgrp docker)."
    else
      fail "O servico do Docker nao esta em execucao." "Execute: sudo systemctl start docker  (para iniciar sempre: sudo systemctl enable docker). Com Docker Desktop for Linux, abra o aplicativo."
    fi
  fi
  docker compose version >/dev/null 2>&1 ||
    fail "Docker Compose v2 nao encontrado." "Instale o plugin: https://docs.docker.com/compose/install/linux/"
  ok "Docker em execucao"
fi

# 4. Dependencias
step "Dependencias do projeto"
run "pnpm install" "Verifique a conexao com a internet. Se o erro citar o lockfile, atualize o repositorio (git pull)." \
  pnpm install --frozen-lockfile
ok "Dependencias instaladas"

# 5. PostgreSQL e migracoes
step "PostgreSQL"
if [ -n "$DATABASE_URL" ]; then
  ok "DATABASE_URL definida; usando esse PostgreSQL (o container nao sera iniciado)."
else
  run "Inicializacao do PostgreSQL" "Se a porta 5432 ja estiver em uso por outro PostgreSQL, pare-o, ou use-o definindo DATABASE_URL em .env." \
    docker compose up -d --wait postgres
  ok "PostgreSQL do Docker Compose em execucao"
fi
step "Migracoes do banco"
run "pnpm migrate" "Confirme que o PostgreSQL esta acessivel (docker compose ps) e que DATABASE_URL esta correta." pnpm migrate
ok "Banco atualizado"

# 6. Chromium
if [ "$SKIP_BROWSER" = 1 ]; then
  step "Chromium: pulado (--skip-browser). Configure CHROME_PATH para usar um Chrome instalado."
else
  step "Chromium (crawler AJAX e navegador)"
  run "Instalacao do Chromium" "Tente novamente. No Linux, faltando bibliotecas do sistema, execute: sudo pnpm --filter @deepcheck/server exec playwright install-deps chromium  (ou use --skip-browser e configure CHROME_PATH)." \
    pnpm --filter @deepcheck/server exec playwright install chromium
  ok "Chromium instalado"
fi

# 7. Sandbox
if [ "$NEED_DOCKER" = 1 ] && [ "$SKIP_SANDBOX" = 0 ]; then
  step "Imagem do sandbox (ferramenta Bash)"
  run "Build da imagem deepcheck-sandbox" "Confira se o Docker esta em execucao e com acesso a internet; ou use --skip-sandbox." pnpm sandbox:build
  ok "Imagem deepcheck-sandbox pronta"
else
  step "Sandbox: pulado. A ferramenta Bash ficara indisponivel ate executar 'pnpm sandbox:build'."
fi

printf '\n\033[32mTudo pronto!\033[0m\n'
if [ "$START" = 1 ]; then
  step "Compilando e iniciando em http://127.0.0.1:3001"
  exec node scripts/setup.mjs
fi
echo "Para iniciar: sh start.sh  (abre em http://127.0.0.1:3001)"
