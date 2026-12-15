#!/usr/bin/env bash
set -euo pipefail

# LocalBridge LAN — One-Click macOS Installer & Desktop .app Launcher

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$SCRIPT_DIR/package.json" ]; then
  APP_DIR="$SCRIPT_DIR"
elif [ -f "$SCRIPT_DIR/../package.json" ]; then
  APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
else
  echo "Error: Place this script inside the exported LocalBridge LAN project folder and run it again."
  read -r -p "Press Enter to exit..."
  exit 1
fi

echo "=================================================="
echo "  LocalBridge LAN — macOS Setup"
echo "  Project directory: $APP_DIR"
echo "=================================================="

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Node.js 20+ is required on this host Mac."
  echo "Install via Homebrew: brew install node"
  echo "Or download from: https://nodejs.org"
  read -r -p "Press Enter to exit..."
  exit 1
fi

NODE_BIN="$(command -v node)"
NODE_DIR="$(dirname "$NODE_BIN")"
NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]")"
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  echo "Detected Node.js $("$NODE_BIN" -v). Please upgrade to Node.js 20 or newer."
  read -r -p "Press Enter to exit..."
  exit 1
fi

cd "$APP_DIR"

echo "[1/3] Installing dependencies..."
npm install --legacy-peer-deps

echo "[2/3] Building production web UI..."
npm run build
mkdir -p "$APP_DIR/data"

echo "[3/3] Creating DragonGroup LocalBridge LAN.app on Desktop..."
APP_BUNDLE="$HOME/Desktop/DragonGroup LocalBridge LAN.app"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

ICON_SOURCE=""
if [ -f "$APP_DIR/public/pwa-512x512.png" ]; then
  ICON_SOURCE="$APP_DIR/public/pwa-512x512.png"
elif [ -f "$APP_DIR/dist/pwa-512x512.png" ]; then
  ICON_SOURCE="$APP_DIR/dist/pwa-512x512.png"
fi

if [ -n "$ICON_SOURCE" ]; then
  cp "$ICON_SOURCE" "$APP_BUNDLE/Contents/Resources/LocalBridge.png"
  if command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
    ICONSET_DIR="$(mktemp -d)/AppIcon.iconset"
    mkdir -p "$ICONSET_DIR"
    sips -z 16 16     "$ICON_SOURCE" --out "$ICONSET_DIR/icon_16x16.png" >/dev/null 2>&1 || true
    sips -z 32 32     "$ICON_SOURCE" --out "$ICONSET_DIR/icon_16x16@2x.png" >/dev/null 2>&1 || true
    sips -z 32 32     "$ICON_SOURCE" --out "$ICONSET_DIR/icon_32x32.png" >/dev/null 2>&1 || true
    sips -z 64 64     "$ICON_SOURCE" --out "$ICONSET_DIR/icon_32x32@2x.png" >/dev/null 2>&1 || true
    sips -z 128 128   "$ICON_SOURCE" --out "$ICONSET_DIR/icon_128x128.png" >/dev/null 2>&1 || true
    sips -z 256 256   "$ICON_SOURCE" --out "$ICONSET_DIR/icon_128x128@2x.png" >/dev/null 2>&1 || true
    sips -z 256 256   "$ICON_SOURCE" --out "$ICONSET_DIR/icon_256x256.png" >/dev/null 2>&1 || true
    sips -z 512 512   "$ICON_SOURCE" --out "$ICONSET_DIR/icon_256x256@2x.png" >/dev/null 2>&1 || true
    sips -z 512 512   "$ICON_SOURCE" --out "$ICONSET_DIR/icon_512x512.png" >/dev/null 2>&1 || true
    iconutil -c icns "$ICONSET_DIR" -o "$APP_BUNDLE/Contents/Resources/AppIcon.icns" >/dev/null 2>&1 || true
    rm -rf "$(dirname "$ICONSET_DIR")"
  fi
fi

cat > "$APP_BUNDLE/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>LocalBridgeLAN</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.localbridge.lan</string>
  <key>CFBundleName</key>
  <string>DragonGroup LocalBridge LAN</string>
  <key>CFBundleVersion</key>
  <string>1.0</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
</dict>
</plist>
EOF

cat > "$APP_BUNDLE/Contents/MacOS/LocalBridgeLAN" <<EOF
#!/usr/bin/env bash
export PATH="$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:\$PATH"
export NODE_ENV=production
export PORT=3000
APP_DIR="$APP_DIR"
NODE_BIN="$NODE_BIN"

cd "\$APP_DIR"
mkdir -p "\$APP_DIR/data"

if ! curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
  nohup "\$NODE_BIN" "\$APP_DIR/node_modules/tsx/dist/cli.mjs" "\$APP_DIR/server.ts" > "\$APP_DIR/data/server.log" 2>&1 &
  for _ in \$(seq 1 30); do
    if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
      break
    fi
    sleep 0.4
  done
fi

open "http://localhost:3000"
EOF
chmod +x "$APP_BUNDLE/Contents/MacOS/LocalBridgeLAN"

MAC_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
echo ""
echo "Installation complete!"
echo "  - Double-click 'LocalBridge LAN.app' on your Desktop to launch and open."
if [ -n "$MAC_IP" ]; then
  echo "  - Share with other LAN devices: http://$MAC_IP:3000"
fi
echo "  - If macOS Firewall prompts on first run, click Allow for Node.js incoming connections."
read -r -p "Press Enter to close..."
