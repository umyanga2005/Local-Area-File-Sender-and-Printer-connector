# DragonGroup LocalBridge LAN — Quick Setup & User Guide

> **Full Step-by-Step Manual:** See [`USER_MANUAL.md`](./USER_MANUAL.md) (and [`README.md`](./README.md)) for complete instructions covering native `.deb` / `.AppImage` / `.dmg` / `.exe` installers, Android `.apk` installation, Private GitHub updates, and troubleshooting.

DragonGroup LocalBridge LAN turns any **Linux, macOS, or Windows** computer into a self-hosted **Local Area Network (LAN)** file-sharing and print hub. Once started on your host computer, every other machine, laptop, tablet, or phone on the same Wi-Fi or Ethernet network can connect using your local network link—with **zero internet access required**.

---

## 1. Host Requirements vs. Client Devices

- **Host Machine (Desktop Software or Node.js):**
  - **Native Desktop App (Recommended):** Install via `.exe` (Windows), `.dmg` (macOS), or `.deb` / `.AppImage` (Linux) from GitHub Releases (or built via `desktop/build-installers.sh` / `.bat`). **No Node.js required** on end-user machines.
  - **Source / Script Mode:** Runs the server (`0.0.0.0:3000`) directly with **Node.js 20+**.
- **All Other LAN Devices (Clients):** Connect from any modern web browser (Chrome, Firefox, Edge, Safari) with zero installs, or install the native Android app (**`DragonGroup-LocalBridge-LAN.apk`**).

---

## 2. Installation & Desktop App Launch

### Native Software Packages (`.exe`, `.dmg`, `.deb`, `.AppImage`)
- **Windows:** Run `DragonGroup-LocalBridge-LAN-*-Setup.exe` and launch **DragonGroup LocalBridge LAN** from Desktop / Start Menu.
- **macOS:** Open `DragonGroup-LocalBridge-LAN-*.dmg` and drag **DragonGroup LocalBridge LAN** into **Applications**.
- **Linux (Debian/Ubuntu):** `sudo apt install ./DragonGroup-LocalBridge-LAN-*.deb` (or run `chmod +x *.AppImage && ./*.AppImage`).
- **In-App Private GitHub Updates:** Open **Setup & Docs** → add your read-only GitHub PAT once → click **Update & Install** whenever a new Release is published.

### Script Launchers (When Running From Cloned Source)

### Linux (Ubuntu, Debian, Fedora, Arch, Mint, Raspberry Pi)

1. Open Terminal inside the downloaded project folder and run:
   ```bash
   chmod +x installers/install-linux.sh
   ./installers/install-linux.sh
   ```
2. This creates a **LocalBridge LAN** shortcut in your Application Menu and on your Desktop (`~/Desktop/LocalBridge-LAN.desktop`).
3. Click **LocalBridge LAN** anytime to start the server and open `http://localhost:3000` in your browser.
4. **Firewall (if UFW is active)**:
   ```bash
   sudo ufw allow 3000/tcp
   ```

### macOS (Apple Silicon & Intel)

1. Double-click `installers/install-macos.command` in Finder (or run `bash installers/install-macos.command` in Terminal).
   - *If macOS Gatekeeper warns about an unidentified script, Right-Click → Open.*
2. This builds the app and places **`LocalBridge LAN.app`** on your Desktop.
3. Double-click **`LocalBridge LAN.app`** anytime to start the background server and open the app in Safari/Chrome.
4. **Firewall**: If macOS prompts `"Do you want the application node to accept incoming network connections?"`, click **Allow**.

### Windows (Windows 10 & Windows 11)

1. Double-click `installers\install-windows.bat` (right-click → Run if SmartScreen asks).
2. This builds the app and creates a **`LocalBridge LAN`** shortcut on your Desktop.
3. Double-click **`LocalBridge LAN`** on your Desktop to start the server quietly and open the workspace in your browser.
4. **Windows Firewall**: When Windows Defender Firewall prompts on first run, check **Private networks** and click **Allow access** (or run in an Administrator Command Prompt):
   ```bat
   netsh advfirewall firewall add rule name="LocalBridge LAN 3000" dir=in action=allow protocol=TCP localport=3000
   ```

### Manual Start (Any OS)

If you prefer running from a terminal instead of the desktop icon:
```bash
npm install --legacy-peer-deps
npm run build
NODE_ENV=production npx tsx server.ts
```
*(In development mode, run `npm run dev`.)*

---

## 3. Connecting Other Devices on Your Local Network

