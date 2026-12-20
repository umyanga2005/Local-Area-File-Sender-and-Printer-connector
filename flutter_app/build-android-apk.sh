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
PROGUARD_PATH="android/app/proguard-rules.pro"
RES_DIR="android/app/src/main/res"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# 1. Preserve manifest, network config, proguard rules, launcher icons, and any custom Gradle SDK config
cp "$MANIFEST_PATH" "$TMP_DIR/AndroidManifest.xml"
cp "$NET_CFG_PATH" "$TMP_DIR/network_security_config.xml"
if [ -f "$PROGUARD_PATH" ]; then
  cp "$PROGUARD_PATH" "$TMP_DIR/proguard-rules.pro"
fi
if [ -d "$RES_DIR" ]; then
  mkdir -p "$TMP_DIR/res_backup"
  cp -R "$RES_DIR/." "$TMP_DIR/res_backup/"
fi

echo "Preparing Android Gradle wrapper..."
flutter create . --platforms=android --org com.dragongroup.localbridge --project-name dragongroup_localbridge_mobile

# Restore preserved AndroidManifest, network_security_config, and branded launcher icons
mkdir -p "$RES_DIR/xml"
cp "$TMP_DIR/AndroidManifest.xml" "$MANIFEST_PATH"
cp "$TMP_DIR/network_security_config.xml" "$NET_CFG_PATH"
if [ -f "$TMP_DIR/proguard-rules.pro" ]; then
  cp "$TMP_DIR/proguard-rules.pro" "$PROGUARD_PATH"
fi
if [ -d "$TMP_DIR/res_backup" ]; then
  rm -f "$RES_DIR"/mipmap-*/ic_launcher.webp || true
  cp -R "$TMP_DIR/res_backup/." "$RES_DIR/"
fi

# 2. Preserve compileSdk = 36 and Java 21 in the application Gradle build file
APP_GRADLE_KTS="android/app/build.gradle.kts"
APP_GRADLE="android/app/build.gradle"

patch_app_gradle() {
  local file="$1"
  local tmp_out="$TMP_DIR/$(basename "$file").patched"
  awk '
    {
      line = $0
      if (line ~ /^[[:space:]]*compileSdk[[:space:]]*=/) {
        sub(/compileSdk[[:space:]]*=.*$/, "compileSdk = 36", line)
      } else if (line ~ /^[[:space:]]*compileSdkVersion[[:space:]]+/) {
        sub(/compileSdkVersion[[:space:]]+.*$/, "compileSdk = 36", line)
      } else if (line ~ /^[[:space:]]*compileSdk[[:space:]]+flutter\.compileSdkVersion/) {
        sub(/compileSdk[[:space:]]+flutter\.compileSdkVersion/, "compileSdk = 36", line)
      } else if (line ~ /^[[:space:]]*targetSdk[[:space:]]*=/) {
        sub(/targetSdk[[:space:]]*=.*$/, "targetSdk = 36", line)
      } else if (line ~ /^[[:space:]]*targetSdkVersion[[:space:]]+/) {
        sub(/targetSdkVersion[[:space:]]+.*$/, "targetSdk = 36", line)
      } else if (line ~ /JavaVersion\.VERSION_/) {
        gsub(/JavaVersion\.VERSION_[0-9_]+/, "JavaVersion.VERSION_21", line)
      } else if (line ~ /JvmTarget\.JVM_/) {
        gsub(/JvmTarget\.JVM_[0-9_]+/, "JvmTarget.JVM_21", line)
      } else if (line ~ /jvmTarget[[:space:]]*=[[:space:]]*["'\''](1\.8|11|17)["'\'']/) {
        gsub(/["'\''](1\.8|11|17)["'\'']/, "\"21\"", line)
      }
      print line
    }
  ' "$file" > "$tmp_out"
  mv "$tmp_out" "$file"
}

if [ -f "$APP_GRADLE_KTS" ]; then
  patch_app_gradle "$APP_GRADLE_KTS"
  echo "Verified Android app Gradle config ($APP_GRADLE_KTS): compileSdk = 36, Java 21"
