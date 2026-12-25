@echo off
setlocal
set "WEB_ROOT=%~dp0"
set "FRONTEND_DIR=%WEB_ROOT%frontend"

if /I "%~1"=="--skip-build" (
  echo [Skip] Skipping frontend build...
  cd /d "%WEB_ROOT%"
  go run ./cmd/flintway-web
  exit /b %ERRORLEVEL%
)

echo [1/2] Building frontend (npm run build)...
cd /d "%FRONTEND_DIR%" || exit /b 1
if not exist "node_modules" (
  echo Installing frontend dependencies...
  call npm install || exit /b 1
)
call npm run build || (
  echo [ERROR] Frontend build failed! Stopping.
  exit /b 1
)

echo [2/2] Starting Flintway Web server...
cd /d "%WEB_ROOT%" || exit /b 1
go run ./cmd/flintway-web
exit /b %ERRORLEVEL%
