@echo off
setlocal
REM Aethelgard Local Environment Manager Launcher (ADM-01A)
REM Double-click from Windows Explorer or invoke from any working directory.
REM Does not require Administrator privileges or machine-wide PowerShell execution policy changes.

set "REPO_DIR=%~dp0"
if "%REPO_DIR:~-1%"=="\" set "REPO_DIR=%REPO_DIR:~0,-1%"

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found on PATH. Install Node.js 24+ and retry.
  pause
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%REPO_DIR%\scripts\launcher-menu.ps1" -RepoDir "%REPO_DIR%"
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo [ERROR] Environment Manager exited with code %EXIT_CODE%.
  pause
)
endlocal & exit /b %EXIT_CODE%
