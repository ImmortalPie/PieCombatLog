@echo off
setlocal
set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"

set "BUNDLE_ZIP=%APP_DIR%\dist\PieCombatLog-Portable.zip"
if not exist "%BUNDLE_ZIP%" set "BUNDLE_ZIP=%APP_DIR%\dist\RustCombatLogHUD-Runtime-win64.zip"

set "LOCAL_APP=%LOCALAPPDATA%\PieCombatLog\app"
set "EXE_PATH=%LOCAL_APP%\PieCombatLog.exe"

if not exist "%EXE_PATH%" (
  if exist "%LOCAL_APP%\RustCombatLogHUD.exe" (
    ren "%LOCAL_APP%\RustCombatLogHUD.exe" "PieCombatLog.exe" >nul 2>&1
  )
)

if not exist "%EXE_PATH%" (
  if not exist "%BUNDLE_ZIP%" (
    echo Missing portable runtime archive in "%APP_DIR%\dist\".
    echo Download PieCombatLog-Portable.zip from Releases or place it in dist\ and try again.
    pause
    exit /b 1
  )
  echo First-time setup: extracting PieCombatLog to "%LOCAL_APP%"...
  if not exist "%LOCAL_APP%" mkdir "%LOCAL_APP%"
  tar -xf "%BUNDLE_ZIP%" -C "%LOCAL_APP%" >nul 2>&1
  if not exist "%EXE_PATH%" if not exist "%LOCAL_APP%\RustCombatLogHUD.exe" (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Force -Path '%BUNDLE_ZIP%' -DestinationPath '%LOCAL_APP%'"
  )
  if exist "%LOCAL_APP%\RustCombatLogHUD.exe" if not exist "%EXE_PATH%" (
    ren "%LOCAL_APP%\RustCombatLogHUD.exe" "PieCombatLog.exe" >nul 2>&1
  )
)

if not exist "%EXE_PATH%" (
  echo Failed to extract PieCombatLog. Press any key to close.
  pause >nul
  exit /b 1
)

rem Mirror latest app source files from this folder into the local SSD install (<0.1s)
if exist "%APP_DIR%\src" (
  if not exist "%LOCAL_APP%\resources\app\src" mkdir "%LOCAL_APP%\resources\app\src"
  robocopy "%APP_DIR%\src" "%LOCAL_APP%\resources\app\src" /MIR /NFL /NDL /NJH /NJS /NC /NS /NP >nul 2>&1
  copy /Y "%APP_DIR%\package.json" "%LOCAL_APP%\resources\app\package.json" >nul
)

start "" "%EXE_PATH%"
