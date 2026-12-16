# DragonGroup LocalBridge LAN

**Self-Hosted Local Area Network File Sharing, Zero-Copy Host Folders, System Printer Bridge & IPP/9100 Gateway**

- **Owner:** PPGIAU Karunarathna
- **Repository:** `https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector`
- **Current Release:** `v1.2.0`

DragonGroup LocalBridge LAN turns any **Windows, macOS, or Linux** computer into an instant, offline-first Local Area Network (LAN) hub. Share files up to **10 GB**, expose read-only folders on your main host without copying data, print to host/USB/network printers from any browser or Android device, and expose shared printers natively to **Adobe Acrobat Reader, Chrome, Edge, Microsoft Word, LibreOffice, and Android/iOS print dialogs** via its built-in **IPP (1.1/2.0) & Raw TCP 9100 gateway**.

---

## Key Features

- **Native Installable Software (No Node.js Needed on End-User PCs)**
  - **Windows:** `.exe` NSIS Setup Wizard (Desktop & Start Menu shortcuts, tray app)
  - **Linux:** `.deb` (Ubuntu/Debian) and `.AppImage` (portable across distros)
  - **macOS:** `.dmg` disk image (`DragonGroup LocalBridge LAN.app`)
  - **Android:** Native Flutter `.apk` (`DragonGroup-LocalBridge-LAN.apk`) + installable PWA
- **Private GitHub Connected In-App Updaters (Desktop & Mobile)**
  - **Desktop App:** Checks your private GitHub repository (`Releases` & `HEAD`) using a read-only Personal Access Token (PAT). Downloads the matching `.exe`, `.dmg`, `.deb`, `.AppImage`, or runtime bundle overlay with live progress and launches/relaunches cleanly.
  - **Android APK:** Checks for new `.apk` releases via **Host Relay** (zero token needed on the phone!) or an optional **Direct GitHub PAT** saved on the phone, then downloads and opens the Android Package Installer natively.
- **High-Speed LAN File Sharing (Up to 10 GB)**
  - 16 MB resumable chunked uploads (8 MB on mobile) with Pause/Resume controls and SHA-256 checksums.
  - **Zero-Copy Host Folders:** Share existing local directories on the Main Host (read-only browse, inline preview, download, and direct print) without duplicating large files.
- **Universal Printer Sharing & External App Printing**
  - Auto-discovers host OS printers (Windows Spooler / CUPS), bridges remote USB workstation printers (`localbridge-print-agent.mjs`), and supports direct IPP/Raw 9100 network printers.
  - **Use in External Apps:** Every shared printer exposes a per-printer token-protected IPP URL (`/ipp/printers/<token>`) and optional Raw TCP 9100 port (`9101+`) with 1-click OS setup scripts so **Adobe Acrobat Reader**, browsers, and office apps can print directly—even when a workspace LAN PIN is enabled.
- **LAN Access Security**
  - Optional workspace PIN (4–32 chars, scrypt-salted hash), volatile in-memory session tokens, host-origin isolation for admin controls/tokens, and strict path confinement.

---

## Architecture Overview

```text
+-------------------------------------------------------------------+
| Main Host PC (Windows .exe / macOS .dmg / Linux .deb / .AppImage) |
|                                                                   |
|  Electron Shell + Tray  --->  LocalBridge Server (Port 3000)      |
|                                 |- Express REST + WebSocket (/ws) |
|                                 |- Shared Vault + Host Folders    |
|                                 |- IPP Gateway (/ipp/printers/*)  |
|                                 |- Raw TCP 9100 Ports (9101+)     |
|                                 |- Private GitHub Update Engine   |
+---------------------------------+---------------------------------+
                                  |
             Wi-Fi / Ethernet LAN (No Internet Needed)
                                  |
     +----------------------------+----------------------------+
     v                            v                            v
+----------------+       +-----------------+       +--------------------+
| Client PCs     |       | External Apps   |       | Android App (.apk) |
| Web Browser    |       | Acrobat Reader, |       | LAN Auto-Discovery |
| Zero Install   |       | Chrome, Word    |       | QR Scan, Uploads,  |
|                |       | (IPP / 9100)    |       | Print & APK Update |
+----------------+       +-----------------+       +--------------------+
```

