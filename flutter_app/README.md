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
1. Install Flutter SDK (`>= 3.4.0`, stable channel) and **Java 21** (`compileSdk = 36`).
2. Run the automated APK builder (`./build-android-apk.sh` on Linux/macOS or `build-android-apk.bat` on Windows). It automatically:
   - Preserves `AndroidManifest.xml`, `network_security_config.xml`, and the branded DragonGroup launcher icons.
   - Enforces `compileSdk = 36`, `targetSdk = 36`, and `JavaVersion.VERSION_21`.
   - Validates that `file_picker` (`^10.3.10`) and `flutter_plugin_android_lifecycle` declare `compileSdk flutter.compileSdkVersion` rather than a hardcoded older SDK version (without editing `.pub-cache`).
   - Runs `flutter clean`, `flutter pub get`, and `flutter build apk --release`, outputting `DragonGroup-LocalBridge-LAN.apk`.
3. For manual development runs on a connected phone:
   ```bash
   flutter pub get
   flutter analyze
   flutter test
   flutter run
   ```