elif [ -f "$APP_GRADLE" ]; then
  patch_app_gradle "$APP_GRADLE"
  echo "Verified Android app Gradle config ($APP_GRADLE): compileSdk = 36, Java 21"
fi

# 3. Clean stale artifacts, fetch packages, and validate dependency compatibility automatically
echo "Cleaning build cache and fetching Flutter packages..."
flutter clean
flutter pub get

echo "Checking file_picker & lifecycle dependency compatibility..."
flutter pub deps | grep -E 'file_picker|flutter_plugin_android_lifecycle' || true

FILE_PICKER_DIR="$(dart -e '
import "dart:convert";
import "dart:io";
void main() {
  final f = File(".dart_tool/package_config.json");
  if (!f.existsSync()) exit(1);
  final data = jsonDecode(f.readAsStringSync()) as Map<String, dynamic>;
  for (final pkg in (data["packages"] as List)) {
    if (pkg["name"] == "file_picker") {
      stdout.write(Uri.parse(pkg["rootUri"] as String).toFilePath());
      exit(0);
    }
  }
  exit(1);
}
' 2>/dev/null || true)"

if [ -z "$FILE_PICKER_DIR" ]; then
  PUB_CACHE_DIR="${PUB_CACHE:-$HOME/.pub-cache}"
  FILE_PICKER_DIR="$(ls -d "$PUB_CACHE_DIR"/hosted/pub.dev/file_picker-* 2>/dev/null | sort -V | tail -n 1 || true)"
fi

if [ -n "$FILE_PICKER_DIR" ]; then
  FP_GRADLE=""
  if [ -f "${FILE_PICKER_DIR%/}/android/build.gradle" ]; then
    FP_GRADLE="${FILE_PICKER_DIR%/}/android/build.gradle"
  elif [ -f "${FILE_PICKER_DIR%/}/android/build.gradle.kts" ]; then
    FP_GRADLE="${FILE_PICKER_DIR%/}/android/build.gradle.kts"
  fi

  if [ -n "$FP_GRADLE" ]; then
    echo "Checking $FP_GRADLE:"
    grep -n 'compileSdk' "$FP_GRADLE" || true
    if grep -qE 'compileSdk(Version)?[[:space:]=]+3[0-4]' "$FP_GRADLE"; then
      echo "Error: Incompatible cached file_picker Android SDK configuration detected ($FP_GRADLE)."
      echo "Run: flutter pub add 'file_picker:^10.3.10' && flutter pub upgrade file_picker"
      exit 1
    fi
    if ! grep -qE 'compileSdk[[:space:]=]+(flutter\.compileSdkVersion|36)' "$FP_GRADLE"; then
      echo "Warning: Unexpected compileSdk setting in $FP_GRADLE. Expected 'compileSdk flutter.compileSdkVersion'."
    fi
  fi
fi

# 4. Pre-build Dart verification gate (fails in seconds before Gradle/NDK download)
if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  GIT_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  GIT_REF="${GITHUB_REF:-$(git symbolic-ref --short HEAD 2>/dev/null || git describe --tags --exact-match 2>/dev/null || echo detached)}"
  echo "Source revision: ${GIT_REF} (${GIT_SHA})"
fi

echo "Running fast-fail Dart pre-build check (flutter analyze)..."
flutter analyze --no-fatal-infos --no-fatal-warnings

echo "Building release Android APK..."
flutter build apk --release

OUT_APK="build/app/outputs/flutter-apk/app-release.apk"
if [ ! -f "$OUT_APK" ]; then
  echo "Error: Expected release APK not found at $OUT_APK"
  exit 1
fi

ls -lh "$OUT_APK"
cp "$OUT_APK" "./DragonGroup-LocalBridge-LAN.apk"
echo "APK built successfully: $(pwd)/DragonGroup-LocalBridge-LAN.apk"
echo "Clients on your Wi-Fi can also download this APK directly from the Main Host web interface."
