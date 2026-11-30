using Evo.Common;

namespace StewardsApi.Services;

/// <summary>
/// tblApps.AppCode for EvoStewards. The test event number and which roles may open which screen come from tblApps /
/// tblAppScreens / tblAppRoleScreens (sql/01_stewards_app.sql), nothing is hard coded. Until that script has run, the app
/// has no roles, so only the test event opens (for people already on it), and appsettings TestEventNo is the test event.
/// </summary>
public static class StewardsAppCatalog
{
    public const string AppCode = "Stewards";
    public static readonly string[] Aliases = { "STEWARDS", "StewardsApp", "EvoStewards" };

    /// <summary>Screen codes (tblAppScreens.ScreenCode). Medics and yarding come later.</summary>
    public const string ScreenStewards = "stewards";

    private static readonly Dictionary<string, long[]> NoScreens = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, string> Labels = new(StringComparer.OrdinalIgnoreCase)
    {
        [ScreenStewards] = "Stewards"
    };

    public static Task<EvoAppCatalog> LoadCachedAsync(string connectionString, int appsettingsTestEventNo)
        => EvoAppCatalog.LoadCachedAsync(AppCode, Aliases, NoScreens, Labels, connectionString, appsettingsTestEventNo);
}
