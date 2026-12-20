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

set "MANIFEST_PATH=android\app\src\main\AndroidManifest.xml"
set "NET_CFG_PATH=android\app\src\main\res\xml\network_security_config.xml"
set "PROGUARD_PATH=android\app\proguard-rules.pro"
set "RES_DIR=android\app\src\main\res"
set "TMP_DIR=%TEMP%\lb_android_backup_%RANDOM%"
mkdir "%TMP_DIR%"

copy /y "%MANIFEST_PATH%" "%TMP_DIR%\AndroidManifest.xml" >nul
copy /y "%NET_CFG_PATH%" "%TMP_DIR%\network_security_config.xml" >nul
if exist "%PROGUARD_PATH%" (
  copy /y "%PROGUARD_PATH%" "%TMP_DIR%\proguard-rules.pro" >nul
)
if exist "%RES_DIR%" (
  mkdir "%TMP_DIR%\res_backup"
  xcopy /e /i /y "%RES_DIR%" "%TMP_DIR%\res_backup" >nul
)

echo Preparing Android Gradle wrapper...
call flutter create . --platforms=android --org com.dragongroup.localbridge --project-name dragongroup_localbridge_mobile

if not exist "%RES_DIR%\xml" mkdir "%RES_DIR%\xml"
copy /y "%TMP_DIR%\AndroidManifest.xml" "%MANIFEST_PATH%" >nul
copy /y "%TMP_DIR%\network_security_config.xml" "%NET_CFG_PATH%" >nul
if exist "%TMP_DIR%\proguard-rules.pro" (
  copy /y "%TMP_DIR%\proguard-rules.pro" "%PROGUARD_PATH%" >nul
)
if exist "%TMP_DIR%\res_backup" (
  for /d %%D in ("%RES_DIR%\mipmap-*") do (
    if exist "%%~fD\ic_launcher.webp" del /q "%%~fD\ic_launcher.webp" >nul 2>nul
  )
  xcopy /e /i /y "%TMP_DIR%\res_backup" "%RES_DIR%" >nul
)
rmdir /s /q "%TMP_DIR%"

echo Enforcing compileSdk = 36 and Java 21...
powershell -NoProfile -Command "foreach ($f in @('android\app\build.gradle.kts','android\app\build.gradle')) { if (Test-Path $f) { $c = Get-Content -Raw $f; $c = [regex]::Replace($c, '(?m)^(\s*)compileSdk\s*=.*$', '$1compileSdk = 36'); $c = [regex]::Replace($c, '(?m)^(\s*)compileSdkVersion\s+.*$', '$1compileSdk = 36'); $c = [regex]::Replace($c, '(?m)^(\s*)compileSdk\s+flutter\.compileSdkVersion', '$1compileSdk = 36'); $c = [regex]::Replace($c, '(?m)^(\s*)targetSdk\s*=.*$', '$1targetSdk = 36'); $c = [regex]::Replace($c, '(?m)^(\s*)targetSdkVersion\s+.*$', '$1targetSdk = 36'); $c = [regex]::Replace($c, 'JavaVersion\.VERSION_[0-9_]+', 'JavaVersion.VERSION_21'); $c = [regex]::Replace($c, 'JvmTarget\.JVM_[0-9_]+', 'JvmTarget.JVM_21'); $c = [regex]::Replace($c, 'jvmTarget\s*=\s*[''""](1\.8|11|17)[''""]', 'jvmTarget = \"21\"'); Set-Content -Path $f -Value $c -NoNewline; Write-Host ('Verified ' + $f + ': compileSdk = 36, Java 21') } }"

echo Cleaning build cache and fetching Flutter packages...
call flutter clean
if errorlevel 1 exit /b 1

call flutter pub get
if errorlevel 1 exit /b 1

echo Checking file_picker and lifecycle dependency compatibility...
powershell -NoProfile -Command "$deps = flutter pub deps | Out-String; $deps -split \"`n\" | Where-Object { $_ -match 'file_picker|flutter_plugin_android_lifecycle' } | ForEach-Object { Write-Host $_.TrimEnd() }; if (Test-Path '.dart_tool\package_config.json') { $cfg = Get-Content -Raw '.dart_tool\package_config.json' | ConvertFrom-Json; $fp = $cfg.packages | Where-Object { $_.name -eq 'file_picker' } | Select-Object -First 1; if ($fp) { $fpDir = ([uri]$fp.rootUri).LocalPath; $fpGradle = Join-Path $fpDir 'android\build.gradle'; if (-not (Test-Path $fpGradle)) { $fpGradle = Join-Path $fpDir 'android\build.gradle.kts' }; if (Test-Path $fpGradle) { Write-Host ('Checking ' + $fpGradle + ':'); Select-String -Path $fpGradle -Pattern 'compileSdk' | ForEach-Object { Write-Host ('  ' + $_.LineNumber + ': ' + $_.Line.Trim()) }; $txt = Get-Content -Raw $fpGradle; if ($txt -match 'compileSdk(Version)?[\s=]+3[0-4]') { Write-Error 'Incompatible cached file_picker Android SDK configuration detected. Run: flutter pub add file_picker:^10.3.10'; exit 1 } } } }"
if errorlevel 1 (
  pause
  exit /b 1
)

echo Building release Android APK...
call flutter build apk --release
if errorlevel 1 (
  pause
  exit /b 1
)

set "OUT_APK=build\app\outputs\flutter-apk\app-release.apk"
if not exist "%OUT_APK%" (
  echo Error: Expected release APK not found at %OUT_APK%
  pause
  exit /b 1
)

dir "%OUT_APK%"
copy /y "%OUT_APK%" "DragonGroup-LocalBridge-LAN.apk" >nul
echo.
echo APK built successfully: %cd%\DragonGroup-LocalBridge-LAN.apk
echo Clients on your Wi-Fi can also download this APK directly from the Main Host web interface.
pause
