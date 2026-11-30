using Evo.Common;
using MySqlConnector;
using System.Security.Claims;

namespace StewardsApi.Services;

/// <summary>
/// The sign-in check every EvoStewards call will use (the same rule as the other apps): the caller comes from the session token,
/// never from the request; they may act on an event they hold one of the app's roles on (tblAppRoleScreens), or on the test
/// event when the test event rule lets them on it (EvoCurrentEvent.MayActOnEventAsync).
/// </summary>
public static class StewardsAccess
{
    public static int Caller(ClaimsPrincipal? user) => EvoClaims.CallerRiderAutoID(user);

    /// <summary>The caller may act on this event (any of the app's roles).</summary>
    public static async Task<bool> MayUseEventAsync(MySqlConnection conn, ClaimsPrincipal? user, int eventNo)
    {
        int caller = Caller(user);
        if (caller == 0 || eventNo == 0) return false;
        return await EvoCurrentEvent.MayActOnEventAsync(conn, caller, eventNo, StewardsEvent.Options);
    }

    /// <summary>The caller may open one screen on this event: a role listed for that screen in tblAppRoleScreens, or the test event.</summary>
    public static async Task<bool> MayUseScreenAsync(MySqlConnection conn, ClaimsPrincipal? user, int eventNo, string screenCode)
    {
        int caller = Caller(user);
        if (caller == 0 || eventNo == 0) return false;
        var cat = await StewardsEvent.Options.LoadCatalog();
        var roles = await EvoAppCatalog.QueryScreenRoleIdsAsync(conn, cat.AppCode, screenCode);
        if (roles.Length == 0) roles = cat.RolesForScreen(screenCode);
        if (roles.Length == 0)
        {
            // No role mapped for the screen yet: the test event only.
            int test = EvoCurrentEvent.TestEventNo(cat, StewardsEvent.Options.Configuration);
            return test > 0 && eventNo == test
                   && await EvoCurrentEvent.MayUseTestEventAsync(conn, caller, StewardsEvent.Options, cat);
        }
        return await EvoCurrentEvent.MayActOnEventAsync(conn, caller, eventNo, StewardsEvent.Options, roles);
    }
}
