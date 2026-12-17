@echo off
setlocal
title Build DragonGroup Windows Print Agent (.exe)

cd /d "%~dp0"
echo ====================================================================
echo   DragonGroup LocalBridge Print Agent - Windows (.exe) Builder
echo ====================================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo ERROR: Node.js 20+ is required on the BUILD machine to compile the .exe.
    echo Download from https://nodejs.org/ and run this script again.
    pause
    exit /b 1
)

echo [1/3] Preparing tray icons and agent version...
call node scripts\prepare-agent.mjs
if errorlevel 1 (
    echo ERROR: Failed to prepare print agent resources.
    pause
    exit /b 1
)

echo.
echo [2/3] Installing Electron packager dependencies...
call npm install
if errorlevel 1 (
    echo ERROR: npm install failed inside windows-print-agent.
    pause
    exit /b 1
)

echo.
echo [3/3] Compiling DragonGroup-LocalBridge-PrintAgent-Setup.exe...
call npx electron-builder --win nsis
if errorlevel 1 (
    echo ERROR: electron-builder failed to package the Windows installer.
    pause
    exit /b 1
)

echo.
echo ====================================================================
echo   SUCCESS! Installer generated in:
echo   %~dp0release\
echo ====================================================================
dir /b release\*.exe 2>nul
echo.
pause
