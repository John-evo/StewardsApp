using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using Evo.Common;
using Microsoft.Extensions.Configuration;
using MySqlConnector;

namespace StewardsApi.Services;

/// <summary>
/// Message button on rider Details (John, 18 Dec 2026): a steward sends a short message to the rider, the after-hours contact or
/// the account holder. If the person has the EvoEvents app with notifications on (a tblPushSubscriptions row for their
/// RiderAutoID under one of the Stewards:Messages:PushAppNames), they get a notification; otherwise a text through Texta. Every
/// message is saved in tblTextSent like Access's texts (CellNo "App notification" for a notification; a text's AutoID goes to
/// Texta as user_data so a reply lands in tblTextReceived against it, as Access does). The phone number never comes from the
/// phone: the server looks it up. On the test event nothing goes to the (test) rider: it goes to the signed-in steward instead.
/// </summary>
public static class StewardsMessages
{
    public const int MaxLength = 300;
    public const string AppCellNo = "App notification";
    /// <summary>tblTextSent.Type 1 = an ordinary text (Access SendTextaText's default).</summary>
    public const int TextType = 1;

    public sealed class SendRequest
    {
        public int EventNo { get; set; }
        /// <summary>The rider whose Details are open.</summary>
        public int RiderAutoID { get; set; }
        /// <summary>"rider", "afterhours" or "holder".</summary>
        public string? To { get; set; }
        /// <summary>For "holder": the account holder's RiderAutoID.</summary>
        public int HolderAutoID { get; set; }
        public string? Text { get; set; }
        /// <summary>"yarding" when sent from the Yarding coordinator screen (the text then starts "Yarding"), else stewards.</summary>
        public string? From { get; set; }
    }

    public sealed record Recipient(string Name, string Phone, int RiderAutoID);

    public sealed record Result(bool Success, string Via, string Message, string To, int Devices = 0);

    public sealed class PushRow { public string Endpoint { get; set; } = ""; public string P256dh { get; set; } = ""; public string Auth { get; set; } = ""; public int EventNo { get; set; } }

    /// <summary>The seams the tests replace; the defaults are the real thing.</summary>
    public interface IChannels
    {
        Task<IReadOnlyList<PushRow>> PushSubscriptionsAsync(int riderAutoID);
        /// <summary>True when at least one device took the notification.</summary>
        Task<int> PushAsync(IReadOnlyList<PushRow> subs, string title, string body, object extra);
        Task<int> SaveSentAsync(int eventNo, int riderAutoID, string cellNo, string message, string user);
        Task<bool> TextAsync(string phone, string message, int textSentAutoID);
    }

    /// <summary>Who the message goes to (pure). Null when the target is not one of this rider's contacts.</summary>
    public static Recipient? PickRecipient(StewardsRiderDetails.Details d, string? to, int holderAutoID)
    {
        switch ((to ?? "").Trim().ToLowerInvariant())
        {
            case "rider":
                return new Recipient((d.FirstName + " " + d.LastName).Trim(), MobileOf(d.PhoneMobile, d.PhoneHome), d.RiderAutoID);
            case "afterhours":
                return d.AfterHours == null ? null : new Recipient(d.AfterHours.Name, d.AfterHours.Phone, 0);
            case "holder":
                var h = d.AccountHolders.FirstOrDefault(a => a.RiderAutoID == holderAutoID && holderAutoID != 0);
                return h == null ? null : new Recipient(h.Name, h.Phone, h.RiderAutoID);
            default:
                return null;
        }
    }

    /// <summary>Texts go to the mobile; a home number only when there is no mobile (it may still be a cell).</summary>
    static string MobileOf(string mobile, string home) => !string.IsNullOrWhiteSpace(mobile) ? mobile.Trim() : (home ?? "").Trim();

    public static string CleanPhone(string? phone) => Regex.Replace(phone ?? "", @"[^\d+]", "");

    /// <summary>The text as the person reads it: who it is from and which event.</summary>
    public static string TextBody(string message, string eventDesc, string from = "Stewards")
        => from + (string.IsNullOrWhiteSpace(eventDesc) ? "" : " (" + eventDesc.Trim() + ")") + ": " + message.Trim();

