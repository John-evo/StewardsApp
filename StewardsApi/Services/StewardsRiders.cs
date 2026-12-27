using Dapper;
using MySqlConnector;

namespace StewardsApi.Services;

/// <summary>
/// The riders at an event for the Stewards screen: every rider with an unscratched entry (tblDraw), alphabetical by surname
/// then first name, with their back numbers, horses, classes and yard numbers (tblYards, matched on the rider or on one of
/// their horses at this event). Read only.
/// </summary>
public static class StewardsRiders
{
    // Class with properties, not a positional record: Dapper maps a record only when every column type matches exactly
    // (MySQL IFNULL/COALESCE give BIGINT, which broke the read with "matching signature (System.Int64 ...)").
    public sealed class DrawRow { public int EntryID { get; set; } public int RiderAutoID { get; set; } public int HorseAutoID { get; set; } public int? BackNo { get; set; } public int? ClassNo { get; set; } public string? SubClass { get; set; } public string? FirstName { get; set; } public string? LastName { get; set; } public string? HorseName { get; set; } public string? ClassDesc { get; set; } }

    // Class with properties, not a positional record: Dapper maps a record only when every column type matches exactly
    // (MySQL IFNULL/COALESCE give BIGINT, which broke the read with "matching signature (System.Int64 ...)").
    public sealed class YardRow { public string? YardNo { get; set; } public int? RiderAutoID { get; set; } public int? HorseAutoID { get; set; } }

    public sealed record Entry(int EntryID, int BackNo, int HorseAutoID, string HorseName, int ClassNo, string SubClass,
        string ClassDesc, string[] YardNos);

    public sealed record Rider(int RiderAutoID, string FirstName, string LastName, int[] BackNos, string[] YardNos, Entry[] Entries);

    public static async Task<List<Rider>> LoadAsync(MySqlConnection conn, int eventNo)
    {
        var draws = (await conn.QueryAsync<DrawRow>(@"
SELECT d.EntryID, d.RiderAutoID, d.HorseAutoID, d.BackNo, d.ClassNo, d.SubClass,
       r.FirstName, r.LastName, h.HorseName,
       (SELECT MAX(c.ClassDesc) FROM tblSecClass c WHERE c.EventNo = d.EventNo AND c.ClassNo = d.ClassNo) AS ClassDesc
FROM tblDraw d
LEFT JOIN tblRider r ON r.AutoID = d.RiderAutoID
LEFT JOIN tblSecHorses h ON h.HorseAutoID = d.HorseAutoID
WHERE d.EventNo = @eventNo
  AND IFNULL(d.Scratched, 0) = 0
  AND d.RiderAutoID <> 0", new { eventNo })).ToList();

        List<YardRow> yards;
        try
        {
            yards = (await conn.QueryAsync<YardRow>(@"
SELECT YardNo, RiderAutoID, HorseAutoID FROM tblYards
WHERE EventNo = @eventNo AND TRIM(IFNULL(YardNo, '')) <> ''", new { eventNo })).ToList();
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Stewards] tblYards read skipped: {ex.Message}");
            yards = new();
        }
        return Build(draws, yards);
    }

    /// <summary>Groups draw rows into riders (pure; no database).</summary>
    public static List<Rider> Build(IEnumerable<DrawRow> draws, IEnumerable<YardRow> yards)
    {
        var yardList = yards.Where(y => !string.IsNullOrWhiteSpace(y.YardNo)).ToList();
        string[] YardsFor(Func<YardRow, bool> match) => yardList.Where(match).Select(y => y.YardNo!.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(y => y, NaturalOrder.Instance).ToArray();

        return draws
            .GroupBy(d => d.RiderAutoID)
            .Select(g =>
            {
                var first = g.First();
                var horses = g.Select(d => d.HorseAutoID).Where(h => h != 0).ToHashSet();
                var entries = g
                    .OrderBy(d => d.BackNo ?? 0).ThenBy(d => d.ClassNo ?? 0)
                    .Select(d => new Entry(d.EntryID, d.BackNo ?? 0, d.HorseAutoID, (d.HorseName ?? "").Trim(), d.ClassNo ?? 0,
                        (d.SubClass ?? "").Trim(), (d.ClassDesc ?? "").Trim(),
                        d.HorseAutoID != 0 ? YardsFor(y => y.HorseAutoID == d.HorseAutoID) : Array.Empty<string>()))
                    .ToArray();
                return new Rider(
                    g.Key,
                    (first.FirstName ?? "").Trim(),
                    (first.LastName ?? "").Trim(),
                    g.Select(d => d.BackNo ?? 0).Where(b => b != 0).Distinct().OrderBy(b => b).ToArray(),
                    // A yard belongs to its horse (John, 27 Dec 2026): a row booked under this rider for a horse they do not
                    // ride here is not theirs. Yards with no horse count for the rider they are booked under.
                    YardsFor(y => (y.HorseAutoID is int h && h != 0) ? horses.Contains(h) : (y.RiderAutoID ?? 0) == g.Key),
                    entries);
            })
            .OrderBy(r => r.LastName, StringComparer.OrdinalIgnoreCase)
            .ThenBy(r => r.FirstName, StringComparer.OrdinalIgnoreCase)
            .ThenBy(r => r.RiderAutoID)
            .ToList();
    }

    /// <summary>Yard numbers in natural order (A2 before A10).</summary>
    public sealed class NaturalOrder : IComparer<string>
    {
        public static readonly NaturalOrder Instance = new();
        public int Compare(string? a, string? b)
        {
            a ??= ""; b ??= "";
            int i = 0, j = 0;
            while (i < a.Length && j < b.Length)
            {
                if (char.IsDigit(a[i]) && char.IsDigit(b[j]))
                {
                    int si = i, sj = j;
                    while (i < a.Length && char.IsDigit(a[i])) i++;
                    while (j < b.Length && char.IsDigit(b[j])) j++;
                    var na = a[si..i].TrimStart('0'); var nb = b[sj..j].TrimStart('0');
                    int c = na.Length != nb.Length ? na.Length.CompareTo(nb.Length) : string.CompareOrdinal(na, nb);
                    if (c != 0) return c;
                }
                else
                {
                    int c = char.ToUpperInvariant(a[i]).CompareTo(char.ToUpperInvariant(b[j]));
                    if (c != 0) return c;
                    i++; j++;
                }
            }
            return (a.Length - i).CompareTo(b.Length - j);
        }
    }
}
