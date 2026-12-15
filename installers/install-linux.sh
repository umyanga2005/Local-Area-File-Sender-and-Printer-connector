#!/usr/bin/env bash
set -euo pipefail

# LocalBridge LAN — One-Click Linux Installer & Desktop Launcher Setup

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "$SCRIPT_DIR/package.json" ]; then
  APP_DIR="$SCRIPT_DIR"
elif [ -f "$SCRIPT_DIR/../package.json" ]; then
  APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
else
  echo "Error: Run this installer from inside the exported LocalBridge LAN project folder."
  exit 1
fi

echo "=================================================="
echo "  LocalBridge LAN — Linux Setup"
echo "  Project directory: $APP_DIR"
echo "=================================================="

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Node.js 20+ is required on the host machine."
  echo "Install it via your package manager or https://nodejs.org :"
  echo "  Ubuntu/Debian/Kali: curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs"
  echo "  Fedora:             sudo dnf install -y nodejs"
  echo "  Arch:               sudo pacman -S nodejs npm"
  exit 1
fi

NODE_BIN="$(command -v node)"
NODE_DIR="$(dirname "$NODE_BIN")"
NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]")"
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  echo "Detected Node.js $("$NODE_BIN" -v). Please upgrade to Node.js 20 or newer."
  exit 1
fi

cd "$APP_DIR"

echo "[1/4] Installing dependencies..."
npm install --legacy-peer-deps

echo "[2/4] Building production web UI..."
npm run build

mkdir -p "$APP_DIR/data"

# Install branded desktop icon from public assets
ICON_PATH="$APP_DIR/localbridge-icon.png"
if [ -f "$APP_DIR/public/pwa-512x512.png" ]; then
  cp "$APP_DIR/public/pwa-512x512.png" "$ICON_PATH"
elif [ -f "$APP_DIR/dist/pwa-512x512.png" ]; then
  cp "$APP_DIR/dist/pwa-512x512.png" "$ICON_PATH"
elif [ -f "$APP_DIR/public/icon.svg" ]; then
  ICON_PATH="$APP_DIR/localbridge-icon.svg"
  cp "$APP_DIR/public/icon.svg" "$ICON_PATH"
fi

echo "[3/4] Creating one-click launcher script..."
cat > "$APP_DIR/launch-linux.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
export PATH="$NODE_DIR:/usr/local/bin:/usr/bin:/bin:\$PATH"
APP_DIR="$APP_DIR"
export NODE_ENV=production
export PORT=3000

cd "\$APP_DIR"
mkdir -p "\$APP_DIR/data"

is_running() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1
    return \$?
  fi
  "$NODE_BIN" -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1
}

stop_running() {
  if command -v pkill >/dev/null 2>&1; then
    pkill -f "\$APP_DIR/server.ts" >/dev/null 2>&1 || true
    pkill -f "tsx.*server.ts" >/dev/null 2>&1 || true
  fi
  sleep 0.8
}

if [ "\${1:-}" = "--restart" ]; then
  stop_running
fi

if ! is_running; then
  nohup "$NODE_BIN" "\$APP_DIR/node_modules/tsx/dist/cli.mjs" "\$APP_DIR/server.ts" > "\$APP_DIR/data/server.log" 2>&1 &
  for _ in \$(seq 1 30); do
    if is_running; then
      break
    fi
    sleep 0.4
  done
fi

if [ "\${1:-}" != "--no-browser" ] && [ "\${2:-}" != "--no-browser" ]; then
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://localhost:3000" >/dev/null 2>&1 &
  else
    echo "DragonGroup LocalBridge LAN is running at http://localhost:3000"
  fi
fi
EOF
chmod +x "$APP_DIR/launch-linux.sh"

echo "[4/4] Creating Desktop & Application Menu shortcuts..."
mkdir -p "$HOME/.local/share/applications"
DESKTOP_CONTENT="[Desktop Entry]
Version=1.0
Type=Application
Name=DragonGroup LocalBridge LAN
Comment=Offline LAN File Sharing (10GB) & Shared Printer Hub
Exec=$APP_DIR/launch-linux.sh
Icon=$ICON_PATH
Terminal=false
Categories=Network;Utility;"

echo "$DESKTOP_CONTENT" > "$HOME/.local/share/applications/localbridge-lan.desktop"
chmod +x "$HOME/.local/share/applications/localbridge-lan.desktop"

if [ -d "$HOME/Desktop" ]; then
  echo "$DESKTOP_CONTENT" > "$HOME/Desktop/LocalBridge-LAN.desktop"
  chmod +x "$HOME/Desktop/LocalBridge-LAN.desktop"
  if command -v gio >/dev/null 2>&1; then
    gio set "$HOME/Desktop/LocalBridge-LAN.desktop" metadata::trusted true >/dev/null 2>&1 || true
  fi
fi

# If an older LocalBridge server is already running, restart it with the newly built version
if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
  echo "Restarting running LocalBridge LAN server with updated build..."
  "$APP_DIR/launch-linux.sh" --restart --no-browser
fi

LAN_IPS="$(hostname -I 2>/dev/null || true)"
echo ""
echo "Installation complete!"
echo "  - Click 'LocalBridge LAN' in your App Menu or Desktop to start & open."
echo "  - Local link for other LAN devices: http://<this-pc-ip>:3000"
if [ -n "$LAN_IPS" ]; then
  echo "  - Detected LAN IPs: $LAN_IPS"
fi
echo "  - If using UFW firewall, allow LAN access with: sudo ufw allow 3000/tcp"
