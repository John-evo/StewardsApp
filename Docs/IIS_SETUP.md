# EvoStewards: first install on the web server (once)

About 10 minutes, on the web server, as Administrator. After this, every later deploy is just: extract the new zip
over `C:\inetpub\wwwroot\StewardsApp` (shadow copy is on, so no need to stop the app pool).

## 1. Folders

```powershell
New-Item -ItemType Directory -Force C:\inetpub\wwwroot\StewardsApp
New-Item -ItemType Directory -Force C:\inetpub\wwwroot\StewardsApp\logs
New-Item -ItemType Directory -Force C:\inetpub\wwwroot\ShadowCopy\StewardsApp
```

## 2. Extract the zip

Extract `StewardsApi-Prod-<date>.zip` into `C:\inetpub\wwwroot\StewardsApp`. Then, first install only:

```powershell
cd C:\inetpub\wwwroot\StewardsApp
Copy-Item appsettings.template.json appsettings.json
Copy-Item web.config.template web.config
```

No secrets go in `appsettings.json`: the database, email, text and sign-in keys come from AWS SSM `/evo/...`, like
the other apps.

## 3. App pool and application

IIS Manager:
1. **Application Pools > Add Application Pool**: name `StewardsApp`, .NET CLR version **No Managed Code**,
   Integrated. OK.
2. **Sites > Default Web Site** (the site that serves `app.evoevents.co.nz`) **> Add Application**: alias
   `stewardsapp`, application pool `StewardsApp`, physical path `C:\inetpub\wwwroot\StewardsApp`. OK.

## 4. Permissions

```powershell
icacls C:\inetpub\wwwroot\StewardsApp\logs /grant "IIS AppPool\StewardsApp:(OI)(CI)M"
icacls C:\inetpub\wwwroot\ShadowCopy\StewardsApp /grant "IIS AppPool\StewardsApp:(OI)(CI)M"
```

## 5. Check

- `https://app.evoevents.co.nz/stewardsapp/api/health` shows `"dbReachable":true`.
- `https://app.evoevents.co.nz/stewardsapp/` shows the EvoStewards sign-in page.
- `dir C:\inetpub\wwwroot\ShadowCopy\StewardsApp` has a numbered sub-folder (shadow copy working).

If it shows HTTP 500.30, read the newest file in `C:\inetpub\wwwroot\StewardsApp\logs`.

## 6. Database rows (clone first, then production)

Run `sql/01_stewards_app.sql`. It adds the `Stewards` app row (test event 2135888624) and the Stewards screen, and
lists the roles with "steward" in their name. Tell Claude which of those roles should open the Stewards screen
(and which roles are medics and yarding convenors, for later), and step 4 of the script gets filled in.
