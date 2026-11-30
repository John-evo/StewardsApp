using Evo.Common;

namespace StewardsApi.Services;

/// <summary>
/// EvoStewards' settings for the shared "current event" code (Evo.Common EvoCurrentEvent): set once in Program.cs and used by
/// /api/event/current and by every signed-in call that checks the caller may act on an event (StewardsAccess).
/// </summary>
public static class StewardsEvent
{
    public static EvoCurrentEventOptions Options { get; set; } = null!;

    /// <summary>Any discipline: stewards, medics and yarding work at every kind of event. Same NZ date window as every app.</summary>
    public static readonly EvoLiveEventOptions LiveOptions = new()
    {
        LogTag = "Stewards",
        AllowEventsMissingFromSecEvent = false
    };
}
