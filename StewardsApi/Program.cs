// EvoStewards API: the server for the stewards / medics / yarding convenor app, built like the other Evo apps (shared
// evo-server-common for sign-in, session tokens, current event, test event, push and OTA; the web app in wwwroot).
using Amazon.Runtime;
using Amazon.SimpleEmailV2;
using Amazon.SimpleSystemsManagement;
using Amazon.SimpleSystemsManagement.Model;
using MySqlConnector;
using StewardsApi;
using StewardsApi.Services;
using WebPush;

const string AppName = "EvoStewards";
const string AppPage = "StewardsApp.html";

try
{
    var builder = WebApplication.CreateBuilder(args);

    // === Secrets from AWS SSM Parameter Store (region ap-southeast-6), the same names as every Evo app ===
    // Local PC runs fall back to appsettings.json (ConnectionStrings:Local etc.).
    var ssmInMemory = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);

    static string NormalizeSsmName(string? raw)
    {
        var n = (raw ?? "").Trim();
        const string marker = ":parameter";
        var idx = n.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (idx >= 0)
        {
            n = n[(idx + marker.Length)..];
            if (!n.StartsWith('/')) n = "/" + n.TrimStart('/');
        }
        return n;
    }

    string? TryGetSsmParameter(AmazonSimpleSystemsManagementClient client, string name)
    {
        try
        {
            var response = client.GetParameterAsync(new GetParameterRequest { Name = name, WithDecryption = true })
                .GetAwaiter().GetResult();
            var val = response.Parameter?.Value;
            if (string.IsNullOrEmpty(val)) { Console.WriteLine($"[SSM] {name} returned empty"); return null; }
            val = val.Trim().Trim('﻿');
            if ((val.StartsWith('"') && val.EndsWith('"')) || (val.StartsWith('\'') && val.EndsWith('\'')))
                val = val[1..^1].Trim();
            Console.WriteLine($"[SSM] Retrieved {name} (value length: {val.Length})");
            return val;
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[SSM] Failed to retrieve {name}: {ex.Message}");
            return null;
        }
    }

    try
    {
        var region = Amazon.RegionEndpoint.GetBySystemName(builder.Configuration["AWS:Region"] ?? "ap-southeast-6");
        using var ssm = new AmazonSimpleSystemsManagementClient(region);
        void Map(string configKey, string ssmSetting, string defaultName)
        {
            var name = NormalizeSsmName(builder.Configuration[ssmSetting] ?? defaultName);
            var v = TryGetSsmParameter(ssm, name);
            if (!string.IsNullOrWhiteSpace(v)) ssmInMemory[configKey] = v;
        }
        Map("ConnectionStrings:Development", "ConnectionStrings:DevelopmentSsmParameter", "/evo/RDS/Apps/Development");
        Map("ConnectionStrings:Production", "ConnectionStrings:ProductionSsmParameter", "/evo/RDS/Apps/Production");
        Map("TextService:ApiKey", "TextService:ApiKeySsmParameter", "/evo/Texta/APIKey");
        Map("SES:AccessKey", "SES:AccessKeySsmParameter", "/evo/SES/AccessKey");
        Map("SES:SecretKey", "SES:SecretKeySsmParameter", "/evo/SES/SecretKey");
        Map("Auth:JwtSigningKey", "Auth:JwtSigningKeySsmParameter", "/evo/Auth/JwtSigningKey");
        // Web Push VAPID: the one pair every Evo app shares. Only used when both halves are there.
        var pub = TryGetSsmParameter(ssm, NormalizeSsmName(builder.Configuration["Vapid:PublicKeySsmParameter"] ?? "/evo/Vapid/PublicKey"));
        var priv = TryGetSsmParameter(ssm, NormalizeSsmName(builder.Configuration["Vapid:PrivateKeySsmParameter"] ?? "/evo/Vapid/PrivateKey"));
        if (!string.IsNullOrWhiteSpace(pub) && !string.IsNullOrWhiteSpace(priv))
        {
            ssmInMemory["Vapid:PublicKey"] = pub;
            ssmInMemory["Vapid:PrivateKey"] = priv;
        }
    }
    catch (Exception ex)
    {
        Console.WriteLine($"[SSM] Parameter load block failed: {ex.Message}");
    }
    if (ssmInMemory.Count > 0)
    {
        builder.Configuration.AddInMemoryCollection(ssmInMemory);
        Console.WriteLine($"[SSM] Injected {ssmInMemory.Count} secret config key(s) into IConfiguration");
    }

    // CORS: same origin in production; the list in appsettings plus local dev origins.
    builder.Services.AddCors(options =>
    {
        options.AddPolicy("Evo", policy =>
        {
            var configured = builder.Configuration.GetSection("Cors:AllowedOrigins").Get<string[]>() ?? new[] { "*" };
            var local = new[] { "http://127.0.0.1:5500", "http://localhost:5500", "https://localhost:7154", "http://localhost:5154" };
            var all = configured.Concat(local).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            if (all.Contains("*")) policy.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod();
            else policy.WithOrigins(all).AllowAnyHeader().AllowAnyMethod();
        });
    });

    // PascalCase in and out, case-insensitive (as every Evo app), for controllers and minimal APIs alike.
    builder.Services.AddControllers().AddJsonOptions(o =>
    {
        o.JsonSerializerOptions.PropertyNamingPolicy = null;
        o.JsonSerializerOptions.PropertyNameCaseInsensitive = true;
    });
    builder.Services.ConfigureHttpJsonOptions(o =>
    {
        o.SerializerOptions.PropertyNamingPolicy = null;
        o.SerializerOptions.PropertyNameCaseInsensitive = true;
    });

    // === Database (Local / Development / Production) ===
    var activeEnvironment = builder.Configuration["ActiveDatabaseEnvironment"] ?? "Local";
    var connectionString = builder.Configuration.GetConnectionString(activeEnvironment);
    if (string.IsNullOrEmpty(connectionString))
        throw new InvalidOperationException($"Connection string for environment '{activeEnvironment}' was not found (SSM /evo/RDS/Apps/{activeEnvironment} or appsettings.json).");
    if (!connectionString.Contains("AllowPublicKeyRetrieval=True", StringComparison.OrdinalIgnoreCase))
        connectionString = connectionString.TrimEnd(';') + ";AllowPublicKeyRetrieval=True";
    if (!connectionString.Contains("ConvertZeroDateTime=True", StringComparison.OrdinalIgnoreCase))
        connectionString = connectionString.TrimEnd(';') + ";ConvertZeroDateTime=True";
    var dbSettings = new DatabaseConnectionSettings { Environment = activeEnvironment, ConnectionString = connectionString };
    builder.Services.AddSingleton(dbSettings);

    // Days before DateStart an event opens (NZ date, EventWindow.Today). Default 2, as every app.
    EventWindow.LoadFrom(builder.Configuration);
    Console.WriteLine($"[Stewards] database environment: {activeEnvironment}; EventWindow.DaysBefore={EventWindow.DaysBefore}");

    // === Web Push (VAPID) ===
    var vapidPublic = builder.Configuration["Vapid:PublicKey"] ?? "";
    var vapidPrivate = builder.Configuration["Vapid:PrivateKey"] ?? "";
    if (string.IsNullOrWhiteSpace(vapidPublic) || string.IsNullOrWhiteSpace(vapidPrivate))
    {
        var generated = VapidHelper.GenerateVapidKeys();
        vapidPublic = generated.PublicKey;
        vapidPrivate = generated.PrivateKey;
        Console.WriteLine("[Push] VAPID keys generated for this run only (SSM /evo/Vapid/* not found). Never generate a new pair in production.");
    }
    var vapidSettings = new VapidSettings { PublicKey = vapidPublic, PrivateKey = vapidPrivate };
    builder.Services.AddSingleton(vapidSettings);
    var pushService = new EvoPushService(new EvoPushOptions
    {
        ConnectionString = connectionString,
        AppName = "StewardsApp",
        PublicKey = vapidPublic,
        PrivateKey = vapidPrivate,
        ClaimUntaggedRows = false,
        DefaultTitle = AppName,
        DefaultBody = "New update from event officials."
    });
    builder.Services.AddSingleton(pushService);

    // === Session tokens (identity only; each endpoint still checks the role on the event) ===
    var evoTokens = builder.AddEvoJwtAuthentication(new EvoJwtOptions
    {
        Issuer = "StewardsApi",
        Audience = "StewardsApp",
        RefreshAudience = "StewardsAppRefresh"
    }, ssmInMemory.ContainsKey("Auth:JwtSigningKey"));

    // === Shared current event (Evo.Common EvoCurrentEvent) ===
    // Test event: tblApps.TestEventNo for AppCode 'Stewards' (appsettings TestEventNo only as a fallback). Live event: any event
    // (every discipline) where the person holds one of the app's roles (tblAppRoleScreens), in the NZ date window.
    StewardsEvent.Options = new EvoCurrentEventOptions
    {
        ConnectionString = connectionString,
        Configuration = builder.Configuration,
        LoadCatalog = () => StewardsAppCatalog.LoadCachedAsync(connectionString, EvoCurrentEvent.ConfiguredTestEventNo(builder.Configuration)),
        FallbackRoles = Array.Empty<int>(),
        Tokens = evoTokens,
        LiveOptions = StewardsEvent.LiveOptions,
        NoEventMessage = "There is no current event for you yet. Once the secretary lists you as a steward, medic or yarding convenor for an event, it opens here from 2 days before it starts."
    };
    Task<int> EffectiveTestEventNoAsync() => EvoCurrentEvent.TestEventNoAsync(StewardsEvent.Options);

    // === SES (magic link emails): explicit keys from SSM if there, else the default credential chain ===
    IAmazonSimpleEmailServiceV2? sesClient = null;
    try
    {
        var ses = builder.Configuration.GetSection("SES");
        var accessKey = ses["AccessKey"] ?? "";
        var secretKey = ses["SecretKey"] ?? "";
        var sesRegion = Amazon.RegionEndpoint.GetBySystemName(ses["Region"] ?? "ap-southeast-2");
        sesClient = !string.IsNullOrWhiteSpace(accessKey) && !string.IsNullOrWhiteSpace(secretKey)
            ? new AmazonSimpleEmailServiceV2Client(new BasicAWSCredentials(accessKey, secretKey), sesRegion)
            : new AmazonSimpleEmailServiceV2Client(sesRegion);
    }
    catch (Exception ex) { Console.WriteLine($"[Auth] Could not initialise SES client: {ex.Message}"); }

    var app = builder.Build();

    // IIS stdout log folder (a missing logs folder is a common cause of HTTP 500.30).
    try { Directory.CreateDirectory(Path.Combine(app.Environment.ContentRootPath, "logs")); } catch { }

    // === Sub-path (app.evoevents.co.nz/stewardsapp), case-insensitive like IIS ===
    var pathBase = (builder.Configuration["PathBase"] ?? "").Trim();
    if (!string.IsNullOrEmpty(pathBase))
    {
        if (!pathBase.StartsWith('/')) pathBase = "/" + pathBase;
        pathBase = pathBase.TrimEnd('/');
        app.Use(async (context, next) =>
        {
            var p = context.Request.Path.Value ?? "";
            if (p.Equals(pathBase, StringComparison.OrdinalIgnoreCase) || p.StartsWith(pathBase + "/", StringComparison.OrdinalIgnoreCase))
            {
                var rest = p[pathBase.Length..];
                context.Request.PathBase = new PathString(pathBase);
                context.Request.Path = new PathString(string.IsNullOrEmpty(rest) ? "/" : rest);
            }
            await next();
        });
    }

    // stewardsapp.html in any letter case serves StewardsApp.html.
    app.Use(async (context, next) =>
    {
        var p = context.Request.Path.Value ?? "";
        if (p.EndsWith("/" + AppPage, StringComparison.OrdinalIgnoreCase) && !p.EndsWith("/" + AppPage, StringComparison.Ordinal))
            context.Request.Path = new PathString("/" + AppPage);
        await next();
    });

    if (!app.Environment.IsDevelopment()) app.UseHttpsRedirection();

    app.Use(async (context, next) =>
    {
        context.Response.Headers["X-Content-Type-Options"] = "nosniff";
        context.Response.Headers["X-Frame-Options"] = "DENY";
        context.Response.Headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
        await next();
    });

    // Routing after the sub-path step, so /stewardsapp/api/... routes the same under Kestrel as under IIS.
    app.UseRouting();
    app.UseCors("Evo");
    app.UseAuthentication();
    app.UseAuthorization();

    var defaultFiles = new DefaultFilesOptions();
    defaultFiles.DefaultFileNames.Clear();
    defaultFiles.DefaultFileNames.Add(AppPage);
    app.UseDefaultFiles(defaultFiles);

    // The app shell (html / js / json) is always revalidated; version.json and sw.js are never cached, so a deploy reaches
    // phones on their next open (same as every Evo app).
    app.UseStaticFiles(new StaticFileOptions
    {
        OnPrepareResponse = ctx =>
        {
            var name = ctx.File.Name;
            var ext = Path.GetExtension(name);
            var h = ctx.Context.Response.Headers;
            if (name.Equals("version.json", StringComparison.OrdinalIgnoreCase) || name.Equals("sw.js", StringComparison.OrdinalIgnoreCase))
            {
                h["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0";
                h["Pragma"] = "no-cache";
                h["Expires"] = "0";
            }
            else if (ext.Equals(".html", StringComparison.OrdinalIgnoreCase) || ext.Equals(".js", StringComparison.OrdinalIgnoreCase)
                     || ext.Equals(".json", StringComparison.OrdinalIgnoreCase))
            {
                h["Cache-Control"] = "no-cache, must-revalidate";
                h["Pragma"] = "no-cache";
            }
        }
    });

    app.MapControllers();

    app.MapGet("/api/health", async () =>
    {
        bool dbReachable = false;
        string? dbError = null;
        try
        {
            var probe = connectionString.Contains("Connection Timeout=", StringComparison.OrdinalIgnoreCase)
                ? connectionString : connectionString + ";Connection Timeout=6;Default Command Timeout=6";
            await using var c = new MySqlConnection(probe);
            await c.OpenAsync();
            dbReachable = true;
        }
        catch (Exception ex) { dbError = ex.Message; }
        return new { ok = true, app = AppName, serverTime = DateTime.UtcNow, nzToday = EventWindow.Today.ToString("yyyy-MM-dd"), environment = activeEnvironment, dbReachable, dbError };
    });

    // What the web app needs to know before sign-in: the push key and the test event.
    app.MapGet("/api/config", async () =>
    {
        var cat = await StewardsEvent.Options.LoadCatalog();
        int testEventNo = EvoCurrentEvent.TestEventNo(cat, builder.Configuration);
        return new
        {
            apiBase = "",
            app = AppName,
            environment = activeEnvironment,
            vapidPublicKey = vapidSettings.PublicKey,
            testEventNo = testEventNo > 0 ? testEventNo : (int?)null,
            appCode = cat.AppCode,
            screenLabels = cat.ScreenLabels
        };
    });

    // OTA for the store app (Capacitor): POST /api/ota/latest. Publish-Prod.ps1 builds wwwroot/ota/stewards-{version}.zip.
    app.MapEvoOta(app.Environment.WebRootPath, "stewards");

    // ==================== SIGN-IN (shared Evo.Common, the same as every app) ====================
    app.MapEvoPasswordLogin(new EvoPasswordLoginOptions { ConnectionString = connectionString, Tokens = evoTokens });
    app.MapEvoForgotPasswordRemoved();
    app.MapEvoLookupEligible(new EvoLookupOptions { ConnectionString = connectionString, TestEventNo = EffectiveTestEventNoAsync });

    string BuildPublicUrl(HttpRequest request, string query)
    {
        var pb = (request.PathBase.Value ?? "").TrimEnd('/');
        if (string.IsNullOrEmpty(pb)) pb = string.IsNullOrEmpty(pathBase) ? "/stewardsapp" : pathBase;
        var q = string.IsNullOrEmpty(query) ? "" : (query.StartsWith('?') ? query : "?" + query);
        return $"{request.Scheme}://{request.Host}{pb}/{AppPage}{q}";
    }

    app.MapEvoSignIn(new EvoSignInOptions
    {
        ConnectionString = connectionString,
        Configuration = builder.Configuration,
        Tokens = evoTokens,
        AppName = AppName,
        SmsName = AppName,
        DefaultFromName = "Evo Events Stewards",
        PublicUrl = BuildPublicUrl,
        SesClient = sesClient,
        TestEventNo = EffectiveTestEventNoAsync
    });
    app.MapEvoRefresh(evoTokens);
    app.MapEvoRecordLogon(connectionString);

    // ==================== EVENT ====================
    app.MapEvoCurrentEvent(StewardsEvent.Options);

    // Stewards screen: every rider at the event (unscratched entries), alphabetical, with back numbers, horses and yard numbers.
    app.MapGet("/api/stewards/riders", async (HttpContext http, int eventNo) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenStewards))
            return Results.Json(new { success = false, message = "You are not a steward on this event." }, statusCode: 403);
        var riders = await StewardsRiders.LoadAsync(conn, eventNo);
        return Results.Ok(new { success = true, eventNo, loadedAt = DateTime.UtcNow, riders });
    }).RequireAuthorization();

    // Stewards Timetables option: every timetable at the event (all phases), with the riders and horses in each.
    app.MapGet("/api/stewards/timetables", async (HttpContext http, int eventNo) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenStewards))
            return Results.Json(new { success = false, message = "You are not a steward on this event." }, statusCode: 403);
        var timetables = await StewardsTimetables.LoadAsync(conn, eventNo);
        return Results.Ok(new { success = true, eventNo, loadedAt = DateTime.UtcNow, timetables });
    }).RequireAuthorization();

    // Stewards rider Details: phones, after-hours contact, account holder (under 18 only), animals with yard numbers.
    // Personal contact data: steward screen role only, only riders entered at the event, phones blanked on the test event.
    app.MapGet("/api/stewards/rider", async (HttpContext http, int eventNo, int riderAutoID) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenStewards))
            return Results.Json(new { success = false, message = "You are not a steward on this event." }, statusCode: 403);
        int testEventNo = await EffectiveTestEventNoAsync();
        bool isTestEvent = testEventNo > 0 && eventNo == testEventNo;
        StewardsRiderDetails.Details? details;
        try { details = await StewardsRiderDetails.LoadAsync(conn, eventNo, riderAutoID, isTestEvent, EventWindow.Today); }
        catch (Exception ex)
        {
            Console.WriteLine($"[Stewards] rider details failed (event {eventNo}, rider {riderAutoID}): {ex}");
            return Results.Json(new { success = false, message = "The server could not read this rider's details." }, statusCode: 500);
        }
        if (details == null)
            return Results.Json(new { success = false, message = "This rider is not entered at this event." }, statusCode: 404);
        http.Response.Headers["Cache-Control"] = "no-store";
        return Results.Ok(new { success = true, eventNo, rider = details });
    }).RequireAuthorization();

    // ==================== PUSH ====================
    app.MapEvoPush(pushService);

    // Unknown paths under the app serve the app page (bookmarks, client-side screens). Not for /api.
    app.MapFallbackToFile(AppPage);

    app.Run();
}
catch (Exception ex)
{
    Console.Error.WriteLine("=== EvoStewards API FAILED TO START ===");
    Console.Error.WriteLine(ex.ToString());
    Console.Error.WriteLine("Check: appsettings.json exists (copy appsettings.template.json), the app pool can read SSM /evo/*, and the logs folder is writable.");
    throw;
}
