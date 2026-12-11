#!/usr/bin/env bash
# Gera os executáveis Windows (x64):
#   dist/ZonasGeograficas3D-Portable-<versão>.exe  (electron-builder, alvo portable)
#   dist/ZonasGeograficas3D-Setup-<versão>.exe     (instalador NSIS, installer/installer.nsi)
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
node scripts/copy-vendor.js
npx electron-builder --win portable --x64
if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == CYGWIN* || "${OS:-}" == "Windows_NT" ]]; then
  MAKENSIS="makensis"; PLUG=""
else
  NSIS=$(ls -d ~/.cache/electron-builder/nsis-3*/nsis-3* | head -1)
  RES=$(ls -d ~/.cache/electron-builder/nsis-resources-*/nsis-resources-* | head -1)
  export NSISDIR="$NSIS"; MAKENSIS="$NSIS/linux/makensis"
  PLUG="-X!addplugindir /x86-unicode $RES/plugins/x86-unicode"
fi
(cd installer && "$MAKENSIS" -V2 "$PLUG" -DVERSION="$VERSION" installer.nsi)
ls -la dist/*.exe
