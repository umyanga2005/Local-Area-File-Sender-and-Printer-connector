# Apple iPhone & iPad Connecting Guide (Native AirPrint & LAN Access)

**Product:** DragonGroup LocalBridge LAN (`v1.2.4`)  
**Default Host Address:** `http://192.168.1.250:3000`  
**Supported Devices:** iPad (iPadOS 14+) and iPhone (iOS 14+) — **Zero App Store install required**

DragonGroup LocalBridge LAN includes a built-in **Bonjour / mDNS responder (`UDP 5353`)**, **AirPrint IPP 2.0 gateway**, and **automatic Apple UNIRAST (`image/urf`) → PDF transcoder**. This lets any iPad or iPhone discover and print directly to **every printer** connected to your Host PC or bridged from Windows/macOS/Linux workstations—including USB-only laser, inkjet, and thermal printers that do not natively support AirPrint.

---

## Quick Checklist Before You Print

Make sure these 4 items are ready on your network:

| Requirement | What to Check |
| :--- | :--- |
| **1. Main Host Running** | Open **DragonGroup LocalBridge LAN** on your Main Host PC and confirm the printer appears under **Printers & Queue**. |
| **2. Same Wi-Fi / LAN** | Your iPad or iPhone must be connected to the **same router / local network** as the Host (`192.168.1.x`). Do **not** use a Guest Wi-Fi SSID (Guest networks isolate devices from LAN servers). |
| **3. Auto-Share & mDNS Active** | In **Printers & Queue**, verify the status line says **mDNS / Bonjour Active** and **AirPrint (iPad / iPhone) & Android Ready**. |
| **4. Host Firewall Open** | Allow **UDP `5353`** (mDNS/Bonjour) and **TCP `3000`** (plus **TCP `631`** if active) on the Main Host PC firewall. |

---

## Step 1 — Allow AirPrint Traffic Through Host Firewall

Run the matching command on your **Main Host computer** once so iPads and iPhones can discover printers automatically over Wi-Fi:

### Windows 10 / Windows 11 Host (Run Command Prompt as Administrator)
```bat
netsh advfirewall firewall add rule name="LocalBridge LAN HTTP 3000" dir=in action=allow protocol=TCP localport=3000
netsh advfirewall firewall add rule name="LocalBridge AirPrint 631" dir=in action=allow protocol=TCP localport=631
netsh advfirewall firewall add rule name="LocalBridge mDNS Bonjour 5353" dir=in action=allow protocol=UDP localport=5353
```

### Linux Host (Ubuntu / Debian / Kali / Mint — UFW)
```bash
sudo ufw allow 3000/tcp
sudo ufw allow 631/tcp
sudo ufw allow 5353/udp
```

### macOS Host
1. Open **System Settings → Network → Firewall → Options**.
2. Set **DragonGroup LocalBridge LAN** (or `node`) to **Allow incoming connections**.

---

## Step 2 — Print Directly From Any iPad or iPhone App (AirPrint)

No app installation or manual IP typing is required for printing:

1. Connect your iPad or iPhone to your office/home Wi-Fi (same LAN as `192.168.1.250`).
2. Open any document, webpage, or photo you want to print:
   - **Safari:** Tap the **Share** icon (square with upward arrow) → scroll down and tap **Print**.
   - **Photos:** Select one or more photos → tap **Share** → **Print**.
   - **Files / PDF Viewer / Mail:** Open the PDF or email attachment → tap **Share** (or the Reply/Action icon in Mail) → **Print**.
   - **Word / Excel / Pages / Google Docs:** Tap **More (`...`) → Print → AirPrint**.
3. On the **Print Options** screen, tap **No Printer Selected** (or **Printer**).
4. Wait 1–2 seconds for iOS/iPadOS to scan Wi-Fi; select your shared printer listed as:
   ```text
   DragonGroup - <Printer Name>
   ```
   *(For example: `DragonGroup - Canon LBP2900` or `DragonGroup - HP LaserJet`.)*
5. Choose **Copies**, **Range**, **Paper Size** (`A4` / `Letter`), **Orientation**, or **Black & White / Color** if shown.
6. Tap **Print** in the top-right corner.

> [!NOTE]
> Even if the Host has a **LAN PIN** enabled for web browsing, AirPrint works directly over the local Wi-Fi broadcast once shared printers are active. Every print job still appears cleanly inside **Printers & Queue → Recent Print Jobs** on the Host.

---

## Step 3 — Share Files & Upload From iPad / iPhone (Optional Web App)

You can also send photos, videos, PDFs, or folders (up to 10 GB) between your iPad/iPhone and Windows/Linux/macOS PCs:

1. Open **Safari** on your iPad or iPhone.
2. Go to your Host Fixed Local IP:
   ```text
   http://192.168.1.250:3000
   ```
   *(Or scan the QR code shown in **LAN Access & PIN** on the Host using the iPhone/iPad Camera app.)*
3. Enter your **LAN PIN** if PIN protection is turned on.
4. *(Recommended)* Tap **Share → Add to Home Screen** in Safari to install **DragonGroup LocalBridge LAN** as an instant app icon on your iPad or iPhone home screen.

---

## Printing to USB Printers Attached to Other Windows PCs

If your printer is plugged into a separate **Windows workstation** (not directly into the Main Host PC):

1. Install **`DragonGroup-LocalBridge-PrintAgent-1.2.4-win-x64-Setup.exe`** on that Windows PC.
2. Confirm its Host URL is set to **`http://192.168.1.250:3000`** (already pre-filled by default).
3. As soon as that Windows PC connects to the Host (status: **Connected** in the Windows System Tray), all of its local USB/driver printers automatically become available in **AirPrint** on every iPad and iPhone on the same Wi-Fi!

> [!TIP]
> Because shared client printers depend on both the **Main Host PC** and the **workstation holding the USB printer**, make sure both PCs are powered on (or wait a few seconds after boot for the Windows Print Agent `.exe` to auto-connect in the background).

---

## Troubleshooting "No AirPrint Printers Found"

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| **"No AirPrint Printers Found"** on iPad/iPhone | Router **AP Isolation / Client Isolation** is enabled, or iPad is on **Guest Wi-Fi** | Connect iPad/iPhone to the main private Wi-Fi SSID and disable *AP/Client Isolation* in router Wi-Fi settings. |
| Printers appear in Host web UI, but not in iOS **Share → Print** | Host PC firewall is blocking **UDP 5353** (mDNS) or **TCP 3000** | Run the firewall commands in **Step 1** above on the Host PC, then toggle **Auto-Share New Printers** off and back on inside **Printers & Queue**. |
| iPad sees the printer, taps **Print**, and job fails on a Windows USB printer | Target Windows PC has no silent PDF handler installed | Install lightweight **SumatraPDF** (recommended) or **Adobe Acrobat Reader** on the Windows PC physically connected to the USB printer so PDFs spool silently without dialog prompts. |
| AirPrint stops working after router reboot | Host PC received a new dynamic IP address | Configure the Host PC to use the **Fixed Local IP `192.168.1.250`** via **LAN Access & PIN** (static IP script or router DHCP reservation). |
| Printers show **"Offline"** on iPad | Windows workstation hosting the USB printer is asleep or off | Wake the Windows PC; the Print Agent `.exe` will auto-reconnect to `192.168.1.250:3000` within ~4 seconds. |

---

**Owner:** PPGIAU Karunarathna  
**Repository:** [umyanga2005/Local-Area-File-Sender-and-Printer-connector](https://github.com/umyanga2005/Local-Area-File-Sender-and-Printer-connector)
