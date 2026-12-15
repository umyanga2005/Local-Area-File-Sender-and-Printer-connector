#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v flutter >/dev/null 2>&1; then
  echo "Error: Flutter SDK is not installed or not in PATH."
  echo "Install Flutter from https://docs.flutter.dev/get-started/install and re-run this script."
  exit 1
fi

MANIFEST_PATH="android/app/src/main/AndroidManifest.xml"
NET_CFG_PATH="android/app/src/main/res/xml/network_security_config.xml"
TMP_DIR="$(mktemp -d)"

cp "$MANIFEST_PATH" "$TMP_DIR/AndroidManifest.xml"
cp "$NET_CFG_PATH" "$TMP_DIR/network_security_config.xml"

echo "Preparing Android Gradle wrapper..."
flutter create . --platforms=android --org com.dragongroup.localbridge --project-name dragongroup_localbridge_mobile

mkdir -p android/app/src/main/res/xml
cp "$TMP_DIR/AndroidManifest.xml" "$MANIFEST_PATH"
cp "$TMP_DIR/network_security_config.xml" "$NET_CFG_PATH"
rm -rf "$TMP_DIR"

echo "Fetching Flutter packages..."
flutter pub get

echo "Building release Android APK..."
flutter build apk --release

OUT_APK="build/app/outputs/flutter-apk/app-release.apk"
if [ -f "$OUT_APK" ]; then
  cp "$OUT_APK" "./DragonGroup-LocalBridge-LAN.apk"
  echo "APK built successfully: $(pwd)/DragonGroup-LocalBridge-LAN.apk"
  echo "Clients on your Wi-Fi can also download this APK directly from the Main Host web interface."
fi
