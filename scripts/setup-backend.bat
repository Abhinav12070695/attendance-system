@echo off
REM One-time backend setup (Windows). Safe to run again: it never deletes data,
REM never replaces an existing backend\.env and only adds missing database indexes.
REM   1. creates backend\.venv with Python 3.12 (if missing)
REM   2. installs the Python packages (about 1 GB the first time)
REM   3. creates backend\.env with random secrets (if missing)
REM   4. prepares the MongoDB database (MongoDB must be running)
cd /d "%~dp0..\backend"

if not exist ".venv\Scripts\python.exe" (
  echo Creating the Python virtual environment...
  py -3.12 -m venv .venv
  if errorlevel 1 (
    echo Could not create it. Install Python 3.12 from python.org, then run this again.
    pause
    exit /b 1
  )
)

echo Installing Python packages. The first time this downloads about 1 GB...
".venv\Scripts\python.exe" -m pip install -r requirements.txt -r requirements-face.txt
if errorlevel 1 (
  echo Package installation failed. Check the internet connection and run this again.
  pause
  exit /b 1
)

cd /d "%~dp0.."
"backend\.venv\Scripts\python.exe" scripts\setup_env.py
"backend\.venv\Scripts\python.exe" scripts\init_db.py
if errorlevel 1 (
  echo Database setup failed. Is the MongoDB service running?
  pause
  exit /b 1
)
echo.
echo Backend setup complete. Start the app with scripts\start-backend.bat and scripts\start-frontend.bat
echo or, in VS Code, Terminal ^> Run Task ^> Start app.
