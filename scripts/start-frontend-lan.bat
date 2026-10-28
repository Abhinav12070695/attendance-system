@echo off
REM Serves the app over HTTPS on your Wi-Fi network so a phone can open it (Windows).
REM See README "Use the app from your phone on the same Wi-Fi".
cd /d "%~dp0..\frontend"
echo Checking frontend packages...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo npm install failed. Check the internet connection and try again.
  pause
  exit /b 1
)
echo.
echo Your computer's Wi-Fi address (IPv4) is listed below. On the phone, open https://THAT-ADDRESS:5173
ipconfig | findstr /R /C:"IPv4"
echo.
call npm run dev:lan