1. Open **LocalBridge LAN** on your host machine.
2. Click **LAN Access & PIN** in the left sidebar.
3. Under **Connect Other Machines on Your Local Network**, you will see your host machine's active LAN URLs (for example `http://192.168.1.50:3000`) and scannable QR codes.
4. On any other computer or phone connected to the same router/switch/Wi-Fi:
   - Type that `http://<host-ip>:3000` address into the browser, **or**
   - Scan the QR code with a phone/tablet camera.
5. Both machines appear immediately in **Connected Devices**, and stay synchronized over WebSockets with automatic reconnect if Wi-Fi drops briefly.

---

## 4. Sharing Files Up to 10 GB (Any File Type)

- **All Formats Supported**: Share documents, PDFs, ZIP/7z/ISO archives, installers (`.exe`, `.dmg`, `.deb`, `.AppImage`), photos, videos, CAD files, or raw binaries.
- **Resumable Chunked Transfers**: Files are uploaded in **16 MB chunks** directly to the host's `data/vault/` disk folder—meaning 10 GB transfers do not exhaust browser or server RAM.
- **Pause & Resume**: Large uploads display live MB/s speed and percentage. You can **Pause** and **Resume** an active transfer, or re-drop the same file after a network interruption to resume from already-received chunks.
- **Preview & Download**: Images, PDFs, text/code/logs, audio, and video preview inline; any file downloads at full LAN wire speed.

---

## 5. Printing Over LAN (Network IP & USB Driver Printers)

LocalBridge LAN supports three ways to print across mixed Linux, macOS, and Windows machines:

1. **Host-Attached Driver Printers (USB or Local Drivers)**:
   - Any printer installed via drivers on the host PC (CUPS on Linux/macOS or Windows Print Spooler) is auto-detected. Click **Rescan Drivers** in **Printers & Queue** if you plug in a new USB printer.
2. **Workstation USB Printers on Other PCs (Print Bridge)**:
   - Most office printers only connect by USB to a single PC and lack Ethernet/Wi-Fi.
   - On the PC plugged into that USB printer, open **Printers & Queue**, download **`localbridge-print-agent.mjs`**, and run:
     ```bash
     node localbridge-print-agent.mjs --server http://<host-lan-ip>:3000
     ```
   - *(If LAN Access PIN is enabled, click **Generate Pairing Token** and append `--token <TOKEN>`.)*
   - Zero `npm install` is required on that workstation—its local driver printers immediately appear for every device on the LAN.
3. **Standalone Network IP Printers**:
   - Click **Add Network / Test Printer** to register **Raw TCP (Port 9100)** or **IPP (Port 631)** printers by IP address, and click **Test Reachability** to confirm connectivity.
4. **Print From External Apps (Adobe Acrobat Reader, Chrome, Edge, Office, Android System Print)**:
   - LocalBridge LAN includes a built-in **IPP (1.1/2.0)** and optional **Raw TCP 9100** printer gateway so every shared printer (including USB-only printers attached through the host or Print Bridge) can be added to your OS print dialog.
   - Click **Use in Apps** on any printer card in **Printers & Queue** to copy its token-protected IPP URL (`http://<host-ip>:3000/ipp/printers/<secret-token>`), download a **1-click setup script** (Windows `.bat`, macOS `.command`, Linux `.sh`), or enable a dedicated Raw TCP port (`9101+`).
   - Once registered on a client PC or Android phone, choose **`DragonGroup - <Printer>`** directly inside Adobe Acrobat Reader, Chrome, Edge, Firefox, Microsoft Word, or LibreOffice (`Ctrl+P` / `Cmd+P`). Each printer has an individual secret token so OS print spoolers work even when your workspace LAN PIN is enabled.

---

## 6. Optional LAN Access PIN Protection

- Open **LAN Access & PIN** to set a shared workspace PIN (4–32 characters).
- Once enabled, new devices and Print Bridge agents must enter the PIN (or use a generated pairing token) before accessing files or printers.
- You can update or disable the PIN anytime from **LAN Access & PIN**, or enforce one at startup via `LOCALBRIDGE_PIN=1234` in your environment.

---

## 7. Data Location, Logs & Troubleshooting

- **Stored Files**: Saved in `data/vault/` inside your project folder.
- **Temporary Chunks**: Staged in `data/staging/` during active uploads and cleaned up automatically.
- **Server Logs (Desktop Launcher)**: Written to `data/server.log` if you ever need to inspect startup output.
- **Other devices cannot reach `http://<host-ip>:3000`**:
  1. Confirm both devices are on the same LAN subnet (not a guest Wi-Fi with AP/client isolation enabled).
  2. Allow TCP port `3000` in your host OS firewall (see OS sections above).
  3. Confirm the host computer's sleep settings do not power off the machine during large 10 GB transfers.
