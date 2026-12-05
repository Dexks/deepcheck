#!/usr/bin/env bash
# Prepara e inicia o CornerCart (laboratorio vulneravel) no Linux/macOS.
# Cria o ambiente virtual em cornercart/.venv, instala as dependencias e prepara o banco SQLite.
# Idempotente: o que ja estiver pronto e pulado.
# Uso: bash cornercart/setup.sh [--start] [--reset]
#   --start  inicia o CornerCart em http://127.0.0.1:5000 ao final
#   --reset  recria o banco com os dados originais
set -eu
cd "$(dirname "$0")"

MIN_MINOR=10

step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }
ok() { printf '    \033[32mOK:\033[0m %s\n' "$1"; }
fail() {
  printf '\n\033[31mERRO: %s\033[0m\n' "$1"
  if [ -n "${2:-}" ]; then printf '\033[33mComo resolver: %s\033[0m\n' "$2"; fi
  echo "Depois de corrigir, execute bash cornercart/setup.sh novamente; as etapas ja concluidas serao puladas."
  exit 1
}
run() {
  desc=$1 hint=$2
  shift 2
  "$@" || fail "$desc falhou (codigo $?)." "$hint"
}
usage() { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; }

START=0 RESET=0
for arg in "$@"; do
  case "$arg" in
    --start) START=1 ;;
    --reset) RESET=1 ;;
    -h | --help) usage; exit 0 ;;
    *) fail "Opcao desconhecida: $arg" "Use bash cornercart/setup.sh --help" ;;
  esac
done

# 1. Python
step "Python 3.$MIN_MINOR ou superior"
PYTHON=
for candidate in python3 python; do
  if command -v "$candidate" >/dev/null 2>&1 &&
    "$candidate" -c "import sys; sys.exit(0 if sys.version_info >= (3, $MIN_MINOR) else 1)" 2>/dev/null; then
    PYTHON=$candidate
    break
  fi
done
if [ -z "$PYTHON" ]; then
  if [ "$(uname -s)" = Darwin ]; then
    fail "Python 3.$MIN_MINOR+ nao encontrado." "Execute: brew install python  (ou baixe em https://www.python.org/downloads/)"
  fi
  fail "Python 3.$MIN_MINOR+ nao encontrado." "Execute: sudo apt install -y python3 python3-venv  (ou o gerenciador da sua distribuicao)"
fi
ok "$("$PYTHON" --version)"

# 2. Ambiente virtual
step "Ambiente virtual (cornercart/.venv)"
venv_python() { if [ -x .venv/bin/python ]; then echo .venv/bin/python; elif [ -f .venv/Scripts/python.exe ]; then echo .venv/Scripts/python.exe; fi; }
if [ -z "$(venv_python)" ]; then
  rm -rf .venv
  run "Criacao do ambiente virtual" "No Debian/Ubuntu execute: sudo apt install -y python3-venv" "$PYTHON" -m venv .venv
fi
VENV_PY=$(venv_python)
[ -n "$VENV_PY" ] || fail "O ambiente virtual foi criado sem o Python." "Apague cornercart/.venv e rode o setup de novo."
ok "Ambiente virtual pronto"

# 3. Dependencias
step "Dependencias (requirements.txt)"
run "pip install" "Verifique a conexao com a internet. Se persistir, apague cornercart/.venv e rode o setup de novo." \
  "$VENV_PY" -m pip install --disable-pip-version-check -q -r requirements.txt
ok "Flask instalado"

# 4. Banco
step "Banco SQLite (cornercart/instance)"
DB_PATH=${CORNERCART_DB:-instance/cornercart.sqlite3}
if [ "$RESET" = 1 ] || [ ! -f "$DB_PATH" ]; then
  run "Criacao do banco" "Leia a mensagem acima. Confira se o CornerCart nao esta aberto em outro terminal." "$VENV_PY" app.py reset-db
  ok "Banco criado com os dados originais"
else
  ok "Banco existente mantido (use --reset para restaurar o estado inicial)"
fi

printf '\n\033[32mTudo pronto!\033[0m\n'
if [ "$START" = 1 ]; then
  step "Iniciando em http://127.0.0.1:5000 (Ctrl+C para parar)"
  exec "$VENV_PY" app.py
fi
echo "Para iniciar: bash cornercart/setup.sh --start  (abre em http://127.0.0.1:5000)"
