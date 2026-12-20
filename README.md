# DragonGroup LocalBridge LAN

**Enterprise-Grade Local Area Network File Hub, Zero-Copy Folder Browser & Universal Cross-Platform Printer Server**

[![Release](https://img.shields.io/badge/Version-v1.2.5-2563EB?style=flat-square)](https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector/releases)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux%20%C2%B7%20Android%20%C2%B7%20iOS%20AirPrint-0F172A?style=flat-square)](#download--install-matrix)
[![Fixed LAN IP](https://img.shields.io/badge/Default%20Fixed%20IP-192.168.1.250%3A3000-059669?style=flat-square)](#fixed-local-ip-1921681250-setup)
[![License](https://img.shields.io/badge/License-MIT-334155?style=flat-square)](#license--credits)

**Owner:** PPGIAU Karunarathna  
**Repository:** [`umyanga2005/Local-Area-File-Sender-and-Printer-connector`](https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector)

---

**DragonGroup LocalBridge LAN** turns any **Windows, macOS, or Linux** computer into an offline-first LAN server at a predictable Fixed Local IP (**`http://192.168.1.250:3000`**). Transfer files up to **10 GB**, browse read-only folders on the Host or remote workstations without duplicating data, bridge USB printers from Windows client PCs using a standalone **Windows Print Agent (`.exe`)**, and print natively from **Windows, macOS, Linux, Apple iPad/iPhone (AirPrint), and Android**.

---

## Table of Contents

1. [Key Capabilities](#key-capabilities)
2. [System Architecture](#system-architecture)
3. [Download & Install Matrix](#download--install-matrix)
4. [Quick Start — Main Host PC](#quick-start--main-host-pc)
5. [Windows Client Print Agent (.exe) — Install & Build Guide](#windows-client-print-agent-exe--install--build-guide)
6. [Connecting Printers Across Every Device](#connecting-printers-across-every-device)
7. [Fixed Local IP (192.168.1.250) Setup](#fixed-local-ip-1921681250-setup)
8. [Building All Installers Locally & GitHub Actions CI](#building-all-installers-locally--github-actions-ci)
9. [Private GitHub Auto-Updater & Host Relay](#private-github-auto-updater--host-relay)
10. [Documentation Index](#documentation-index)

---

## Key Capabilities

- **Standalone Installers Across Every Platform**
  - **Main Host Software:** Windows Setup Wizard (`.exe`), macOS Disk Image (`.dmg`), Linux Packages (`.deb` & `.AppImage`) — no Node.js required on end-user PCs.
  - **Windows Workstation Print Agent (`.exe`):** Dedicated NSIS installer for client Windows PCs with USB/local printers. Installs cleanly, launches silently in the Windows System Tray at startup, pre-fills `http://192.168.1.250:3000`, and automatically reconnects whenever the Host PC turns on.
  - **Android Mobile App (`.apk`):** Native Flutter companion app with automatic LAN discovery, QR code pairing, background transfers, direct print queue control, and in-app updates via Host Relay.
- **Universal Native Printing (Desktop + iPad/iPhone AirPrint + Android)**
  - **Apple iPad & iPhone (AirPrint):** Advertises every shared printer over mDNS (`_universal._sub._ipp._tcp.local`) and automatically transcodes Apple UNIRAST (`image/urf`) into printable PDFs—zero App Store install needed. See [`APPLE_AIRPRINT_GUIDE.md`](./APPLE_AIRPRINT_GUIDE.md).
  - **Android:** Discovers printers via **Android Default Print Service** / **Mopria** with built-in PWG-Raster (`image/pwg-raster`) → PDF conversion.
  - **Windows, macOS & Linux Apps:** Per-printer token-protected IPP 1.1/2.0 endpoints (`/ipp/printers/<token>`), optional Raw TCP `9101+` ports, native **Windows Add Printer** discovery, and 1-click OS printer setup scripts (`.bat`, `.command`, `.sh`) for printing directly from Acrobat Reader, Chrome, Edge, Word, and LibreOffice.
- **High-Speed LAN Vault & Zero-Copy Shared Folders**
  - **Up to 10 GB Resumable Uploads:** 16 MB chunked transfers (8 MB mobile) with Pause/Resume, SHA-256 verification, Grid/List views, type filters (`Images`, `Documents`, `Videos`, `Archives`), queued thumbnail streaming, and zip batch downloads.
  - **Zero-Copy Host & Remote Folders:** Expose existing directories on the Host or connected PCs (strict path-confined read-only browsing, thumbnail previews, HTTP + WebSocket chunk relay fallback, and direct print).
- **Fixed Local IP (`192.168.1.250`) & LAN Security**
  - Pre-configured for `192.168.1.250:3000` with OS static-IP generator scripts, router DHCP reservation MAC readout, safe mismatch fallback, and optional scrypt-hashed Workspace PIN protection.

---

## System Architecture

```text
+------------------------------------------------------------------------------+
|  MAIN HOST PC (Windows .exe / macOS .dmg / Linux .deb / .AppImage)           |
|  Preset Endpoint: http://192.168.1.250:3000  (Optional IPP Port 631 Mirror)  |
|                                                                              |
|   * Web Dashboard & File Vault (10 GB Chunked Uploads + Zero-Copy Shares)    |
|   * IPP 1.1/2.0 + AirPrint Gateway (/ipp/printers/<token> + /ipp/print)      |
|   * Pure-Node Raster-to-PDF Transcoder (Apple image/urf & Android PWG)       |
|   * Bonjour / mDNS Broadcaster (UDP 5353: _ipp._tcp + _universal AirPrint)   |
|   * GitHub Releases Auto-Updater + Host Relay (.apk & PrintAgent .exe)       |
+-----------------------+-----------------------------------+------------------+
                        |                                   |
        Wi-Fi / Ethernet LAN (Offline Ready — No Internet Needed)
                        |                                   |
      +-----------------+-----------------+-----------------+------------------+
      v                 v                 v                 v                  v
+------------+  +---------------+  +--------------+  +--------------+  +--------------+
| Windows    |  | Desktop PCs   |  | Apple iPad   |  | Android      |  | Web Browsers |
| Print Agent|  | Win/Mac/Linux |  | & iPhone     |  | App (.apk) & |  | Zero-Install |
| (.exe Tray)|  | Acrobat, Word |  | AirPrint     |  | Default Print|  | Safari/Chrome|
+------------+  +---------------+  +--------------+  +--------------+  +--------------+
```

---

## Download & Install Matrix

Download prebuilt packages from [**GitHub Releases**](https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector/releases), or pull the Windows Print Agent `.exe` and Android `.apk` directly inside the Host dashboard via **Host Relay**:

| Component | Target Device | Package File | Purpose |
| :--- | :--- | :--- | :--- |
| **Main Host App** | Windows 10 / 11 | `DragonGroup-LocalBridge-LAN-1.2.5-win-x64-Setup.exe` | Runs the central LAN server, vault, folders, IPP/AirPrint & tray UI |
| **Main Host App** | Linux (Debian / Ubuntu) | `DragonGroup-LocalBridge-LAN-1.2.5-linux-amd64.deb` | System-wide Linux Host package with CUPS support |
| **Main Host App** | Linux (Any Distro) | `DragonGroup-LocalBridge-LAN-1.2.5-linux-x86_64.AppImage` | Portable Linux Host executable with 1-click self-update |
| **Main Host App** | macOS (Apple Silicon M1–M4) | `DragonGroup-LocalBridge-LAN-1.2.5-mac-arm64.dmg` | Drag-and-drop macOS Host app + bundled Gatekeeper fix script |
| **Main Host App** | macOS (Intel) | `DragonGroup-LocalBridge-LAN-1.2.5-mac-x64.dmg` | Drag-and-drop Intel macOS Host app + bundled Gatekeeper fix script |
| **Windows Print Agent** | Client Windows PCs | `DragonGroup-LocalBridge-PrintAgent-1.2.5-win-x64-Setup.exe` | **Tray installer** that shares client PC USB/driver printers to Host |
| **Android App** | Android Phones & Tablets | `DragonGroup-LocalBridge-LAN.apk` | Native Android file sender, LAN scanner, and print hub |
| **iPad / iPhone** | iOS 14+ / iPadOS 14+ | *Zero Install (Built-in AirPrint + Safari PWA)* | Native **Share → Print** discovery & web app |

---

## Quick Start — Main Host PC

### Option 1: Install Native Desktop Software (Recommended)
1. Download the **Main Host App** installer for your OS from Releases.
2. Launch **DragonGroup LocalBridge LAN**.
3. Open your host firewall so LAN devices can reach the server:
   - **Windows (Admin CMD):**
     ```bat
     netsh advfirewall firewall add rule name="LocalBridge LAN 3000" dir=in action=allow protocol=TCP localport=3000
     netsh advfirewall firewall add rule name="LocalBridge AirPrint 631" dir=in action=allow protocol=TCP localport=631
     netsh advfirewall firewall add rule name="LocalBridge mDNS 5353" dir=in action=allow protocol=UDP localport=5353
     ```
   - **Linux (UFW):**
     ```bash
     sudo ufw allow 3000/tcp && sudo ufw allow 631/tcp && sudo ufw allow 5353/udp
     ```
   - **macOS:** Click **Allow** when macOS prompts for incoming network connections. If an unsigned GitHub Release `.dmg` shows *"is damaged and can't be opened — Move to Bin"*, right-click **`Fix Mac Damaged Error.command`** inside the DMG and click **Open**, or run:
     ```bash
     xattr -cr "/Applications/DragonGroup LocalBridge LAN.app" && open "/Applications/DragonGroup LocalBridge LAN.app"
     ```

### Option 2: Run From Source (Node.js 20+)
```bash
git clone https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector.git
cd Local-Area-File-Sender-and-Printer-connector
npm install --legacy-peer-deps
npm run dev
```

---

## Windows Client Print Agent (`.exe`) — Install & Build Guide

Client Windows PCs with USB or local driver printers **do not need `.bat` files or Node.js**. Install the standalone **`DragonGroup-LocalBridge-PrintAgent-1.2.5-win-x64-Setup.exe`** tray software once:

### How to Download & Install on Client Windows PCs
1. Open the Main Host dashboard → **Printers & Queue** → click **Download Print Agent (.exe)** *(served directly from the Host via local build or GitHub Host Relay)*, or grab it from **GitHub Releases**.
2. Run **`DragonGroup-LocalBridge-PrintAgent-1.2.5-win-x64-Setup.exe`** and complete the Setup Wizard.
3. On first launch (and automatically in the System Tray on every future Windows sign-in):
   - **Main Host Server URL** defaults to **`http://192.168.1.250:3000`**.
   - If your Host uses a different IP, update it and click **Save & Connect** (or click **Use 192.168.1.250** to reset).
   - If the Host has **LAN PIN Protection** enabled, paste a **Pairing Token** generated from **Printers & Queue → Generate Pairing Token**.
4. Close the window anytime—the Print Agent stays active in the **Windows System Tray**:
   - Continuously retries every 4 seconds whenever the Host PC reboots or comes online.
   - Automatically scans Windows Print Spooler drivers every 10 seconds and shares them across the entire network (including **Apple AirPrint** and **Android**).

### How to Compile the Windows Print Agent `.exe` Yourself
Run on any Windows 10/11 build machine with **Node.js 20+** installed:
```bat
cd windows-print-agent
build-win-agent.bat
```
Your compiled setup wizard is output to:
```text
windows-print-agent\release\DragonGroup-LocalBridge-PrintAgent-1.2.5-win-x64-Setup.exe
```
> **Automatic Host Detection:** Once compiled into `windows-print-agent\release\`, the Main Host server automatically detects and serves that `.exe` to client PCs clicking **Download Print Agent (.exe)**—even on completely offline LANs. *(Or let GitHub Actions compile and attach it automatically via CI!)*

---

## Connecting Printers Across Every Device

| Client Platform | How to Connect & Print |
| :--- | :--- |
| **Apple iPad & iPhone** | Connect to the same Wi-Fi → Open any Photo, PDF, or Safari page → **Share → Print → `DragonGroup - <PrinterName>`**. See full guide: **[`APPLE_AIRPRINT_GUIDE.md`](./APPLE_AIRPRINT_GUIDE.md)**. |
| **Android Devices** | Enable **Settings → Printing → Default Print Service** (or Mopria) on Wi-Fi to auto-discover `DragonGroup - <PrinterName>`, or paste `ipp://192.168.1.250:3000/ipp/printers/<token>`. Also install `DragonGroup-LocalBridge-LAN.apk` for direct LAN printing & file uploads. |
| **Windows 10 / 11 Clients** | Open **Settings → Bluetooth & devices → Printers & scanners → Add device** (or click **Use in Apps** on any printer to run the 1-click `.bat` / **Install All Shared Printers** script, or add manually by shared name using the IPP URL). |
| **macOS Clients** | Open **Printers & Queue → Use in Apps** → select **macOS** → run the downloaded `.command` script, or add via **System Settings → Printers & Scanners → IP (IPP)**. |
| **Linux Clients** | Open **Printers & Queue → Use in Apps** → select **Linux** → run the downloaded `.sh` script (configures CUPS automatically). |

---

## Fixed Local IP (`192.168.1.250`) Setup

DragonGroup LocalBridge LAN defaults its Fixed Local IP preset to **`192.168.1.250`** on port **`3000`** so bookmarks, Windows Print Agent `.exe` clients, iPads, and saved OS printer queues never break after router reboots:

1. Open the Host App → **LAN Access & PIN** → **Fixed Local IP & Host Port**.
2. Keep or click **Use 192.168.1.250** and save.
3. Pin `192.168.1.250` onto your Host machine using either:
   - **Router DHCP Reservation (Recommended):** Copy the Host **MAC Address** displayed in **LAN Access & PIN** and reserve `192.168.1.250` in your router's DHCP settings.
   - **1-Click OS Static IP Script:** Click **Download Windows Static IP (.bat)** / **Linux (.sh)** / **macOS (.command)** inside **LAN Access & PIN**.
4. *(Safety Guarantee)* If the Host adapter does not yet own `192.168.1.250`, the server displays a clear notice and safely continues listening on `0.0.0.0:3000` so nothing loses connectivity.

---

## Building All Installers Locally & GitHub Actions CI

### Local Builds
- **Main Host Desktop Installers (`.exe`, `.dmg`, `.deb`, `.AppImage`):**
  - Linux / macOS: `cd desktop && chmod +x build-installers.sh && ./build-installers.sh`
  - Windows: `cd desktop && build-installers.bat`
- **Windows Print Agent Installer (`.exe`):**
  - Windows: `cd windows-print-agent && build-win-agent.bat`
- **Android APK (`.apk` — requires Flutter SDK + Java 21):**
  - Linux / macOS: `cd flutter_app && chmod +x build-android-apk.sh && ./build-android-apk.sh`
  - Windows: `cd flutter_app && build-android-apk.bat`

### GitHub Actions Automated Multi-OS Pipeline
Pushing a bumped `package.json` version to `main` or `master` automatically triggers a new GitHub Release if tag `v<version>` does not exist yet. You can also run **GitHub → Actions → Build Desktop Installers & Release → Run workflow**, or push a release tag manually:
```bash
git tag v1.2.5
git push origin v1.2.5
```
GitHub Actions builds all artifacts in parallel (`ubuntu-latest`, `macos-latest` for both `arm64` & `x64`, `windows-latest`, Windows Print Agent `.exe`, and Android `.apk`) and attaches them to the GitHub Release automatically.

> **Optional Apple Developer Signing & Notarization:** By default, macOS DMGs are cleanly deep ad-hoc signed and include `Fix Mac Damaged Error.command`. If you later obtain an Apple Developer ID certificate, add `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` under **GitHub Repository Settings → Secrets and variables → Actions**—the workflow will automatically sign, notarize, and staple future `.dmg` builds with zero code changes.

---

## Private GitHub Auto-Updater & Host Relay

1. Create a fine-grained GitHub **Personal Access Token (PAT)** with read-only access to this repository (**Contents: Read-only** + optional **Actions: Read-only** for pre-release CI builds).
2. Open the Main Host App → **Setup & Docs** → **Private GitHub Repository Access** → paste token → **Save & Check**.
3. Now everything updates and delivers seamlessly over LAN:
   - **Host Desktop App:** Click **Update & Install** inside **Setup & Docs** when a new Release drops.
   - **Windows Print Agent (`.exe`):** Client PCs click **Download Print Agent (.exe)** inside **Printers & Queue**—the Host proxies the `.exe` directly from your private GitHub Release or CI artifact.
   - **Android App (`.apk`):** Phones update inside the app using **Host Relay** with zero GitHub credentials stored on mobile devices.

---

## Documentation Index

| Document | Description |
| :--- | :--- |
| **[`APPLE_AIRPRINT_GUIDE.md`](./APPLE_AIRPRINT_GUIDE.md)** | Dedicated step-by-step guide for connecting iPads & iPhones via AirPrint, firewall ports, and router Wi-Fi troubleshooting |
| **[`USER_MANUAL.md`](./USER_MANUAL.md)** | Complete Installation & Operations Manual (Desktop installers, Print Agent, Printer Gateway, Private GitHub Updates, Data Paths) |
| **[`USER_GUIDE.md`](./USER_GUIDE.md)** | Quick-start LAN file sharing, Zero-Copy Host Folders, and printer bridge reference |

*Also available inside the running Host web dashboard under **Setup & Docs** for one-click offline download.*

---

## License & Credits

- **License:** MIT License
- **Author & Owner:** **PPGIAU Karunarathna**
- **Repository:** [https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector](https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector)
