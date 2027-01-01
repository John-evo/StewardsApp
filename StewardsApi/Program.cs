// EvoWelfare API: the server for the stewards / medics / yarding convenor app, built like the other Evo apps (shared
// evo-server-common for sign-in, session tokens, current event, test event, push and OTA; the web app in wwwroot).
using Amazon.Runtime;
using Amazon.SimpleEmailV2;
using Amazon.SimpleSystemsManagement;
using Amazon.SimpleSystemsManagement.Model;
using MySqlConnector;
using StewardsApi;
using StewardsApi.Services;
using WebPush;

const string AppName = "EvoWelfare";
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
    // Fall alerts to medics (the SJ API sends them too, to the same EvoWelfare subscriptions).
    EvoMedicAlerts.Configure(connectionString, vapidPublic, vapidPrivate);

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
    app.MapEvoLookupEligible(new EvoLookupOptions { ConnectionString = connectionString, TestEventNo = EffectiveTestEventNoAsync, App = StewardsEvent.Options });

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
        DefaultFromName = "Evo Events Welfare",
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
        // Medics use the same rider list ("Rider came to me", Riders tab).
        if (!await MayStewardOrMedicAsync(conn, http, eventNo))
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

    // Message button on rider Details (John, 18 Dec 2026): EvoEvents app notification if they have it, else a text; saved in
    // tblTextSent. The number is looked up here, never sent by the phone. Test event: goes to the signed-in steward instead.
    var messageChannels = new StewardsMessages.LiveChannels(connectionString, builder.Configuration, vapidPublic, vapidPrivate);
    app.MapPost("/api/stewards/message", async (HttpContext http, StewardsMessages.SendRequest req) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        // Stewards, or the yarding coordinator (John, 18 Dec 2026). Someone with only the yarding screen always sends as Yarding.
        bool wantsYarding = string.Equals((req.From ?? "").Trim(), "yarding", StringComparison.OrdinalIgnoreCase);
        bool steward = await StewardsAccess.MayUseScreenAsync(conn, http.User, req.EventNo, StewardsAppCatalog.ScreenStewards);
        bool yarding = (wantsYarding || !steward)
            && await StewardsAccess.MayUseScreenAsync(conn, http.User, req.EventNo, StewardsAppCatalog.ScreenYarding);
        if (!steward && !yarding)
            return Results.Json(new { success = false, message = "You are not a steward on this event." }, statusCode: 403);
        bool fromYarding = yarding && (wantsYarding || !steward);
        var text = (req.Text ?? "").Trim();
        if (text.Length == 0) return Results.BadRequest(new { success = false, message = "Type a message first." });
        if (text.Length > StewardsMessages.MaxLength)
            return Results.BadRequest(new { success = false, message = $"Please keep the message under {StewardsMessages.MaxLength} characters." });

        int caller = StewardsAccess.Caller(http.User);
        int testEventNo = await EffectiveTestEventNoAsync();
        bool isTestEvent = testEventNo > 0 && req.EventNo == testEventNo;
        var details = await StewardsRiderDetails.LoadAsync(conn, req.EventNo, req.RiderAutoID, false, EventWindow.Today);
        if (details == null)
            return Results.Json(new { success = false, message = "This rider is not entered at this event." }, statusCode: 404);
        if (fromYarding && !steward && StewardsYarding.OnlyYarded(details).Animals.Length == 0)
            return Results.Json(new { success = false, message = "This rider has no horse in the yarding." }, statusCode: 404);
        var recipient = StewardsMessages.PickRecipient(details, req.To, req.HolderAutoID);
        if (recipient == null)
            return Results.BadRequest(new { success = false, message = "That contact is not on this rider's details." });

        var self = await StewardsMessages.LoadSelfAsync(conn, caller);
        string stewardName = string.Join(" ", new[] { self?.FirstName, self?.LastName }.Select(s => (s ?? "").Trim()).Where(s => s.Length > 0));
        if (stewardName.Length == 0) stewardName = "Steward " + caller;
        if (isTestEvent) recipient = new StewardsMessages.Recipient(stewardName, self?.PhoneMobile ?? "", caller);

        var eventDesc = await StewardsMessages.EventDescAsync(conn, req.EventNo);
        var result = await StewardsMessages.SendAsync(messageChannels, recipient, req.EventNo, eventDesc, text, stewardName, isTestEvent, fromYarding);
        Console.WriteLine($"[StewardsMsg] event {req.EventNo} rider {req.RiderAutoID} to={req.To} by {caller}{(fromYarding ? " (yarding)" : "")}: {result.Via} ok={result.Success}");
        return Results.Ok(new { success = result.Success, via = result.Via, message = result.Message, devices = result.Devices });
    }).RequireAuthorization();

    // ==================== YARDING COORDINATOR (John, 18 Dec 2026) ====================
    // Riders with a horse in the yarding (search like Stewards), their details with only the yarded horses, and every yard
    // in yard-number order. Call + Message use the Stewards Message endpoint (From "yarding").
    IResult NotYarding() => Results.Json(new { success = false, message = "You are not the yarding coordinator on this event." }, statusCode: 403);

    app.MapGet("/api/yarding", async (HttpContext http, int eventNo) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenYarding)) return NotYarding();
        var riders = StewardsYarding.OnlyYarded(await StewardsRiders.LoadAsync(conn, eventNo));
        var yards = await StewardsYarding.LoadYardsAsync(conn, eventNo);
        return Results.Ok(new { success = true, eventNo, loadedAt = DateTime.UtcNow, riders, yards });
    }).RequireAuthorization();

    app.MapGet("/api/yarding/rider", async (HttpContext http, int eventNo, int riderAutoID) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenYarding)) return NotYarding();
        int testEventNo = await EffectiveTestEventNoAsync();
        bool isTestEvent = testEventNo > 0 && eventNo == testEventNo;
        StewardsRiderDetails.Details? details;
        try { details = await StewardsRiderDetails.LoadAsync(conn, eventNo, riderAutoID, isTestEvent, EventWindow.Today); }
        catch (Exception ex)
        {
            Console.WriteLine($"[Yarding] rider details failed (event {eventNo}, rider {riderAutoID}): {ex}");
            return Results.Json(new { success = false, message = "The server could not read this rider's details." }, statusCode: 500);
        }
        if (details == null)
            return Results.Json(new { success = false, message = "This rider is not entered at this event." }, statusCode: 404);
        var yarded = StewardsYarding.OnlyYarded(details);
        if (yarded.Animals.Length == 0)
            return Results.Json(new { success = false, message = "This rider has no horse in the yarding." }, statusCode: 404);
        http.Response.Headers["Cache-Control"] = "no-store";
        return Results.Ok(new { success = true, eventNo, rider = yarded });
    }).RequireAuthorization();

    // ==================== STEWARD NOTES ON RIDERS (John, 9 Dec 2026) ====================
    // Interactions a steward had with a rider: every steward on the event sees them; who wrote / changed each is shown.
    IResult NotSteward() => Results.Json(new { success = false, message = "You are not a steward on this event." }, statusCode: 403);
    IResult NotesNotSetUp() => Results.Json(new { success = false, message = "The database is not set up for steward notes yet (sql/04)." }, statusCode: 500);

    // Riders with notes at the event (marker on the lists).
    app.MapGet("/api/stewards/notes/counts", async (HttpContext http, int eventNo) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenStewards)) return NotSteward();
        try { return Results.Ok(new { success = true, eventNo, counts = await StewardsNotes.CountsAsync(conn, eventNo) }); }
        catch (Exception ex) when (StewardsNotes.MissingTable(ex)) { return Results.Ok(new { success = true, eventNo, counts = Array.Empty<object>(), notSetUp = true }); }
    }).RequireAuthorization();

    // One rider's notes: this event, then other events in the last 12 months. Never cached on the phone.
    app.MapGet("/api/stewards/notes", async (HttpContext http, int eventNo, int riderAutoID) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenStewards)) return NotSteward();
        try
        {
            var notes = await StewardsNotes.LoadAsync(conn, eventNo, riderAutoID, StewardsAccess.Caller(http.User));
            http.Response.Headers["Cache-Control"] = "no-store";
            return Results.Ok(new { success = true, eventNo, riderAutoID, notes });
        }
        catch (Exception ex) when (StewardsNotes.MissingTable(ex)) { return NotesNotSetUp(); }
    }).RequireAuthorization();

    // Add a note (NoteID 0) or change one.
    app.MapPost("/api/stewards/notes", async (HttpContext http, StewardsNotes.SaveRequest req) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, req.EventNo, StewardsAppCatalog.ScreenStewards)) return NotSteward();
        if (req.RiderAutoID == 0) return Results.Json(new { success = false, message = "Pick the rider." }, statusCode: 400);
        int caller = StewardsAccess.Caller(http.User);
        StewardsNotes.SaveResult res;
        try { res = await StewardsNotes.SaveAsync(conn, req, caller); }
        catch (Exception ex) when (StewardsNotes.MissingTable(ex)) { return NotesNotSetUp(); }
        catch (Exception ex)
        {
            Console.WriteLine($"[Notes] save failed (event {req.EventNo}, rider {req.RiderAutoID}): {ex}");
            return Results.Json(new { success = false, message = "The server could not save the note." }, statusCode: 500);
        }
        if (!res.Ok) return Results.Json(new { success = false, message = res.Error }, statusCode: 400);
        if (res.OldText != null)
            await EvoEditLog.WriteAsync(connectionString, new EvoEditEntry
            {
                ActionId = StewardsNotes.ActionNoteEdited, AppCode = StewardsAppCatalog.AppCode, EventNo = req.EventNo, RiderAutoId = caller,
                TableName = "tblStewardRiderNotes", RecordId = res.NoteID, RowsAffected = 1,
                Fields = EvoEditLog.Changes(("NoteText", res.OldText, (req.Text ?? "").Trim()))
            }.WithClient(http));
        return Results.Ok(new { success = true, noteId = res.NoteID, created = res.Created });
    }).RequireAuthorization();

    // ==================== RIDER FALLS + MEDIC (John, 9 Dec 2026) ====================
    // Everything is kept in tblIncidents_Events (Evo.Common EvoRiderMedical). Stewards add falls outside the competition rings;
    // medics see every fall, record the result with a comment (medic only), and record falls nobody captured.

    async Task<bool> MayStewardOrMedicAsync(MySqlConnection c, HttpContext http, int eventNo)
        => await StewardsAccess.MayUseScreenAsync(c, http.User, eventNo, StewardsAppCatalog.ScreenStewards)
           || await StewardsAccess.MayUseScreenAsync(c, http.User, eventNo, StewardsAppCatalog.ScreenMedic);

    // Coloured pills (labels only, no comments): any steward or medic on the event.
    app.MapEvoMedicalStatus(connectionString, MayStewardOrMedicAsync);

    IResult NotMedic() => Results.Json(new { success = false, message = "You are not a medic on this event." }, statusCode: 403);

    // Medic screen: every fall (and check) at the event, newest first, with the rider's current status. No comments.
    app.MapGet("/api/medic/falls", async (HttpContext http, int eventNo) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenMedic)) return NotMedic();
        try
        {
            var falls = await StewardsMedic.LoadFallsAsync(conn, eventNo);
            var statuses = await EvoRiderMedical.LoadStatusesAsync(conn, eventNo);
            return Results.Ok(new { success = true, eventNo, loadedAt = DateTime.UtcNow, falls, statuses });
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Medic] falls read failed (event {eventNo}): {ex}");
            var setUp = EvoRiderMedical.MissingSchema(ex);
            return Results.Json(new { success = false, message = setUp ? "The database is not set up for medic checks yet (sql/004)." : "The server could not read the falls." }, statusCode: 500);
        }
    }).RequireAuthorization();

    // Medic rider sheet: contact details, falls and checks (this event + last 12 months) WITH medic comments. Never cached.
    app.MapGet("/api/medic/rider", async (HttpContext http, int eventNo, int riderAutoID) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenMedic)) return NotMedic();
        int testEventNo = await EffectiveTestEventNoAsync();
        bool isTestEvent = testEventNo > 0 && eventNo == testEventNo;
        try
        {
            var details = await StewardsRiderDetails.LoadAsync(conn, eventNo, riderAutoID, isTestEvent, EventWindow.Today);
            var history = await StewardsMedic.LoadRiderHistoryAsync(conn, eventNo, riderAutoID);
            var status = (await EvoRiderMedical.LoadStatusesForRidersAsync(conn, eventNo, new[] { riderAutoID })).FirstOrDefault();
            http.Response.Headers["Cache-Control"] = "no-store";
            return Results.Ok(new { success = true, eventNo, riderAutoID, rider = details, history, status });
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Medic] rider read failed (event {eventNo}, rider {riderAutoID}): {ex}");
            return Results.Json(new { success = false, message = "The server could not read this rider." }, statusCode: 500);
        }
    }).RequireAuthorization();

    // Report a fall: stewards ("Add rider fall", outside the competition rings) and medics ("Rider came to me", optionally with the
    // result in the same save). Alerts the medics unless a medic saved it with the result.
    app.MapPost("/api/stewards/fall", async (HttpContext http, StewardsMedic.FallRequest req) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        int caller = StewardsAccess.Caller(http.User);
        bool isMedic = await StewardsAccess.MayUseScreenAsync(conn, http.User, req.EventNo, StewardsAppCatalog.ScreenMedic);
        bool isSteward = isMedic || await StewardsAccess.MayUseScreenAsync(conn, http.User, req.EventNo, StewardsAppCatalog.ScreenStewards);
        if (!isSteward) return Results.Json(new { success = false, message = "You are not a steward or medic on this event." }, statusCode: 403);
        if (req.StatusID != 0 && !isMedic) return NotMedic();
        if (req.RiderAutoID == 0 && string.IsNullOrWhiteSpace(req.PersonName))
            return Results.Json(new { success = false, message = "Pick the rider, or type the person's name." }, statusCode: 400);
        if (req.StatusID != 0 && !EvoRiderMedical.IsValidStatus(req.StatusID))
            return Results.Json(new { success = false, message = "Pick an outcome." }, statusCode: 400);

        var entry = await StewardsMedic.PickEntryAsync(conn, req.EventNo, req.RiderAutoID, req.HorseAutoID);
        if (entry is { EntryID: -1 })
            return Results.Json(new { success = false, message = "This rider is not entered at this event." }, statusCode: 404);

        var nowNz = EventWindow.Now;
        var comment = (req.Comment ?? "").Trim();
        if (req.RiderAutoID == 0) comment = ("Person: " + req.PersonName!.Trim() + (comment.Length > 0 ? ". " + comment : "")).Trim();
        int severity = req.Severity is >= 1 and <= 4 ? req.Severity : EvoRiderMedical.SeverityUnknown;
        var fall = new EvoRiderMedical.FallReport
        {
            EventNo = req.EventNo, RiderAutoID = req.RiderAutoID, HorseAutoID = req.HorseAutoID, EntryID = entry?.EntryID ?? 0,
            TimeTableID = req.TimeTableID, IncidentType = req.HorseFell ? EvoRiderMedical.TypeRiderAndHorseFall : EvoRiderMedical.TypeRiderFall,
            Severity = severity, IncidentTimeNz = StewardsMedic.ParseTimeNz(req.TimeNz, nowNz),
            LocationText = string.IsNullOrWhiteSpace(req.LocationText) ? "Not in a ring" : req.LocationText, Comment = comment,
            Source = isMedic && (req.FromMedicScreen || req.StatusID != 0) ? "Medic" : "Stewards",
            ReportedByRiderAutoID = caller, ClientIncidentId = req.ClientIncidentId
        };

        int incidentId; bool created;
        EvoRiderMedical.CheckResult? check = null;
        try
        {
            await using var tx = await conn.BeginTransactionAsync();
            (incidentId, created) = await EvoRiderMedical.RecordFallAsync(conn, fall, tx);
            if (req.StatusID != 0 && req.RiderAutoID != 0)
            {
                check = await EvoRiderMedical.RecordCheckAsync(conn, new EvoRiderMedical.CheckReport
                {
                    EventNo = req.EventNo, RiderAutoID = req.RiderAutoID, IncidentID = incidentId, StatusID = req.StatusID,
                    Comment = req.MedicComment, CheckedByRiderAutoID = caller, ClientCheckId = req.ClientCheckId, RecheckAtNz = req.RecheckAtNz
                }, tx);
                if (!check.Ok)
                {
                    await tx.RollbackAsync();
                    return Results.Json(new { success = false, message = check.Error }, statusCode: 400);
                }
            }
            await tx.CommitAsync();
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Medic] fall save failed (event {req.EventNo}, rider {req.RiderAutoID}): {ex}");
            return Results.Json(new { success = false, message = "The server could not save the fall." }, statusCode: 500);
        }

        if (created)
        {
            await EvoEditLog.WriteAsync(connectionString, new EvoEditEntry
            {
                ActionId = EvoEditActions.FallReported, AppCode = StewardsAppCatalog.AppCode, EventNo = req.EventNo, TimeTableId = req.TimeTableID,
                EntryId = fall.EntryID == 0 ? null : fall.EntryID, BackNo = entry?.BackNo, RiderAutoId = caller, TableName = "tblIncidents_Events",
                RecordId = incidentId, RowsAffected = 1, Reason = fall.Source + (req.MedicNeededNow ? " (medic needed now)" : ""),
                Fields = EvoEditLog.Changes(("RiderAutoID", null, req.RiderAutoID), ("IncidentSubType", null, severity), ("LocationText", null, fall.LocationText))
            }.WithClient(http));
            if (check is { Saved: true })
                await EvoEditLog.WriteAsync(connectionString, new EvoEditEntry
                {
                    ActionId = EvoEditActions.MedicCheckRecorded, AppCode = StewardsAppCatalog.AppCode, EventNo = req.EventNo, RiderAutoId = caller,
                    TableName = "tblIncidents_Events", RecordId = incidentId, RowsAffected = 1,
                    Fields = EvoEditLog.Changes(("MedicStatusID", null, req.StatusID))
                });
            if (req.StatusID == 0 && !req.FromMedicScreen)
            {
                int testNo = await EffectiveTestEventNoAsync();
                var (title, body) = EvoMedicAlerts.FallText(entry?.BackNo ?? 0, fall.LocationText, severity,
                    req.MedicNeededNow || severity == EvoRiderMedical.SeverityMedicCalled);
                _ = EvoMedicAlerts.NotifyMedicsAsync(req.EventNo, title, body,
                    new { url = "StewardsApp.html?screen=medic", type = "fall", incidentId, eventNo = req.EventNo }, testNo > 0 && req.EventNo == testNo);
            }
        }
        return Results.Ok(new { success = true, incidentId, created, checkSaved = check?.Saved ?? false, standDownUntilNz = check?.StandDownUntilNz });
    }).RequireAuthorization();

    // Medic records (or changes) the result on a fall. IncidentID 0 = a check with no fall recorded.
    app.MapPost("/api/medic/check", async (HttpContext http, EvoRiderMedical.CheckReport req) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, req.EventNo, StewardsAppCatalog.ScreenMedic)) return NotMedic();
        int caller = StewardsAccess.Caller(http.User);
        req.CheckedByRiderAutoID = caller;
        EvoRiderMedical.CheckResult res;
        try { res = await EvoRiderMedical.RecordCheckAsync(conn, req); }
        catch (Exception ex)
        {
            Console.WriteLine($"[Medic] check save failed (event {req.EventNo}, rider {req.RiderAutoID}): {ex}");
            return Results.Json(new { success = false, message = "The server could not save the check." }, statusCode: 500);
        }
        if (!res.Ok) return Results.Json(new { success = false, message = res.Error }, statusCode: 400);
        if (res.Saved)
            await EvoEditLog.WriteAsync(connectionString, new EvoEditEntry
            {
                ActionId = EvoEditActions.MedicCheckRecorded, AppCode = StewardsAppCatalog.AppCode, EventNo = req.EventNo, RiderAutoId = caller,
                TableName = "tblIncidents_Events", RecordId = res.IncidentId, RowsAffected = 1,
                Fields = EvoEditLog.Changes(("MedicStatusID", res.Before?.MedicStatusID, req.StatusID),
                    ("StandDownUntilUtc", res.Before?.StandDownUntilUtc, res.StandDownUntilNz.HasValue ? EventWindow.NzToUtc(res.StandDownUntilNz.Value) : null))
            }.WithClient(http));
        return Results.Ok(new { success = true, incidentId = res.IncidentId, saved = res.Saved, standDownUntilNz = res.StandDownUntilNz });
    }).RequireAuthorization();

    // Medic ticks "ESNZ notified" (Sport Manager told + ESNZ online incident report done) on a fall.
    app.MapPost("/api/medic/esnz", async (HttpContext http, StewardsMedicEsnzRequest req) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, req.EventNo, StewardsAppCatalog.ScreenMedic)) return NotMedic();
        int n;
        try
        {
            n = await Dapper.SqlMapper.ExecuteAsync(conn, @"
UPDATE tblIncidents_Events SET ESNZNotified = @v, ESNZNotifiedAtUtc = IF(@v = 1, UTC_TIMESTAMP(), NULL)
WHERE AutoID = @id AND EventNo = @ev", new { v = req.Notified ? 1 : 0, id = req.IncidentID, ev = req.EventNo });
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Medic] ESNZ tick failed: {ex.Message}");
            return Results.Json(new { success = false, message = "The server could not save that." }, statusCode: 500);
        }
        if (n == 0) return Results.Json(new { success = false, message = "That fall was not found at this event." }, statusCode: 404);
        await EvoEditLog.WriteAsync(connectionString, new EvoEditEntry
        {
            ActionId = EvoEditActions.MedicEsnzNotified, AppCode = StewardsAppCatalog.AppCode, EventNo = req.EventNo,
            RiderAutoId = StewardsAccess.Caller(http.User), TableName = "tblIncidents_Events", RecordId = req.IncidentID, RowsAffected = 1,
            Fields = EvoEditLog.Changes(("ESNZNotified", null, req.Notified))
        }.WithClient(http));
        return Results.Ok(new { success = true });
    }).RequireAuthorization();

    // ==================== VET (John, 21 Dec 2026) ====================
    // Horse inspections from the timetable, XC recovery (eventing), vet calls. tblVetRecords (sql/07_vet_screen.sql).
    IResult NotVet() => Results.Json(new { success = false, message = "You are not a vet on this event." }, statusCode: 403);
    IResult VetNotSetUp() => Results.Json(new { success = false, message = "The database is not set up for the Vet screen yet (sql/07)." }, statusCode: 500);

    // withRiders=1 (opening / Refresh) also sends every rider with their horses, for picking the horse on a vet call.
    app.MapGet("/api/vet", async (HttpContext http, int eventNo, int? withRiders) =>
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenVet)) return NotVet();
        try
        {
            var data = await StewardsVet.LoadAsync(conn, eventNo);
            var riders = (withRiders ?? 0) != 0 ? await StewardsRiders.LoadAsync(conn, eventNo) : null;
            http.Response.Headers["Cache-Control"] = "no-store";
            return Results.Ok(new { success = true, eventNo, loadedAt = DateTime.UtcNow, data.Timetables, data.Records, data.HasInspections, data.HasXc, riders });
        }
        catch (Exception ex) when (StewardsVet.MissingTable(ex)) { return VetNotSetUp(); }
        catch (Exception ex)
        {
            Console.WriteLine($"[Vet] load failed (event {eventNo}): {ex}");
            return Results.Json(new { success = false, message = "The server could not read the vet lists." }, statusCode: 500);
        }
    }).RequireAuthorization();

    async Task<IResult> VetSave(HttpContext http, int eventNo, Func<MySqlConnection, int, Task<StewardsVet.SaveResult>> save, int actionId, string what)
    {
        await using var conn = new MySqlConnection(connectionString);
        await conn.OpenAsync();
        if (!await StewardsAccess.MayUseScreenAsync(conn, http.User, eventNo, StewardsAppCatalog.ScreenVet)) return NotVet();
        int caller = StewardsAccess.Caller(http.User);
        StewardsVet.SaveResult res;
        try { res = await save(conn, caller); }
        catch (Exception ex) when (StewardsVet.MissingTable(ex)) { return VetNotSetUp(); }
        catch (Exception ex)
        {
            Console.WriteLine($"[Vet] {what} save failed (event {eventNo}): {ex}");
            return Results.Json(new { success = false, message = "The server could not save the " + what + "." }, statusCode: 500);
        }
        if (!res.Ok) return Results.Json(new { success = false, message = res.Error }, statusCode: res.StatusCode);
        if (res.Changes.Count > 0)
            await EvoEditLog.WriteAsync(connectionString, new EvoEditEntry
            {
                ActionId = actionId, AppCode = StewardsAppCatalog.AppCode, EventNo = eventNo, RiderAutoId = caller,
                TableName = actionId == StewardsVet.ActionInspection ? "tblScores" : "tblVetRecords", RecordId = res.VetRecordID,
                BackNo = res.BackNo == 0 ? null : res.BackNo, RowsAffected = 1, Fields = res.Changes
            }.WithClient(http));
        return Results.Ok(new { success = true, vetRecordId = res.VetRecordID, scoresColumn = res.ScoresColumn });
    }

    app.MapPost("/api/vet/inspection", (HttpContext http, StewardsVet.InspectionRequest req) =>
        VetSave(http, req.EventNo, (c, caller) => StewardsVet.SaveInspectionAsync(c, req, caller, DateTime.UtcNow), StewardsVet.ActionInspection, "inspection"))
        .RequireAuthorization();

    app.MapPost("/api/vet/xc", (HttpContext http, StewardsVet.XcRequest req) =>
        VetSave(http, req.EventNo, (c, caller) => StewardsVet.SaveXcAsync(c, req, caller, DateTime.UtcNow), StewardsVet.ActionXc, "XC recovery reading"))
        .RequireAuthorization();

    app.MapPost("/api/vet/call", (HttpContext http, StewardsVet.CallRequest req) =>
        VetSave(http, req.EventNo, (c, caller) => StewardsVet.SaveCallAsync(c, req, caller, DateTime.UtcNow), StewardsVet.ActionCall, "vet call"))
        .RequireAuthorization();

    // ==================== PUSH ====================
    app.MapEvoPush(pushService);

    // Unknown paths under the app serve the app page (bookmarks, client-side screens). Not for /api.
    app.MapFallbackToFile(AppPage);

    app.Run();
}
catch (Exception ex)
{
    Console.Error.WriteLine("=== EvoWelfare API FAILED TO START ===");
    Console.Error.WriteLine(ex.ToString());
    Console.Error.WriteLine("Check: appsettings.json exists (copy appsettings.template.json), the app pool can read SSM /evo/*, and the logs folder is writable.");
    throw;
}

/// <summary>POST /api/medic/esnz body.</summary>
public sealed class StewardsMedicEsnzRequest
{
    public int EventNo { get; set; }
    public int IncidentID { get; set; }
    public bool Notified { get; set; }
}
