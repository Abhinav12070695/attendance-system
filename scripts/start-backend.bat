@echo off
REM Starts the FastAPI backend on http://127.0.0.1:8000 (Windows).
REM Run setup first: see README "Step 3".
cd /d "%~dp0..\backend"
if not exist ".venv\Scripts\python.exe" (
  echo The backend virtual environment is missing. Follow README Step 3 first.
  pause
  exit /b 1
)
if not exist ".env" (
  echo backend\.env is missing. From the project folder run:  python scripts\setup_env.py
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8000
