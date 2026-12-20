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
- Home: one button per screen the person has on the event (`authorizedScreens`): **Stewards** (rider list,
  timetables, rider details) and **Medic**. Yarding comes later.
- Rider falls + medic checks (9 Dec 2026, Evo.Common `EvoRiderMedical`, all in `tblIncidents_Events`): status pills
  (`GET /api/medical/status`), stewards **+ Add rider fall** (`POST /api/stewards/fall`, alerts the medics), Medic screen
  (Needs check / Today / Not cleared / Riders, `GET /api/medic/falls`), rider sheet with contacts, history and comments
  (`GET /api/medic/rider`), record the check (`POST /api/medic/check`), ESNZ tick (`POST /api/medic/esnz`), **Rider came
  to me** (fall + check in one save, duplicate warning for falls in the last 2 hours). No-signal outbox on the phone.
  SQL: evo-server-common `sql/004_rider_medical.sql`, then `sql/03_medic_screen.sql` (Medic role 1051926308).
- Steward notes on riders (9 Dec 2026, `tblStewardRiderNotes`, `sql/04_steward_notes.sql`): on rider details, every steward
  sees them with who wrote / changed each; add and edit with keyboard or voice (as XC: browser speech recognition, store app
  `@capgo/capacitor-speech-recognition`); marker on rider and class lists (`GET /api/stewards/notes/counts`). Edits log 6010.
- Vet screen (21 Dec 2026, `tblVetRecords`, `sql/07_vet_screen.sql`, map the vet role there): **Inspections** = every arrival /
  1st / 2nd horse inspection timetable (PhaseType 0/22/1/4), running order with held horses on top, record ID checked
  (+ vaccinations at arrival), Accepted / Held / Not accepted / Withdrawn, re-inspection, comments. 1st / 2nd horse inspection
  final result also goes to `tblScores.Inspection1/2` (Not accepted = 'V', Withdrawn = 'W', else empty; TrotUp1Result 'C').
  **XC recovery** (events with an XC timetable): horses from `tblScores.XCFinishTime`, temp + HR at 0-2 / 10 / 20 min, High at
  40.0 °C or HR 80+, OK or Refer (opens a vet call). **Calls**: any event, entered horse or unknown horse, where / why / called by /
  treating vet / outcome, updates. `GET /api/vet`, `POST /api/vet/inspection|xc|call`, edit log 6020-6022, offline outbox.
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
  sql/03_medic_screen.sql  Medic screen + Medic role (03_medic_screen_undo.sql)
  sql/04_steward_notes.sql tblStewardRiderNotes (04_steward_notes_undo.sql)
  sql/05_steward_role.sql  Stewards role 2133966562 -> Stewards screen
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