---

## Quick Start — Download & Install

### Option A: Prebuilt Installers from GitHub Releases
1. Open your GitHub repository **Releases** page (built automatically whenever you push a `v*` tag such as `v1.2.0` or trigger **Build Desktop Installers & Release** in **Actions**).
2. Download the installer for your device:
   - **Windows 10/11:** `DragonGroup-LocalBridge-LAN-<version>-win-x64-Setup.exe`
   - **Linux (Ubuntu/Debian):** `DragonGroup-LocalBridge-LAN-<version>-linux-amd64.deb`
   - **Linux (Portable):** `DragonGroup-LocalBridge-LAN-<version>-linux-x86_64.AppImage`
   - **macOS:** `DragonGroup-LocalBridge-LAN-<version>-mac-<arch>.dmg`
   - **Android:** `DragonGroup-LocalBridge-LAN.apk`
3. See **[`USER_MANUAL.md`](./USER_MANUAL.md)** for full step-by-step installation, firewall, printer gateway, and auto-update instructions.

### Option B: Developer / Source Mode
Requires **Node.js 20+** (`22 LTS` recommended):

```bash
git clone https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector.git
cd Local-Area-File-Sender-and-Printer-connector
npm install
npm run dev
```

For production mode or creating desktop shortcuts via scripts:
- **Linux:** `chmod +x installers/install-linux.sh && ./installers/install-linux.sh`
- **macOS:** `bash installers/install-macos.command`
- **Windows:** `installers\install-windows.bat`

---

## Building Native Installers & APK Locally

### Build Desktop Installers (`.deb`, `.AppImage`, `.dmg`, `.exe`)
Run inside `desktop/` on the target OS:
- **Linux / macOS:**
  ```bash
  cd desktop
  chmod +x build-installers.sh
  ./build-installers.sh
  ```
- **Windows:**
  ```bat
  cd desktop
  build-installers.bat
  ```
Generated installers appear in `desktop/release/`.

### Build Android APK (`DragonGroup-LocalBridge-LAN.apk`)
Requires **Flutter SDK (stable)** and **Java 21** (automatically preserves `compileSdk = 36` and validates `file_picker: ^10.3.10`):
- **Linux / macOS:** `cd flutter_app && chmod +x build-android-apk.sh && ./build-android-apk.sh`
- **Windows:** `cd flutter_app && build-android-apk.bat`

### GitHub Actions Automated Release Pipeline
1. Push a version tag to trigger full multi-OS desktop + Android APK builds and attach all artifacts to a GitHub Release:
   ```bash
   git tag v1.2.0
   git push origin v1.2.0
   ```
2. Or go to **GitHub → Actions → Build Desktop Installers & Release → Run workflow** to build `.deb`, `.AppImage`, `.dmg`, `.exe`, and `.apk` on demand.

---

## Private GitHub Auto-Update Setup

1. Create a fine-grained GitHub **Personal Access Token (PAT)** with read-only access to `umyanga2005/Local-Area-File-Sender-and-Printer-connector`:
   - **Contents:** Read-only
   - **Actions:** Read-only (optional, allows Host Relay to pull CI APK builds even before creating a Release)
2. Open **DragonGroup LocalBridge LAN** on your Main Host PC → **Setup & Docs** → **Private GitHub Repository Access** → **Add GitHub Token** → paste token → **Save & Check**.
3. Whenever a new Release is published on GitHub:
   - **Desktop App:** Click **Update & Install** to download the matching OS installer/archive and install/relaunch automatically.
   - **Android App:** Open **Check App Updates** (top bar on connected phone or on the Connect screen) → **Check Updates** → **Install APK**. Phones connected to the Main Host use **Host Relay** automatically without storing a PAT on the phone (and optionally support saving a direct PAT for off-LAN checks).

---

## Documentation

- **[`USER_MANUAL.md`](./USER_MANUAL.md)** — Complete step-by-step Installation & Operations Manual (`.exe`, `.dmg`, `.deb`, `.AppImage`, `.apk`, Printer Gateway, Private GitHub Updates, Troubleshooting)
- **[`USER_GUIDE.md`](./USER_GUIDE.md)** — Quick-reference setup and LAN sharing guide
