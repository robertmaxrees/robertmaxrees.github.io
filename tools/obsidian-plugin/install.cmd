@echo off
setlocal

set "PLUGIN_SRC=%~dp0"
set "VAULT_DIR=%~1"

if "%VAULT_DIR%"=="" (
  if not "%OBSIDIAN_VAULT%"=="" (
    set "VAULT_DIR=%OBSIDIAN_VAULT%"
  )
)

if "%VAULT_DIR%"=="" (
  set /p "VAULT_DIR=Enter path to your Obsidian vault: "
)

if "%VAULT_DIR%"=="" (
  echo Error: Vault path is required. Usage: install.cmd "C:\path\to\vault"
  exit /b 1
)

set "VAULT_DIR=%VAULT_DIR:"=%"
set "PLUGIN_DEST=%VAULT_DIR%\.obsidian\plugins\eleventy-publisher"

if not exist "%VAULT_DIR%\.obsidian" (
  echo Error: Obsidian vault folder "%VAULT_DIR%\.obsidian" was not found.
  exit /b 1
)

if not exist "%PLUGIN_DEST%" (
  mkdir "%PLUGIN_DEST%"
  if errorlevel 1 (
    echo Error: Failed to create "%PLUGIN_DEST%".
    exit /b 1
  )
)

copy /Y "%PLUGIN_SRC%manifest.json" "%PLUGIN_DEST%\manifest.json" >nul
if errorlevel 1 (
  echo Error: Failed to copy manifest.json.
  exit /b 1
)

copy /Y "%PLUGIN_SRC%main.js" "%PLUGIN_DEST%\main.js" >nul
if errorlevel 1 (
  echo Error: Failed to copy main.js.
  exit /b 1
)

copy /Y "%PLUGIN_SRC%styles.css" "%PLUGIN_DEST%\styles.css" >nul
if errorlevel 1 (
  echo Error: Failed to copy styles.css.
  exit /b 1
)

echo Installed eleventy-publisher plugin to:
echo   %PLUGIN_DEST%
echo.
echo Next steps in Obsidian:
echo   1. Open Settings -^> Community plugins -^> Reload plugins (or restart Obsidian).
echo   2. Enable "Eleventy Publisher".
echo   3. Open Settings -^> Eleventy Publisher and set "Site repository path" to your local clone.
echo   4. Optionally bind a hotkey to "Eleventy Publisher: Preview or publish current note to robertmaxrees.com".

endlocal