    public static async Task<Result> SendAsync(IChannels ch, Recipient r, int eventNo, string eventDesc, string text, string stewardName, bool testEvent,
        bool fromYarding = false)
    {
        text = (text ?? "").Trim();
        string who = string.IsNullOrWhiteSpace(r.Name) ? "them" : r.Name.Trim();
        string user = stewardName.Length > 30 ? stewardName[..30] : stewardName;
        string body = TextBody(text, eventDesc, fromYarding ? "Yarding" : "Stewards");

        // 1. The EvoEvents app, when they have it with notifications on.
        if (r.RiderAutoID != 0)
        {
            var subs = await ch.PushSubscriptionsAsync(r.RiderAutoID);
            if (subs.Count > 0)
            {
                int got = await ch.PushAsync(subs, fromYarding ? "Message from the yarding office" : "Message from the stewards", body, new { eventNo, type = "stewards-message" });
                if (got > 0)
                {
                    await ch.SaveSentAsync(eventNo, r.RiderAutoID, AppCellNo, body, user);
                    return new Result(true, "notification", (testEvent ? "Test event: sent to YOU, not the rider. " : "")
                        + "Notification sent to " + who + " in the EvoEvents app.", who, got);
                }
            }
        }

        // 2. Otherwise a text.
        var phone = CleanPhone(r.Phone);
        if (phone.Replace("+", "").Length < 7)
            return new Result(false, "none", (testEvent ? "Test event: you have no mobile number on your Evo account, so nothing was sent." : who + " has no mobile number on file and no EvoEvents app notifications, so nothing was sent."), who);
        int id = await ch.SaveSentAsync(eventNo, r.RiderAutoID, phone.Length > 30 ? phone[..30] : phone, body, user);
        bool ok = await ch.TextAsync(phone, body, id);
        return ok
            ? new Result(true, "text", (testEvent ? "Test event: sent to YOU, not the rider. " : "") + "Text sent to " + who + ".", who)
            : new Result(false, "text", "The text to " + who + " could not be sent. Please try again or call.", who);
    }

    /// <summary>The database, push and Texta.</summary>
    public sealed class LiveChannels : IChannels
    {
        private readonly string _cs;
        private readonly IConfiguration _config;
        private readonly IEvoPushSender? _push;
        private readonly string[] _apps;

        public LiveChannels(string cs, IConfiguration config, string? vapidPublic, string? vapidPrivate)
        {
            _cs = cs;
            _config = config;
            _push = string.IsNullOrWhiteSpace(vapidPublic) || string.IsNullOrWhiteSpace(vapidPrivate)
                ? null : new WebPushSender("mailto:support@evoevents.co.nz", vapidPublic!, vapidPrivate!);
            _apps = PushAppNames(config);
        }

        public static string[] PushAppNames(IConfiguration config)
        {
            var list = config.GetSection("Stewards:Messages:PushAppNames").Get<string[]>();
            if (list == null || list.Length == 0)
            {
                var one = config["Stewards:Messages:PushAppNames"];
                list = string.IsNullOrWhiteSpace(one) ? new[] { "EvoEvents" } : one.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            }
            return list.Where(a => !string.IsNullOrWhiteSpace(a)).ToArray();
        }

