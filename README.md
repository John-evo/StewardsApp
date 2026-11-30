# EvoStewards (StewardsApp)

App for stewards, medics and yarding convenors at Evo events. Built like the other Evo apps (SJ, XC, EndRider):
a .NET 8 API (`StewardsApi`) serving an offline web app (`StewardsApi/wwwroot`), the shared Aurora MySQL database,
the `evo-server-common` submodule, and the shared browser code from `evo-pwa-shell`.

Live at `https://app.evoevents.co.nz/stewardsapp` (IIS application `/stewardsapp`). Store name **EvoStewards**,
bundle id `nz.evoevents.stewards`.

## What it does now

- Sign in (password, email link, text code, event code), session tokens on every call (`STEWARDS_APP_TOKEN`).
- Current event: any event (every discipline) where you hold one of the app's roles (`tblAppRoleScreens` for
  AppCode `Stewards`), from `EventWindow.DaysBefore` (2) days before the start, NZ date. Otherwise the test event
  (`tblApps.TestEventNo`, appsettings `TestEventNo` only as a fallback) for people the shared test event rule allows.
  Not listed: the home screen says so and checks again every 30 seconds.
- Home: one **Stewards** button, which opens an empty Stewards screen. Medics and Yarding come later, each its own
  `tblAppScreens` screen and home button.
- Help per screen (`wwwroot/training/Stewards_Help.html`, Part 1 normal operation, Part 2 exceptions).
- Store groundwork: `capacitor.config.ts`, `package.json` (Capacitor 8.5.2, same versions as SJ), `index.html`
  entry page (tells the OTA updater the bundle loaded), safe-area CSS, Android Back via `evo-native.js`,
  self-hosted OTA (`POST /api/ota/latest`, bundle `wwwroot/ota/stewards-<version>.zip`). No `ios/` / `android/`
  projects yet: see `Docs/APP-STORE-PLAN.md`.

## Layout

```
StewardsApp/
  evo-*.js                 shared browser code, copied from evo-pwa-shell by its Sync-To-Apps.ps1 (do not edit here)
  evo-server-common/       shared server code (git submodule)
  capacitor.config.ts, package.json, tailwind.config.js, tailwind-src.css
  sql/01_stewards_app.sql  tblApps / tblAppScreens / tblAppRoleScreens rows (02_undo.sql)
  tests/                   jsdom tests of the real page (cd tests && npm install && npm test)
  StewardsApi/
    Program.cs             SSM secrets, shared sign-in, /api/event/current, push, OTA, /api/stewards/summary
    Services/              StewardsAppCatalog (AppCode 'Stewards'), StewardsEvent, StewardsAccess
    appsettings.template.json   copy to appsettings.json on the server (no secrets: they come from SSM /evo/*)
    Publish-Prod.ps1       builds ..\StewardsApi-Prod-<timestamp>.zip (forward-slash zip paths, OTA bundle)
    wwwroot/               StewardsApp.html, app.js, sw.js, version.json, manifest.json, training/, fonts, icons
```

## Releasing a web change

Bump the version in five places (the tests check they match): `app.js` `APP_VERSION`, `StewardsApp.html` `BUILD`
and `FALLBACK`, `version.json` `build` + `version`, and `sw.js` `CACHE_NAME`. Rebuild `tailwind.css` with
`npm run build:css` if you used new Tailwind classes.

## Build the deploy zip

```powershell
cd C:\Users\johnl\StewardsApp
git pull
git submodule update --init
cd StewardsApi
.\Publish-Prod.ps1
```

The zip lands in `C:\Users\johnl\StewardsApp\StewardsApi-Prod-YYYYMMDD-HHMMSS.zip`. It never contains
`appsettings.json` or `web.config` (the server keeps its own); it does contain `appsettings.template.json`.

## Run locally

Create `StewardsApi/appsettings.json` from the template with `"ActiveDatabaseEnvironment": "Local"` and a
`ConnectionStrings:Local`, then `cd StewardsApi && dotnet run` and open https://localhost:7154/StewardsApp.html.

## AutoID convention

AutoIDs on every table are signed INT and may be negative. Only 0 means "not set" (`hasEntityId()` in app.js).
