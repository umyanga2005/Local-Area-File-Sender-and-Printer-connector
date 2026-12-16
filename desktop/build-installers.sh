#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "============================================================"
echo " DragonGroup LocalBridge LAN — Desktop Installer Builder"
echo "============================================================"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js 20+ is required."
  exit 1
fi

echo "[1/3] Installing desktop packager dependencies..."
npm install

echo "[2/3] Building frontend + bundling backend..."
node scripts/prepare-bundle.mjs

OS_NAME="$(uname -s)"
echo "[3/3] Packaging native installers for $OS_NAME..."
if [ "$OS_NAME" = "Darwin" ]; then
  npx electron-builder --mac dmg
else
  npx electron-builder --linux deb AppImage
fi

echo ""
echo "Done! Installers generated inside: $SCRIPT_DIR/release/"
ls -lh "$SCRIPT_DIR/release/" || true
