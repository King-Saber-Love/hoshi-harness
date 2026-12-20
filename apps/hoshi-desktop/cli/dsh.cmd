@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE=1"
set "DSH_HOME_NONBLANK="
if defined DSH_HOME for /f "tokens=*" %%H in ("%DSH_HOME%") do set "DSH_HOME_NONBLANK=%%H"
if not defined DSH_HOME_NONBLANK set "DSH_HOME=%USERPROFILE%\.hoshi"
set "DSH_AGENTS_HOME_NONBLANK="
if defined DSH_AGENTS_HOME for /f "tokens=*" %%A in ("%DSH_AGENTS_HOME%") do set "DSH_AGENTS_HOME_NONBLANK=%%A"
if not defined DSH_AGENTS_HOME_NONBLANK set "DSH_AGENTS_HOME=%USERPROFILE%\.hoshi-agents"
"%~dp0..\..\..\..\Hoshi Harness.exe" --expose-internals "%~dp0..\..\..\app.asar\dsh\node_modules\@deepseek-ai\hoshi-desktop-host\lib\cli.js" %*
exit /b %errorlevel%
