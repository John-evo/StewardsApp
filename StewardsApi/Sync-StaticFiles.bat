@echo off
cd /d "%~dp0"
REM The web app is edited in StewardsApi\wwwroot. The shared evo-*.js files are synced into the repo root from evo-pwa-shell
REM (Sync-To-Apps.ps1); this copies those root copies into wwwroot so a publish always ships the latest shared code.
echo Syncing shared evo-*.js from the repo root into wwwroot...
for %%f in (evo-native.js evo-env.js evo-auth.js evo-event.js evo-install.js evo-open.js evo-update.js evo-sw.js) do (
  if exist "..\%%f" copy /Y "..\%%f" "wwwroot\%%f" >nul 2>&1
)
echo Done.
