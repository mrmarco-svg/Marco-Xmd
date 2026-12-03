#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

readonly EXPECTED_NODE_VERSION="22.23.5"
readonly EXPECTED_NPM_VERSION="10.9.9"
readonly EXPECTED_PYTHON_VERSION="3.11.2"
readonly EXPECTED_PYTHON_DEBIAN_VERSION="3.11.2-6+deb12u9"
readonly EXPECTED_FFMPEG_DEBIAN_VERSION="7:5.1.9-0+deb12u1"
readonly EXPECTED_MEDIAPIPE_VERSION="1.2.3"
readonly EXPECTED_SELFIE_MODEL_SHA256="191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b"

fail() {
  echo "ERREUR: $*" >&2
  exit 1
}

assert_version() {
  local name="$1" expected="$2" actual="$3"
  [[ "$actual" == "$expected" ]] || fail "$name attendu $expected, obtenu $actual"
}

echo "== MARCO-XMD : build reproductible =="
assert_version "Node.js" "$EXPECTED_NODE_VERSION" "$(node --version | sed 's/^v//')"
assert_version "npm" "$EXPECTED_NPM_VERSION" "$(npm --version)"
assert_version "Python" "$EXPECTED_PYTHON_VERSION" "$(python3.11 --version | awk '{print $2}')"
assert_version "Paquet Debian Python 3.11" "$EXPECTED_PYTHON_DEBIAN_VERSION" "$(dpkg-query -W -f='${Version}' python3.11)"
assert_version ".node-version" "$EXPECTED_NODE_VERSION" "$(tr -d '\r\n' < .node-version)"
assert_version "engine Node package.json" "$EXPECTED_NODE_VERSION" "$(node -p 'require("./package.json").engines.node')"
assert_version "packageManager package.json" "npm@$EXPECTED_NPM_VERSION" "$(node -p 'require("./package.json").packageManager')"
assert_version "MediaPipe SDK package.json" "$EXPECTED_MEDIAPIPE_VERSION" "$(node -p 'require("./package.json").dependencies["@mediapipe/tasks-vision"]')"

[[ -f package-lock.json ]] || fail "package-lock.json absent"
[[ -f requirements.lock.txt ]] || fail "requirements.lock.txt absent"
[[ -s frontend/public/tools/remove-bg/models/selfie_segmenter.tflite ]] || fail "modèle MediaPipe Selfie Segmenter absent"
assert_version "SHA-256 modèle Selfie Segmenter" "$EXPECTED_SELFIE_MODEL_SHA256" "$(sha256sum frontend/public/tools/remove-bg/models/selfie_segmenter.tflite | awk '{print $1}')"
grep -q '^edge-tts==7\.4\.2 ' requirements.lock.txt || fail "edge-tts absent ou version inattendue dans requirements.lock.txt"
grep -q '^yt-dlp==2026\.11\.23 ' requirements.lock.txt || fail "yt-dlp absent ou version inattendue dans requirements.lock.txt"

# Toute ancienne copie locale court-circuiterait le binaire Python verrouillé.
[[ ! -e bin/yt-dlp ]] || fail "bin/yt-dlp obsolète détecté; retirez-le du contexte de build"

npm ci --omit=dev
assert_version "MediaPipe SDK installé" "$EXPECTED_MEDIAPIPE_VERSION" "$(node -p 'require("./node_modules/@mediapipe/tasks-vision/package.json").version')"
[[ -s node_modules/@mediapipe/tasks-vision/vision_bundle.mjs ]] || fail "bundle MediaPipe Web absent"
[[ -s node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm ]] || fail "WASM MediaPipe absent"

python3.11 -m venv .venv
.venv/bin/python -m pip install --disable-pip-version-check --no-cache-dir --require-hashes -r requirements.lock.txt
export PATH="$ROOT_DIR/.venv/bin:$PATH"

# Ces outils sont effectivement appelés par les modules téléchargements/TTS.
for executable in yt-dlp edge-tts ffmpeg; do
  command -v "$executable" >/dev/null 2>&1 || fail "exécutable obligatoire introuvable: $executable"
done

yt_dlp_version="$(yt-dlp --version)"
[[ "$yt_dlp_version" == "2026.11.23" ]] || fail "yt-dlp verrouillé attendu 2026.11.23, obtenu $yt_dlp_version"
yt-dlp --js-runtimes node --version >/dev/null
python3.11 -c 'import edge_tts; assert edge_tts.__version__ == "7.4.2", edge_tts.__version__'
ffmpeg_debian_version="$(dpkg-query -W -f='${Version}' ffmpeg)"
assert_version "Paquet Debian ffmpeg" "$EXPECTED_FFMPEG_DEBIAN_VERSION" "$ffmpeg_debian_version"

# Vérifie la disponibilité des CLI sans appeler de fournisseur externe.
edge-tts --help >/dev/null
ffmpeg -version 2>&1 | sed -n '1p'

printf '\nVérifications réussies :\n'
printf '  Node.js %s\n' "$(node --version | sed 's/^v//')"
printf '  npm %s\n' "$(npm --version)"
printf '  Python %s (package Debian %s)\n' "$(python3.11 --version | awk '{print $2}')" "$(dpkg-query -W -f='${Version}' python3.11)"
printf '  yt-dlp %s (%s)\n' "$yt_dlp_version" "$(command -v yt-dlp)"
printf '  edge-tts %s (%s)\n' "$(.venv/bin/python -c 'import edge_tts; print(edge_tts.__version__)')" "$(command -v edge-tts)"
printf '  ffmpeg package %s (%s)\n' "$ffmpeg_debian_version" "$(command -v ffmpeg)"
