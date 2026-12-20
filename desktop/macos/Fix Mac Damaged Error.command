#!/usr/bin/env bash
set -euo pipefail

APP_NAME="DragonGroup LocalBridge LAN.app"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DMG_APP="$SCRIPT_DIR/$APP_NAME"
TARGET_APP="/Applications/$APP_NAME"

echo "================================================================"
echo "  DragonGroup LocalBridge LAN — macOS Install & Gatekeeper Fix"
echo "================================================================"
echo ""

get_bundle_version() {
  local bundle="$1"
  if [ -f "$bundle/Contents/Info.plist" ]; then
    defaults read "$bundle/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null || echo ""
  else
    echo ""
  fi
}

install_from_dmg() {
  echo "Installing $APP_NAME into /Applications..."
  osascript -e 'tell application "DragonGroup LocalBridge LAN" to quit' >/dev/null 2>&1 || true
  sleep 1

  if [ -w "/Applications" ]; then
    rm -rf "$TARGET_APP"
    ditto "$DMG_APP" "$TARGET_APP"
  else
    echo "Administrator password required to copy into /Applications:"
    sudo rm -rf "$TARGET_APP"
    sudo ditto "$DMG_APP" "$TARGET_APP"
  fi
}

if [ ! -d "$TARGET_APP" ]; then
  if [ -d "$DMG_APP" ]; then
    install_from_dmg
  else
    echo "ERROR: Could not find '$APP_NAME' in /Applications or next to this script."
    echo "Please drag '$APP_NAME' into Applications first, then run this script again."
    read -r -p "Press Enter to close..."
    exit 1
  fi
elif [ -d "$DMG_APP" ]; then
  DMG_VER="$(get_bundle_version "$DMG_APP")"
  APP_VER="$(get_bundle_version "$TARGET_APP")"
  if [ -n "$DMG_VER" ] && [ "$DMG_VER" != "$APP_VER" ]; then
    echo "Updating installed version (${APP_VER:-unknown}) -> (${DMG_VER})..."
    install_from_dmg
  else
    echo "Found installed app at $TARGET_APP (version ${APP_VER:-current})."
  fi
fi

echo ""
echo "[1/3] Removing macOS download quarantine attribute..."
if ! xattr -cr "$TARGET_APP" 2>/dev/null; then
  echo "Administrator password required to clear quarantine flags:"
  sudo xattr -cr "$TARGET_APP"
fi

echo "[2/3] Verifying macOS code signature..."
if codesign --verify --deep --strict "$TARGET_APP" >/dev/null 2>&1; then
  echo "      Code signature is valid."
else
  echo "      Repairing local ad-hoc signature for this Mac..."
  if ! codesign --force --deep --sign - --timestamp=none "$TARGET_APP" >/dev/null 2>&1; then
    sudo codesign --force --deep --sign - --timestamp=none "$TARGET_APP"
  fi
fi

echo "[3/3] Launching DragonGroup LocalBridge LAN..."
open "$TARGET_APP"

echo ""
echo "Done! DragonGroup LocalBridge LAN is installed and opening."
echo "If macOS Firewall asks to allow incoming network connections, click Allow."
echo ""
read -r -p "Press Enter to close this window..."