        public async Task<IReadOnlyList<PushRow>> PushSubscriptionsAsync(int riderAutoID)
        {
            if (_push == null || _apps.Length == 0) return Array.Empty<PushRow>();
            try
            {
                await using var c = new MySqlConnection(_cs);
                var rows = (await c.QueryAsync<PushRow>(@"
SELECT Endpoint, P256dh, Auth, IFNULL(EventNo, 0) AS EventNo FROM tblPushSubscriptions
WHERE RiderAutoID = @riderAutoID AND AppName IN @apps", new { riderAutoID, apps = _apps })).ToList();
                // Browser push only: store-app (Apple/Firebase) tokens need that app's own keys.
                return rows.Where(r => !EvoNativePush.IsNative(r.Endpoint)).ToList();
            }
            catch (Exception ex) { Console.WriteLine($"[StewardsMsg] push lookup failed: {ex.Message}"); return Array.Empty<PushRow>(); }
        }

        public async Task<int> PushAsync(IReadOnlyList<PushRow> subs, string title, string body, object extra)
        {
            if (_push == null) return 0;
            var payload = new Dictionary<string, object> { ["title"] = title, ["body"] = body };
            foreach (var kv in JsonSerializer.Deserialize<Dictionary<string, object>>(JsonSerializer.Serialize(extra)) ?? new()) payload[kv.Key] = kv.Value;
            var json = JsonSerializer.Serialize(payload);
            int ok = 0;
            foreach (var s in subs)
            {
                try { await _push.SendAsync(new EvoPushSubscriptionRow(s.Endpoint, s.P256dh, s.Auth, s.EventNo), json); ok++; }
                catch (EvoPushGoneException)
                {
                    try
                    {
                        await using var c = new MySqlConnection(_cs);
                        await c.ExecuteAsync("DELETE FROM tblPushSubscriptions WHERE Endpoint = @e AND AppName IN @apps", new { e = s.Endpoint, apps = _apps });
                    }
                    catch { /* next time */ }
                }
                catch (Exception ex) { Console.WriteLine($"[StewardsMsg] push failed: {ex.Message}"); }
            }
            return ok;
        }

        public async Task<int> SaveSentAsync(int eventNo, int riderAutoID, string cellNo, string message, string user)
        {
            try
            {
                await using var c = new MySqlConnection(_cs);
                return await c.ExecuteScalarAsync<int>(@"
INSERT INTO tblTextSent (EventNo, RiderAutoID, CellNo, Message, DateSented, `User`, Type, TeamID, RoleID)
VALUES (@eventNo, @riderAutoID, @cellNo, @message, @now, @user, @type, 0, 0);
SELECT LAST_INSERT_ID();", new { eventNo, riderAutoID, cellNo, message, now = EventWindow.Now, user, type = TextType });
            }
            catch (Exception ex) { Console.WriteLine($"[StewardsMsg] tblTextSent save failed: {ex.Message}"); return 0; }
        }

        /// <summary>Texta, as Access's SendTextaText: user_data = the tblTextSent AutoID so replies link back.</summary>
        public async Task<bool> TextAsync(string phone, string message, int textSentAutoID)
        {
            var cfg = _config.GetSection("TextService");
            string apiUrl = cfg["ApiUrl"] ?? "";
            if (string.IsNullOrWhiteSpace(apiUrl)) apiUrl = "https://app-nz.textahq.com/api/sendSMS.php";
            string apiKey = cfg["ApiKey"] ?? "";
            if (string.IsNullOrWhiteSpace(apiKey)) { Console.WriteLine("[StewardsMsg] no Texta key (SSM /evo/Texta/APIKey)"); return false; }
            string from = cfg["From"] ?? "";
            string url = $"{apiUrl}?api_key={Uri.EscapeDataString(apiKey)}&to={Uri.EscapeDataString(phone)}&msg={Uri.EscapeDataString(message)}&user_data={textSentAutoID}"
                + (string.IsNullOrWhiteSpace(from) ? "" : "&from=" + Uri.EscapeDataString(from));
            try
            {
                using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(12) };
                var resp = await http.GetAsync(url);
                string body = "";
                try { body = await resp.Content.ReadAsStringAsync(); } catch { }
                bool ok = resp.IsSuccessStatusCode && body.IndexOf("success>true", StringComparison.OrdinalIgnoreCase) >= 0;
                Console.WriteLine($"[StewardsMsg] Texta to ...{(phone.Length > 4 ? phone[^4..] : phone)} (tblTextSent {textSentAutoID}): HTTP {(int)resp.StatusCode} ok={ok}");
                return ok;
            }
            catch (Exception ex) { Console.WriteLine($"[StewardsMsg] Texta error: {ex.Message}"); return false; }
        }
    }

    /// <summary>The steward's own name and mobile (test event: messages go to them).</summary>
    public sealed class SelfRow { public string? FirstName { get; set; } public string? LastName { get; set; } public string? PhoneMobile { get; set; } }

    public static async Task<SelfRow?> LoadSelfAsync(MySqlConnection conn, int riderAutoID)
        => await conn.QueryFirstOrDefaultAsync<SelfRow>("SELECT FirstName, LastName, PhoneMobile FROM tblRider WHERE AutoID = @riderAutoID", new { riderAutoID });

    public static async Task<string> EventDescAsync(MySqlConnection conn, int eventNo)
    {
        try { return (await conn.ExecuteScalarAsync<string?>("SELECT MAX(EventDesc) FROM tblSecEvent WHERE EventNo = @eventNo", new { eventNo }) ?? "").Trim(); }
        catch { return ""; }
    }
}
