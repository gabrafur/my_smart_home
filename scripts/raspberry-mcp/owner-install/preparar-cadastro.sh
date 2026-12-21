#!/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin
base=/var/backups/nr-owner-runtime-2126
test "$(id -u)" = 0
test "$(stat -c '%u:%a' "$base")" = 0:700 || { echo "Runtime privado ausente ou com permissões diferentes."; exit 1; }
work=$(mktemp -d /var/tmp/nr-owner.XXXXXXXX)
trap 'rm -f "$work/cadastro.py"; rmdir "$work"' EXIT
cd "$work"
[[ $# == 1 && $1 == /* && -f $1 ]] || { echo "Informe o caminho absoluto de cadastrar-ha.py."; exit 1; }
install -m 0600 -- "$1" cadastro.py
echo 'f9b615ae80779a90a35bc230bbb112e8651265ebcf9dafa735bae2c830e89f0f  cadastro.py' | sha256sum --check
if test -e /etc/raspberry-nodered-owner/mobile.json; then
  echo 'Já existe um cadastro. Nenhuma alteração.'
  exit 0
fi
while IFS= read -u 3 -r -d '' cfg; do
  py="$(dirname "$cfg")/bin/python3"
  if test -x "$py" && "$py" -IB -c 'import aiohttp' 2>/dev/null; then
    "$py" -IB cadastro.py
    exit 0
  fi
done 3< <(find "$base" -type f -name pyvenv.cfg -print0)
if /usr/bin/python3 -IB -c 'import aiohttp' 2>/dev/null; then
  /usr/bin/python3 -IB cadastro.py
  exit 0
fi
while IFS= read -u 3 -r -d '' pkg; do
  lib=$(dirname "$pkg")
  if /usr/bin/python3 -ISB -c 'import sys; sys.path.append(sys.argv[1]); import aiohttp' "$lib" 2>/dev/null; then
    /usr/bin/python3 -ISB -c 'import runpy, sys; sys.path.append(sys.argv.pop()); runpy.run_path("cadastro.py",run_name="__main__")' "$lib"
    exit 0
  fi
done 3< <(find "$base" -type d -name aiohttp -print0)
echo 'Não encontrei o aiohttp no ambiente protegido. Nenhum token solicitado.'
exit 1
