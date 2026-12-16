@echo off
setlocal EnableExtensions
cd /d "%~dp0"

echo ============================================================
echo  DragonGroup LocalBridge LAN - Windows (.exe) Builder
echo ============================================================

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js 20+ is required to package the desktop installer.
  pause
  exit /b 1
)

echo [1/3] Installing desktop packager dependencies...
call npm install
if errorlevel 1 exit /b 1

echo [2/3] Building frontend and bundling backend...
node scripts\prepare-bundle.mjs
if errorlevel 1 exit /b 1

echo [3/3] Packaging Windows Setup (.exe)...
call npx electron-builder --win nsis
if errorlevel 1 exit /b 1

echo.
echo Done! Windows Setup (.exe) created inside:
echo   %cd%\release\
dir /b release
pause
