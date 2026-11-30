# EvoStewards: store app plan

Same recipe as EvoSJ (`SJApp/docs/NATIVE-APP-PREP.md`). Name **EvoStewards**, bundle id `nz.evoevents.stewards`,
navy icon (`Docs/icon-1024.png` is a placeholder: white EVO, orange STEWARDS on a `#2E568C` to `#142844` gradient).

## Done in the repo (web 2026-11-30-std1)

| Item | Where |
|---|---|
| Fixed API address in the store app (`https://app.evoevents.co.nz/stewardsapp`), `html.native-app` flag | `app.js` `getDefaultApiBase`, `evo-native.js` |
| Safe-area padding, `viewport-fit=cover`, every Install prompt hidden in the store app | `StewardsApp.html` |
| Service worker not registered in the store app | `evo-update.js` |
| Android Back: closes the top pop-up, else back one screen, else app to background | `app.js` `boot` (`EvoNative.onBackButton`) |
| Privacy policy link in Settings | `StewardsApp.html` |
| `index.html` entry page (calls `notifyAppReady`, then opens `StewardsApp.html`) | `wwwroot/index.html` |
| Self-hosted OTA: `POST /api/ota/latest`, bundle `wwwroot/ota/stewards-<version>.zip` (forward-slash paths) | `Program.cs`, `Publish-Prod.ps1` step 4c |
| `capacitor.config.ts`, `package.json` (Capacitor 8.5.2, `@capacitor/app` 8.1.2, `@capgo/capacitor-updater` 8.52.1) | repo root |

## Still to do (Mac / accounts)

1. `npm install`, `npx cap add ios`, `npx cap add android`, then `npm run cap:sync`.
2. Icon, launch screen, privacy manifest, signing, App Store Connect / Play Console records, listing, screenshots.
3. A reviewer account: a password sign-in with an EvoStewards role on the test event.
4. The load balancer rule that lets the `CapacitorUpdater/*` user agent reach `/stewardsapp/api/ota/latest`
   (as for `/showingapp/` and `/sjapp/`), or the store app works but never takes OTA updates.
