@echo off
REM Builds "Garage System.exe" again from the program files in this folder,
REM so the Desktop icon starts the newest version. Run it after the program changes.
cd /d "%~dp0"
where bun >nul 2>&1
if errorlevel 1 (
  echo Bun is not installed on this computer. Install it from https://bun.sh, then run this file again.
  pause
  exit /b 1
)
tasklist /FI "IMAGENAME eq Garage System.exe" | find /I "Garage System.exe" >nul
if not errorlevel 1 (
  echo Garage System.exe is open. Close its black window first, then run this file again.
  pause
  exit /b 1
)
echo Building the desktop program. This takes under a minute...
if exist "Garage System.exe" move /y "Garage System.exe" "Garage System old.exe" >nul
bun build --compile server.js --outfile "Garage System.exe"
if not exist "Garage System.exe" (
  echo The build did not work. The previous program is put back.
  if exist "Garage System old.exe" move /y "Garage System old.exe" "Garage System.exe" >nul
  pause
  exit /b 1
)
if exist "Garage System old.exe" del "Garage System old.exe"
echo.
echo Done. The Desktop icon now starts the newest version.
pause
