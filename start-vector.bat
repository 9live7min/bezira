@echo off
setlocal
chcp 65001 >nul 2>&1

set "VECTOR_ROOT=%~dp0"
set "LAUNCH_SCRIPT=%VECTOR_ROOT%scripts\start-windows.ps1"

if not exist "%LAUNCH_SCRIPT%" (
  echo [Vector] ERROR: Missing launcher script "%LAUNCH_SCRIPT%".
  exit /b 1
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%LAUNCH_SCRIPT%" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo [Vector] Launcher exited with code %EXIT_CODE%.
  echo %CMDCMDLINE% | find /i "/c" >nul 2>&1
  if not errorlevel 1 (
    pause
  )
)

exit /b %EXIT_CODE%
