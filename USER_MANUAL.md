# DragonGroup LocalBridge LAN — Complete Installation & User Manual

**Software Product:** DragonGroup LocalBridge LAN (`v1.2.5`)  
**Owner:** PPGIAU Karunarathna  
**Repository:** `https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector`

---

## Table of Contents
1. [System Overview](#1-system-overview)
2. [Desktop Software Installation (Windows, macOS, Linux)](#2-desktop-software-installation-windows-macos-linux)
3. [Android Mobile App Installation (.APK & Instant Web App)](#3-android-mobile-app-installation-apk--instant-web-app)
4. [First-Time Setup & Connecting LAN Devices](#4-first-time-setup--connecting-lan-devices)
5. [Private GitHub Repository Updates (Desktop & Android)](#5-private-github-repository-updates-desktop--android)
6. [Sharing Files Up to 10 GB & Zero-Copy Host Folders](#6-sharing-files-up-to-10-gb--zero-copy-host-folders)
7. [Printer Sharing & External Apps (Adobe Acrobat Reader, Browsers, Office)](#7-printer-sharing--external-apps-adobe-acrobat-reader-browsers-office)
8. [Data Storage Locations & Troubleshooting](#8-data-storage-locations--troubleshooting)

---

## 1. System Overview

DragonGroup LocalBridge LAN consists of:
- **Main Host Application (Windows `.exe`, macOS `.dmg`, Linux `.deb`/`.AppImage`):** Runs on one computer on your Wi-Fi or Ethernet LAN, stores shared vault files, exposes optional read-only folders on that host PC, bridges USB/network printers, and hosts the web & IPP/9100 gateway on TCP port `3000`.
- **Client Devices (Zero-Install Web Browsers + Android APK):** Any Windows, macOS, Linux, iOS, or Android device on the same LAN connects over Wi-Fi/Ethernet. No internet connection is needed for LAN file transfers or printing.

---

## 2. Desktop Software Installation (Windows, macOS, Linux)

Choose **Method 1 (Native Standalone Installer — Recommended)** when installing DragonGroup LocalBridge LAN as standard desktop software with no Node.js prerequisite, or **Method 2 (Source Script Installer)** when running directly from a cloned repository.

### 2.1 Windows 10 & Windows 11 (`.exe` Installer)

1. Download **`DragonGroup-LocalBridge-LAN-1.2.5-win-x64-Setup.exe`** from the GitHub Releases page (or build it locally by running `desktop\build-installers.bat` inside the repository).
2. Double-click the `.exe` setup file. *(If Windows SmartScreen appears for an unsigned build, click **More info → Run anyway**.)*
3. Choose your install location (default is per-user AppData or custom folder), leave **Create Desktop Shortcut** and **Start Menu Shortcut** checked, and finish installation.
4. Launch **DragonGroup LocalBridge LAN** from your Desktop or Start Menu.
   - The app opens in its native window and keeps a tray icon in the Windows notification area.
   - **Windows Firewall:** On first launch, check **Private networks** and click **Allow access**, or allow TCP port `3000` from an Administrator Command Prompt:
     ```bat
     netsh advfirewall firewall add rule name="LocalBridge LAN 3000" dir=in action=allow protocol=TCP localport=3000
     ```

### 2.2 macOS (`.dmg` Apple Silicon & Intel)

1. Download the matching `.dmg` for your Mac chip from GitHub Releases (or build both locally on a Mac with `cd desktop && ./build-installers.sh`):
   - **Apple Silicon Macs (M1, M2, M3, M4):** `DragonGroup-LocalBridge-LAN-1.2.5-mac-arm64.dmg`
   - **Intel Macs:** `DragonGroup-LocalBridge-LAN-1.2.5-mac-x64.dmg`
2. Double-click the `.dmg` file and drag **DragonGroup LocalBridge LAN** into your **Applications** folder.
3. **If macOS shows `"DragonGroup LocalBridge LAN" is damaged and can't be opened. You should move it to the Bin.`:**
   - This happens on modern macOS when an unsigned GitHub Release download carries macOS's `com.apple.quarantine` browser flag.
   - **1-Click Fix (Bundled inside the `.dmg`):** Right-click **`Fix Mac Damaged Error.command`** inside the mounted DMG window → click **Open** → confirm **Open**. It automatically copies/updates the app in `/Applications`, removes quarantine, verifies the signature, and launches the app.
   - **Or Terminal 1-Line Fix:**
     ```bash
     xattr -cr "/Applications/DragonGroup LocalBridge LAN.app" && open "/Applications/DragonGroup LocalBridge LAN.app"
     ```
4. **macOS Firewall:** Click **Allow** if prompted to accept incoming LAN connections.

### 2.3 Linux — Debian / Ubuntu / Mint (`.deb` Package)

1. Download **`DragonGroup-LocalBridge-LAN-1.2.5-linux-amd64.deb`** from GitHub Releases (or build locally with `cd desktop && ./build-installers.sh`).
2. Install via terminal (or double-click in Software/GDebi):
   ```bash
   sudo apt update
   sudo apt install ./DragonGroup-LocalBridge-LAN-1.2.5-linux-amd64.deb
   ```
3. Launch **DragonGroup LocalBridge LAN** from your Desktop Application Menu (Network category) or run `dragongroup-localbridge-lan`.
4. **Firewall (UFW):**
   ```bash
   sudo ufw allow 3000/tcp
   ```

### 2.4 Linux — Portable Any-Distro (`.AppImage`)

> **Tip:** Using the `.AppImage` enables 1-click **atomic self-replacement updates** inside Linux when updating from a GitHub Release!

1. Download **`DragonGroup-LocalBridge-LAN-1.2.5-linux-x86_64.AppImage`**.
2. Make it executable and launch:
   ```bash
   chmod +x DragonGroup-LocalBridge-LAN-*.AppImage
   ./DragonGroup-LocalBridge-LAN-*.AppImage
   ```
3. Keep the `.AppImage` in a writable folder such as `~/Applications/` so in-app GitHub updates can replace the file and relaunch cleanly.

### 2.5 Developer / Source Script Mode (Optional)

If you cloned the repository directly and have **Node.js 20+** installed:
- **Linux:** `chmod +x installers/install-linux.sh && ./installers/install-linux.sh`
- **macOS:** `bash installers/install-macos.command`
- **Windows:** `installers\install-windows.bat`

---

## 3. Android Mobile App Installation (.APK & Instant Web App)

### 3.1 Native Android App (`.apk`)
1. Download **`DragonGroup-LocalBridge-LAN.apk`** from:
   - Your GitHub **Releases** page, **or**
   - The Main Host web interface (**Android App → Download APK** or **Check GitHub APK**).
2. Open the downloaded `.apk` file on your Android phone.
3. If Android prompts *"For your security, your phone isn't allowed to install unknown apps from this source"*, tap **Settings → Allow from this source**, then tap **Install**.
4. Also grant **"Install unknown apps"** for **DragonGroup LocalBridge LAN** itself when you use the built-in APK Update button later.

### 3.2 Building the APK Yourself (Optional)
On a PC with **Flutter SDK (stable)** and **Java 21**:
- **Windows:** `cd flutter_app && build-android-apk.bat`
- **Linux / macOS:** `cd flutter_app && chmod +x build-android-apk.sh && ./build-android-apk.sh`
The script automatically maintains `compileSdk = 36` and `file_picker: ^10.3.10`, builds the release APK, and outputs `flutter_app/DragonGroup-LocalBridge-LAN.apk`.

### 3.3 Instant Home-Screen Web App (No APK Needed)
Open `http://<host-lan-ip>:3000` in Chrome (Android) or Safari (iOS/iPadOS) and choose **Install App** / **Add to Home Screen**.

---

## 4. First-Time Setup & Connecting LAN Devices

1. Start **DragonGroup LocalBridge LAN** on your Main Host PC.
2. Click **LAN Access & PIN** in the left sidebar.
3. **Optional Workspace PIN:** Enable **LAN Access PIN Protection** and set a 4–32 character PIN so unauthorized devices on shared Wi-Fi cannot access files or printers.
4. **Connect Client PCs:** On any computer on the same Wi-Fi/router, open a browser and visit the Main Host URL shown in **LAN Access & PIN** (e.g., `http://192.168.1.50:3000`).
5. **Connect Android Phones:** Open the **DragonGroup LocalBridge LAN** mobile app and tap **Scan Wi-Fi LAN**, **Scan QR** (aim at the QR code on the host's LAN Access tab), or type the Main Host IP address.

---

## 5. Private GitHub Repository Updates (Desktop & Android)

### 5.1 Generating a Private GitHub Personal Access Token (PAT)
Because `umyanga2005/Local-Area-File-Sender-and-Printer-connector` can be private:
1. Sign in to GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Select **Only select repositories** → choose `Local-Area-File-Sender-and-Printer-connector`.
3. Under **Repository permissions**, grant:
   - **Contents:** Read-only
   - **Actions:** Read-only *(recommended so Host Relay can also fetch CI APK artifacts)*
4. Copy the generated token (`github_pat_...`).

### 5.2 Updating the Installed Desktop App
1. On the Main Host PC window, open **Setup & Docs** → **Private GitHub Updates & Installer Delivery**.
2. Click **Add GitHub Token**, paste your PAT, and click **Save & Check**.
3. The app checks your private repository every 15 minutes (or immediately via **Check for Updates**):
   - **Packaged `.exe` / `.AppImage` / `.deb` / `.dmg`:** Displays the latest GitHub Release tag and matching OS installer asset. Click **Update & Install** to download (with progress bar) and launch/replace automatically.
   - **Git Clone (`git pull`):** Pulls latest commits, rebuilds assets, and restarts the server in place.

### 5.3 Updating the Android Mobile App (In-App Update Button)
Tap the **Update icon** in the workspace top bar (or **Check App Updates** on the Connect Host screen):
- **Host Relay Mode (Default when connected to Main Host PC):** Your phone queries `/api/mobile-app/update-check` on the Main Host PC. The Main Host checks GitHub Releases and GitHub Actions APK builds using the host's saved PAT—so you never have to type a GitHub token on the phone! Tap **Install APK** to stream the new `.apk` from your host and launch Android's package installer.
- **Direct GitHub PAT Mode (Optional / Offline from Host):** Expand **Optional: Direct GitHub PAT**, paste a read-only GitHub PAT, and tap **Save PAT & Check GitHub** to fetch Release `.apk` files directly over the internet without needing the host PC nearby.

---

## 6. Sharing Files Up to 10 GB & Zero-Copy Host Folders

- **Shared Vault Uploads:** Drag and drop any file format (ISO, ZIP, video, PDF, installer, CAD) up to **10 GB** into **Shared Files**. Files transfer in **16 MB** (web) or **8 MB** (mobile) resumable chunks with Pause/Resume and SHA-256 verification.
- **Zero-Copy Host Folders:** On the Main Host PC, click **Link Host Folder** in **Shared Files** to expose an existing directory (such as `D:\SharedDocs` or `~/Documents/Projects`). LAN clients and phones can browse subfolders, preview documents, download files, or print directly without copying gigabytes into the vault. Host folders remain strictly **read-only** from LAN clients.

---

## 7. Printer Sharing & External Apps (Adobe Acrobat Reader, Browsers, Office)

### 7.1 Sharing USB & Network Printers
- **Host PC Printers:** Installed Windows Spooler / macOS & Linux CUPS printers appear automatically in **Printers & Queue**. Click **Rescan Drivers** after plugging in a USB printer.
- **USB Printers on Another Windows PC (Recommended `.exe` Installer):** Download **`DragonGroup-LocalBridge-PrintAgent-1.2.5-win-x64-Setup.exe`** from **Printers & Queue** (or GitHub Releases, or compile via `windows-print-agent\build-win-agent.bat`). It installs as a Windows System Tray app, pre-fills `http://192.168.1.250:3000`, auto-starts at login, and automatically reconnects whenever the Host comes online. *(For macOS/Linux clients, download `localbridge-print-agent.mjs` and run `node localbridge-print-agent.mjs --server http://192.168.1.250:3000`.)*
- **Network IP Printers:** Click **Add System / Network Printer** to register Raw TCP (port `9100`) or IPP (port `631`) printers.

### 7.2 Printing From Adobe Acrobat Reader, Browsers, Office, iPad/iPhone & Android
1. Open **Printers & Queue** and click **Use in Apps** on any shared printer.
2. Each printer has a **unique per-printer IPP URL** containing a secret token (`http://192.168.1.250:3000/ipp/printers/<token>`), allowing OS print dialogs to print securely even when workspace LAN PIN protection is turned on.
3. Choose the matching client method:
   - **Apple iPad & iPhone (AirPrint):** Tap **Share → Print → `DragonGroup - <PrinterName>`** on any app over the same Wi-Fi. See [`APPLE_AIRPRINT_GUIDE.md`](./APPLE_AIRPRINT_GUIDE.md) for firewall and Wi-Fi setup.
   - **Android:** Enable **Default Print Service** (or Mopria) on Wi-Fi, or add by URL (`ipp://192.168.1.250:3000/ipp/printers/<token>`).
   - **Windows / macOS / Linux:** Use the **1-Click OS Setup Script** (`.bat`, `.command`, or `.sh`), Windows **Add a printer** wizard, or optional **Raw TCP 9100 Port** (`9101+`).
4. Once added, open any PDF in **Adobe Acrobat Reader**, webpage in **Chrome/Edge**, or document in **Word/LibreOffice**, press `Ctrl+P` / `Cmd+P`, and choose **`DragonGroup - <PrinterName>`**.

---

## 8. Data Storage Locations & Troubleshooting

### Data & Logs Location
- **Packaged Desktop App (`userData`):**
  - **Windows:** `%APPDATA%\dragongroup-localbridge-lan\` (`state.json`, `vault/`, `updates/`, `server.log`)
  - **macOS:** `~/Library/Application Support/dragongroup-localbridge-lan/`
  - **Linux:** `~/.config/dragongroup-localbridge-lan/`
- **Source / Script Mode:** `<project-folder>/data/`

### Common Issues & Fixes
- **Devices cannot connect to `http://<host-ip>:3000`:**
  1. Ensure host and client are on the same Wi-Fi/LAN subnet (disable Router AP/Client Isolation / Guest Network mode).
  2. Open TCP port `3000` (and `9101+` if using Raw TCP printer ports) in the host OS firewall.
- **Android APK Installer says "Update not installed" or blocks install:**
  - Make sure **"Install unknown apps"** is enabled for Chrome / Files / DragonGroup LocalBridge LAN.
  - Ensure all APKs updating the same installed app use the same signing keystore (or uninstall any earlier debug-signed build before installing a release-signed APK).
- **Private GitHub check shows 404 or Authentication Required:**
  - Verify your GitHub PAT includes **Contents (Read-only)** (and **Actions (Read-only)** for CI APK artifacts) on `umyanga2005/Local-Area-File-Sender-and-Printer-connector` and has not expired.
