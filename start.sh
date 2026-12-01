#!/usr/bin/env bash
set -Eeuo pipefail

cd "$(dirname -- "${BASH_SOURCE[0]}")"
export PATH="$PWD/.venv/bin:$PATH"
export PORT="${PORT:-10000}"

for executable in node yt-dlp edge-tts ffmpeg; do
  command -v "$executable" >/dev/null 2>&1 || {
    echo "ERREUR: exécutable obligatoire introuvable au démarrage: $executable" >&2
    exit 1
  }
done

printf 'MARCO-XMD start: Node %s; yt-dlp %s; port %s\n' \
  "$(node --version)" "$(yt-dlp --version)" "$PORT"
exec node backend/index.js
