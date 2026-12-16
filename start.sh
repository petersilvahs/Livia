#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${1:-3847}"

echo "Iniciando AI Influencer Studio em http://localhost:${PORT} ..."

# Abre o navegador no macOS após 1s
if command -v open >/dev/null 2>&1; then
  (sleep 1 && open "http://localhost:${PORT}") &
fi

exec python3 "${DIR}/server.py" --port "${PORT}"
