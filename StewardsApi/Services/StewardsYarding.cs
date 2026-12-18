using Dapper;
using MySqlConnector;

namespace StewardsApi.Services;

/// <summary>
/// Yarding coordinator screen (John, 18 Dec 2026): the Stewards rider list cut down to riders with a horse in the yarding
/// (tblYards at this event, matched on the horse), search by surname / back no / yard no as on the Stewards screen, rider
/// Details with only the yarded horses, Call + Message like Stewards, and a list of every yard in yard-number order.
/// Read only.
/// </summary>
public static class StewardsYarding
{
    // Class with properties, not a positional record: Dapper maps a record only when every column type matches exactly
    // (MySQL IFNULL/COALESCE give BIGINT, which broke the read with "matching signature (System.Int64 ...)").
    public sealed class YardListRow
    {
        public int AutoID { get; set; }
        public string? YardNo { get; set; }
        public string? YardLocation { get; set; }
        public int? RiderAutoID { get; set; }
        public int? HorseAutoID { get; set; }
        public string? HorseName { get; set; }
        public string? FirstName { get; set; }
        public string? LastName { get; set; }
    }

    public sealed record YardRider(int RiderAutoID, string FirstName, string LastName, int[] BackNos);

    /// <summary>One tblYards row. Riders = unscratched riders of the horse at the event (else the rider booked on the yard,
    /// with Entered false: the horse has no unscratched entry).</summary>
    public sealed record Yard(int YardID, string YardNo, string Location, int HorseAutoID, string HorseName, int[] BackNos,
        YardRider[] Riders, bool Entered);

    /// <summary>The Stewards rider list cut down to the yarding (pure): riders with at least one yarded horse, only those
    /// entries, their back numbers and yard numbers (yards booked on the rider with no horse are left out).</summary>
    public static List<StewardsRiders.Rider> OnlyYarded(IEnumerable<StewardsRiders.Rider> riders)
        => riders
            .Select(r =>
            {
                var entries = r.Entries.Where(e => e.HorseAutoID != 0 && e.YardNos.Length > 0).ToArray();
                if (entries.Length == 0) return null;
                var yardNos = entries.SelectMany(e => e.YardNos).Distinct(StringComparer.OrdinalIgnoreCase)
                    .OrderBy(y => y, StewardsRiders.NaturalOrder.Instance).ToArray();
                var backNos = entries.Select(e => e.BackNo).Where(b => b != 0).Distinct().OrderBy(b => b).ToArray();
                return r with { Entries = entries, YardNos = yardNos, BackNos = backNos };
            })
            .Where(r => r != null)
            .Select(r => r!)
            .ToList();

    /// <summary>Rider Details with only the yarded horses (pure).</summary>
    public static StewardsRiderDetails.Details OnlyYarded(StewardsRiderDetails.Details d)
        => d with { Animals = d.Animals.Where(a => a.YardNos.Length > 0).ToArray(), RiderYardNos = Array.Empty<string>() };

    public static async Task<List<Yard>> LoadYardsAsync(MySqlConnection conn, int eventNo)
    {
        List<YardListRow> rows;
        try
        {
            rows = (await conn.QueryAsync<YardListRow>(@"
SELECT y.AutoID, y.YardNo, y.YardLocation, y.RiderAutoID, y.HorseAutoID,
       (SELECT MAX(h.HorseName) FROM tblSecHorses h WHERE h.HorseAutoID = y.HorseAutoID) AS HorseName,
       r.FirstName, r.LastName
FROM tblYards y
LEFT JOIN tblRider r ON r.AutoID = y.RiderAutoID
WHERE y.EventNo = @eventNo AND TRIM(IFNULL(y.YardNo, '')) <> ''", new { eventNo })).ToList();
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Yarding] tblYards read skipped: {ex.Message}");
            return new();
        }
        var draws = (await conn.QueryAsync<StewardsRiders.DrawRow>(@"
SELECT d.EntryID, d.RiderAutoID, d.HorseAutoID, d.BackNo, d.ClassNo, d.SubClass, r.FirstName, r.LastName,
       NULL AS HorseName, NULL AS ClassDesc
FROM tblDraw d
LEFT JOIN tblRider r ON r.AutoID = d.RiderAutoID
WHERE d.EventNo = @eventNo AND IFNULL(d.Scratched, 0) = 0 AND d.RiderAutoID <> 0 AND IFNULL(d.HorseAutoID, 0) <> 0",
            new { eventNo })).ToList();
        return BuildYards(rows, draws);
    }

    /// <summary>Every yard in natural yard-number order (A2 before A10), then horse name (pure).</summary>
    public static List<Yard> BuildYards(IEnumerable<YardListRow> rows, IEnumerable<StewardsRiders.DrawRow> draws)
    {
        var byHorse = draws.Where(d => d.HorseAutoID != 0).GroupBy(d => d.HorseAutoID).ToDictionary(g => g.Key, g => g.ToList());
        return rows
            .Where(y => !string.IsNullOrWhiteSpace(y.YardNo))
            .Select(y =>
            {
                int horse = y.HorseAutoID ?? 0;
                var entries = horse != 0 && byHorse.TryGetValue(horse, out var list) ? list : new List<StewardsRiders.DrawRow>();
                YardRider[] riders = entries
                    .GroupBy(d => d.RiderAutoID)
                    .Select(g => new YardRider(g.Key, (g.First().FirstName ?? "").Trim(), (g.First().LastName ?? "").Trim(),
                        g.Select(d => d.BackNo ?? 0).Where(b => b != 0).Distinct().OrderBy(b => b).ToArray()))
                    .OrderBy(r => r.LastName, StringComparer.OrdinalIgnoreCase).ThenBy(r => r.FirstName, StringComparer.OrdinalIgnoreCase)
                    .ToArray();
                bool entered = riders.Length > 0;
                if (!entered && (y.RiderAutoID ?? 0) != 0)
                    riders = new[] { new YardRider(y.RiderAutoID!.Value, (y.FirstName ?? "").Trim(), (y.LastName ?? "").Trim(), Array.Empty<int>()) };
                return new Yard(y.AutoID, y.YardNo!.Trim(), (y.YardLocation ?? "").Trim(), horse, (y.HorseName ?? "").Trim(),
                    riders.SelectMany(r => r.BackNos).Distinct().OrderBy(b => b).ToArray(), riders, entered);
            })
            .OrderBy(y => y.YardNo, StewardsRiders.NaturalOrder.Instance)
            .ThenBy(y => y.HorseName, StringComparer.OrdinalIgnoreCase)
            .ThenBy(y => y.YardID)
            .ToList();
    }
}
