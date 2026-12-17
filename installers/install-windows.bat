@echo off
setlocal enabledelayedexpansion

REM LocalBridge LAN — One-Click Windows Installer & Desktop Shortcut Setup

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"

if exist "%SCRIPT_DIR%\package.json" (
  set "APP_DIR=%SCRIPT_DIR%"
) else if exist "%SCRIPT_DIR%\..\package.json" (
  for %%I in ("%SCRIPT_DIR%\..") do set "APP_DIR=%%~fI"
) else (
  echo Error: Run this installer from inside the exported LocalBridge LAN project folder.
  pause
  exit /b 1
)

echo ==================================================
echo   LocalBridge LAN - Windows Setup
echo   Project directory: %APP_DIR%
echo ==================================================

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js 20+ not found. Installing Node.js LTS automatically without winget...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; $arch = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }; $idx = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 20; $lts = $idx | Where-Object { $_.lts -ne $false } | Select-Object -First 1; $ver = $lts.version; $msiUrl = \"https://nodejs.org/dist/$ver/node-$ver-$arch.msi\"; $out = Join-Path $env:TEMP \"node-$ver-$arch.msi\"; Write-Host \"Downloading $msiUrl ...\"; try { curl.exe -fSL --connect-timeout 20 $msiUrl -o $out } catch { Invoke-WebRequest -UseBasicParsing -Uri $msiUrl -OutFile $out }; if (-not (Test-Path $out)) { throw 'Download failed' }; $p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', $out, '/qn', '/norestart') -Wait -PassThru; if ($p.ExitCode -ne 0) { Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', $out, '/passive', '/norestart') -Wait }"
  set "PATH=%PATH%;%ProgramFiles%\nodejs;%ProgramFiles(x86)%\nodejs;%LOCALAPPDATA%\Programs\nodejs"
  where node >nul 2>nul
  if errorlevel 1 (
    echo Could not verify Node.js automatically. Please install Node.js LTS from https://nodejs.org/ and re-run.
    pause
    exit /b 1
  )
)

cd /d "%APP_DIR%"

echo [1/4] Installing dependencies...
call npm install --legacy-peer-deps
if errorlevel 1 (
  echo Failed to install npm dependencies.
  pause
  exit /b 1
)

echo [2/4] Building production web UI...
call npm run build
if errorlevel 1 (
  echo Build failed.
  pause
  exit /b 1
)

if not exist "%APP_DIR%\data" mkdir "%APP_DIR%\data"

echo [3/4] Creating one-click Windows launcher...
(
  echo @echo off
  echo cd /d "%APP_DIR%"
  echo set NODE_ENV=production
  echo set PORT=3000
  echo powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 1 ^| Out-Null; exit 0 } catch { exit 1 }"
  echo if errorlevel 1 ^(
  echo   start "LocalBridge LAN Server" /min cmd /c "node "%APP_DIR%\node_modules\tsx\dist\cli.mjs" "%APP_DIR%\server.ts" > "%APP_DIR%\data\server.log" 2>&1"
  echo   timeout /t 2 /nobreak ^>nul
  echo ^)
  echo start "" "http://localhost:3000"
) > "%APP_DIR%\launch-windows.bat"

(
  echo Set WshShell = CreateObject^("WScript.Shell"^)
  echo WshShell.Run """" ^& "%APP_DIR%\launch-windows.bat" ^& """", 0, False
) > "%APP_DIR%\start-localbridge.vbs"

echo [4/4] Creating Desktop shortcut with DragonGroup LocalBridge icon...
powershell -NoProfile -Command "$png = '%APP_DIR%\public\pwa-512x512.png'; if (-not (Test-Path $png)) { $png = '%APP_DIR%\dist\pwa-512x512.png' }; $ico = '%APP_DIR%\localbridge-icon.ico'; try { if (Test-Path $png) { Add-Type -AssemblyName System.Drawing; $src = [System.Drawing.Bitmap]::FromFile($png); $bmp = New-Object System.Drawing.Bitmap(256, 256); $g = [System.Drawing.Graphics]::FromImage($bmp); $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; $g.DrawImage($src, 0, 0, 256, 256); $g.Dispose(); $src.Dispose(); $ms = New-Object System.IO.MemoryStream; $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose(); $pngBytes = $ms.ToArray(); $ms.Dispose(); $fs = [System.IO.File]::Open($ico, [System.IO.FileMode]::Create); $bw = New-Object System.IO.BinaryWriter($fs); $bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]1); $bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]$pngBytes.Length); $bw.Write([uint32]22); $bw.Write($pngBytes); $bw.Close(); $fs.Close(); } } catch {}; $ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\DragonGroup LocalBridge LAN.lnk'); $s.TargetPath = 'wscript.exe'; $s.Arguments = '//B \""%APP_DIR%\start-localbridge.vbs\""'; $s.WorkingDirectory = '%APP_DIR%'; $s.Description = 'Launch DragonGroup LocalBridge LAN File & Print Hub'; if (Test-Path $ico) { $s.IconLocation = $ico + ',0' }; $s.Save()"

echo.
echo Installation complete!
echo   - Double-click 'DragonGroup LocalBridge LAN' on your Desktop to start and open the app.
echo   - Default Fixed Local IP preset: 192.168.1.250 (port 3000).
echo   - If Windows Defender Firewall prompts on first run, allow Private networks.
echo   - Optional firewall command (Run as Administrator):
echo       netsh advfirewall firewall add rule name="LocalBridge LAN 3000" dir=in action=allow protocol=TCP localport=3000
pause
