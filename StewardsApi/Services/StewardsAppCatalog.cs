using Evo.Common;

namespace StewardsApi.Services;

/// <summary>
/// tblApps.AppCode for EvoWelfare. The test event number and which roles may open which screen come from tblApps /
/// tblAppScreens / tblAppRoleScreens (sql/01_stewards_app.sql), nothing is hard coded. Until that script has run, the app
/// has no roles, so only the test event opens (for people already on it), and appsettings TestEventNo is the test event.
/// </summary>
public static class StewardsAppCatalog
{
    public const string AppCode = "Stewards";
    public static readonly string[] Aliases = { "STEWARDS", "StewardsApp", "EvoWelfare", "EvoWelfare" };

    /// <summary>Screen codes (tblAppScreens.ScreenCode).</summary>
    public const string ScreenStewards = "stewards";
    /// <summary>Medic screen: falls at the event, medic checks with comments, "Rider came to me" (sql/03_medic_screen.sql).</summary>
    public const string ScreenMedic = "medic";
    /// <summary>Yarding coordinator: riders with yarded horses, their details, the yard list (sql/06_yarding_screen.sql).</summary>
    public const string ScreenYarding = "yarding";
    /// <summary>Vet: horse inspections from the timetable, XC recovery (eventing), vet calls (sql/07_vet_screen.sql).</summary>
    public const string ScreenVet = "vet";

    private static readonly Dictionary<string, long[]> NoScreens = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, string> Labels = new(StringComparer.OrdinalIgnoreCase)
    {
        [ScreenStewards] = "Stewards",
        [ScreenMedic] = "Medic",
        [ScreenYarding] = "Yarding",
        [ScreenVet] = "Vet"
    };

    public static Task<EvoAppCatalog> LoadCachedAsync(string connectionString, int appsettingsTestEventNo)
        => EvoAppCatalog.LoadCachedAsync(AppCode, Aliases, NoScreens, Labels, connectionString, appsettingsTestEventNo);
}
