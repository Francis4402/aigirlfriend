@echo off
setlocal
title Yuna - Local AI
pushd "%~dp0" || goto failed
set "TEMP=%CD%\storage\app\private\temp"
set "TMP=%TEMP%"
if not exist "%TEMP%" mkdir "%TEMP%" || goto failed
where.exe node.exe >nul 2>&1 || (
    echo Install Node.js 24 and reopen this launcher.
    goto failed
)
node.exe assistant\launch.mjs
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo See assistant\README.md for setup instructions.
pause
exit /b 1
