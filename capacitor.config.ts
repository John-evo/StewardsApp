import type { CapacitorConfig } from '@capacitor/cli';
import { readFileSync } from 'node:fs';

// webDir is StewardsApi/wwwroot (the web app is edited there; npm run sync:web copies the shared evo-*.js in first).
const webDir = 'StewardsApi/wwwroot';

// The web version bundled into this build. OTA compares it with the server's version.json.
const bundledVersion: string = JSON.parse(readFileSync(`${webDir}/version.json`, 'utf8')).version;

const config: CapacitorConfig = {
  appId: 'nz.evoevents.stewards',
  appName: 'EvoStewards',
  webDir,
  // Web view colour before the page paints, so there is no white flash.
  backgroundColor: '#F6F4EF',
  plugins: {
    // Route fetch through native HTTP so the API needs no CORS entry for capacitor://localhost.
    CapacitorHttp: { enabled: true },
    // Self-hosted OTA (POST /api/ota/latest, MapEvoOta in evo-server-common). Nothing goes to Capgo's servers.
    CapacitorUpdater: {
      version: bundledVersion,
      autoUpdate: 'atBackground',
      updateUrl: 'https://app.evoevents.co.nz/stewardsapp/api/ota/latest',
      statsUrl: '',
      channelUrl: '',
      resetWhenUpdate: true,
      appReadyTimeout: 10000 // index.html calls notifyAppReady() or the bundle is rolled back
    }
  }
};

export default config;
