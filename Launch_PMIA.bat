@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0runtime\Launch_PMIA_Studio.ps1"
if errorlevel 1 (
  echo.
  echo PMIA launch failed.
  pause
  exit /b 1
)
echo.
echo PMIA Studio launched in the dedicated Edge profile.
ping -n 5 127.0.0.1 >nul

