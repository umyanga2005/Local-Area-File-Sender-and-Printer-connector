# DragonGroup LocalBridge LAN — Mobile Client (Flutter)

Client-only Flutter mobile companion for **DragonGroup LocalBridge LAN** (`Owner: PPGIAU Karunarathna`).

## Features (Client-Only)
- **Connect to Main Host PC** over local Wi-Fi:
  - Auto-scan local `/24` LAN subnet for running hosts (`/api/health`)
  - Scan the Main Host QR code (`LAN Access & PIN`)
  - Manual Host IP & Port entry (`192.168.x.x:3000`)
- **PIN Protection**: In-memory session token authentication when the Main Host enables a LAN PIN.
- **Shared Files**:
  - **Uploaded Vault**: Streamed 8 MB resumable chunked uploads (`10 GB` max), search, category filters, inline image/text preview, download & open, and delete.
  - **Host Folders (Zero-Copy)**: Read-only folder & subfolder browsing, preview, download, and print directly from Main Host shares.
- **Printers & Queue**:
  - View Main Host & Print Bridge printers, trigger driver rescan, dispatch LAN print jobs (copies, orientation, duplex, color mode), and monitor live WebSocket queue progress.
- Host-only administration pages (*Connected Devices*, *LAN Access & PIN*, *Setup & Docs*, and host folder link/unlink controls) are excluded by design.

## Build & Run
1. Install Flutter SDK (`>= 3.4.0`).
2. Generate any missing native Android/iOS runner files once while keeping existing `lib/`, `pubspec.yaml`, `AndroidManifest.xml`, and `Info.plist`:
   ```bash
   cd flutter_app
   flutter create . --platforms=android,ios
   ```
   *(If `flutter create` overwrites `AndroidManifest.xml` or `Info.plist`, keep the LAN cleartext, camera, and local network permission keys included in this folder.)*
3. Fetch packages and launch on a phone connected to the same Wi-Fi network as your Main Host PC:
   ```bash
   flutter pub get
   flutter analyze
   flutter test
   flutter run
   ```
4. Build a release Android APK:
   ```bash
   flutter build apk --release
   ```
