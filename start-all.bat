@echo off
REM Starts the whole app on Windows: backend and frontend in two windows, then opens the browser.
REM First time only: run scripts\setup-backend.bat (MongoDB must be running).
REM To stop: close the two windows (or press Ctrl+C in each).
cd /d "%~dp0"
if not exist "backend\.venv\Scripts\python.exe" (
  echo The backend is not set up yet. Running scripts\setup-backend.bat first...
  call scripts\setup-backend.bat
  if errorlevel 1 exit /b 1
)
start "Field Attendance - backend" cmd /k scripts\start-backend.bat
start "Field Attendance - frontend" cmd /k scripts\start-frontend.bat
echo Waiting for the app to start...
REM Poll the frontend for up to about 2 minutes, then open the browser.
for /l %%i in (1,1,60) do (
  powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://localhost:5173 | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1 && goto open
  timeout /t 2 /nobreak >nul
)
:open
start "" http://localhost:5173
echo The app is running at http://localhost:5173 . Close the two server windows to stop it.
