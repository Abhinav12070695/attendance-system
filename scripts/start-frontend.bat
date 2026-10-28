@echo off
REM Starts the React frontend on http://localhost:5173 (Windows).
REM npm install runs every time: it takes a few seconds when nothing changed, and it
REM installs new packages automatically after you update the project.
cd /d "%~dp0..\frontend"
echo Checking frontend packages...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo npm install failed. Check the internet connection and try again.
  pause
  exit /b 1
)
call npm run dev
