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
  echo Node.js 20+ is required on the host PC.
  echo Install quickly via PowerShell:
  echo   winget install OpenJS.NodeJS.LTS
  echo Or download from https://nodejs.org
  pause
  exit /b 1
)

cd /d "%APP_DIR%"

if not exist "node_modules" (
  echo [1/4] Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo Failed to install npm dependencies.
    pause
    exit /b 1
  )
) else (
  echo [1/4] Dependencies already installed.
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
  echo   start "LocalBridge LAN Server" /min cmd /c "node "%APP_DIR%\server.ts" > "%APP_DIR%\data\server.log" 2>&1"
  echo   timeout /t 2 /nobreak ^>nul
  echo ^)
  echo start "" "http://localhost:3000"
) > "%APP_DIR%\launch-windows.bat"

(
  echo Set WshShell = CreateObject^("WScript.Shell"^)
  echo WshShell.Run """" ^& "%APP_DIR%\launch-windows.bat" ^& """", 0, False
) > "%APP_DIR%\start-localbridge.vbs"

echo [4/4] Creating Desktop shortcut...
powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\LocalBridge LAN.lnk'); $s.TargetPath = 'wscript.exe'; $s.Arguments = '//B \""%APP_DIR%\start-localbridge.vbs\""'; $s.WorkingDirectory = '%APP_DIR%'; $s.Description = 'Launch LocalBridge LAN File & Print Hub'; $s.Save()"

echo.
echo Installation complete!
echo   - Double-click 'LocalBridge LAN' on your Desktop to start and open the app.
echo   - If Windows Defender Firewall prompts on first run, allow Private networks.
echo   - Optional firewall command (Run as Administrator):
echo       netsh advfirewall firewall add rule name="LocalBridge LAN 3000" dir=in action=allow protocol=TCP localport=3000
pause
