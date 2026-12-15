@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

where flutter >nul 2>nul
if errorlevel 1 (
  echo Error: Flutter SDK is not installed or not in PATH.
  echo Install Flutter from https://docs.flutter.dev/get-started/install and try again.
  pause
  exit /b 1
)

set "TMP_DIR=%TEMP%\lb_android_backup_%RANDOM%"
mkdir "%TMP_DIR%"
copy /y "android\app\src\main\AndroidManifest.xml" "%TMP_DIR%\AndroidManifest.xml" >nul
copy /y "android\app\src\main\res\xml\network_security_config.xml" "%TMP_DIR%\network_security_config.xml" >nul

echo Preparing Android Gradle wrapper...
call flutter create . --platforms=android --org com.dragongroup.localbridge --project-name dragongroup_localbridge_mobile

if not exist "android\app\src\main\res\xml" mkdir "android\app\src\main\res\xml"
copy /y "%TMP_DIR%\AndroidManifest.xml" "android\app\src\main\AndroidManifest.xml" >nul
copy /y "%TMP_DIR%\network_security_config.xml" "android\app\src\main\res\xml\network_security_config.xml" >nul
rmdir /s /q "%TMP_DIR%"

echo Fetching Flutter packages...
call flutter pub get
if errorlevel 1 exit /b 1

echo Building release Android APK...
call flutter build apk --release
if errorlevel 1 exit /b 1

if exist "build\app\outputs\flutter-apk\app-release.apk" (
  copy /y "build\app\outputs\flutter-apk\app-release.apk" "DragonGroup-LocalBridge-LAN.apk" >nul
  echo.
  echo APK built successfully: %cd%\DragonGroup-LocalBridge-LAN.apk
  echo Clients on your Wi-Fi can also download this APK directly from the Main Host web interface.
)
pause
