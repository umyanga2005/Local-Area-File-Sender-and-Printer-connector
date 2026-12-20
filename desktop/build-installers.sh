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
  chmod +x "$SCRIPT_DIR/macos/Fix Mac Damaged Error.command" 2>/dev/null || true
  if [ -z "${CSC_LINK:-}" ]; then
    unset CSC_LINK CSC_KEY_PASSWORD APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID
    export CSC_IDENTITY_AUTO_DISCOVERY=false
  fi
  npx electron-builder --mac dmg --arm64 --x64 --publish never
else
  npx electron-builder --linux deb AppImage --publish never
fi

echo ""
echo "Done! Installers generated inside: $SCRIPT_DIR/release/"
ls -lh "$SCRIPT_DIR/release/" || true
