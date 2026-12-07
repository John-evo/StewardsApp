using Dapper;
using MySqlConnector;

namespace StewardsApi.Services;

/// <summary>
/// Every timetable at an event (all phases and disciplines) for the Stewards Timetables option, with the riders and horses in
/// each one. A timetable's classes come from tblDivTimeTable (ClassNo + SubClass); its entries are the unscratched tblDraw
/// rows for those classes. Ring from tblTimetableArena -> tblArenaNames, phase name from tblPhases. Timetables with no
/// classes (breaks) are left out. Entries with no horse (HorseAutoID 0, e.g. exhibition or rider-only classes) are kept and
/// shown as rider only. Read only.
/// </summary>
public static class StewardsTimetables
{
    // Class with properties, not a positional record: Dapper maps a record only when every column type matches exactly
    // (MySQL IFNULL/COALESCE give BIGINT, which broke the read with "matching signature (System.Int64 ...)").
    public sealed class TtRow { public int TimeTableID { get; set; } public string? Day1Key { get; set; } public string? Day2Key { get; set; } public string? StartTime { get; set; } public int? Ring { get; set; } public string? RingName { get; set; } public int? ArenaOrder { get; set; } public int? PhaseType { get; set; } public string? PhaseDesc { get; set; } public bool RiderOnly { get; set; } public string? ClassDesc { get; set; } }

    // Class with properties, not a positional record: Dapper maps a record only when every column type matches exactly
    // (MySQL IFNULL/COALESCE give BIGINT, which broke the read with "matching signature (System.Int64 ...)").
    public sealed class EntryRow { public int TimeTableID { get; set; } public int EntryID { get; set; } public int? BackNo { get; set; } public int RiderAutoID { get; set; } public int HorseAutoID { get; set; } public string? FirstName { get; set; } public string? LastName { get; set; } public string? HorseName { get; set; } public int? ClassNo { get; set; } public string? SubClass { get; set; } }

    public sealed record Entry(int EntryID, int BackNo, int RiderAutoID, string FirstName, string LastName, int HorseAutoID,
        string HorseName, string ClassNo, string[] YardNos);

    public sealed record Timetable(int TimeTableID, string Day1Key, string Day2Key, string StartTime, string RingName,
        int ArenaOrder, int PhaseType, string PhaseDesc, string ClassDesc, bool RiderOnly, Entry[] Entries);

    public static async Task<List<Timetable>> LoadAsync(MySqlConnection conn, int eventNo)
    {
        var tts = (await conn.QueryAsync<TtRow>(@"
SELECT t.TimeTableID,
       DATE_FORMAT(t.Day1Date, '%Y-%m-%d') AS Day1Key,
       DATE_FORMAT(t.Day2Date, '%Y-%m-%d') AS Day2Key,
       DATE_FORMAT(t.Day1StartTime, '%H:%i') AS StartTime,
       t.Ring,
       an.RingName,
       COALESCE(an.`Order`, ta.`Order`, 999) AS ArenaOrder,
       t.PhaseType,
       ph.PhaseDesc,
       IFNULL(t.RiderOnly, 0) <> 0 AS RiderOnly,
       divs.ClassDesc
FROM tblTimeTable t
INNER JOIN (
  SELECT d.TimeTableID,
         GROUP_CONCAT(DISTINCT CONCAT(
             d.ClassNo,
             IFNULL(NULLIF(TRIM(d.SubClass), ''), ''),
             IFNULL(CONCAT(' - ', COALESCE(NULLIF(TRIM(sc.Description), ''), NULLIF(TRIM(sc.ShortDesc), ''),
                                           NULLIF(TRIM(c.ClassDesc), ''))), ''))
           ORDER BY d.ClassNo, d.SubClass SEPARATOR '; ') AS ClassDesc
  FROM tblDivTimeTable d
  LEFT JOIN tblSecClass c ON c.EventNo = d.EventNo AND c.ClassNo = d.ClassNo
  LEFT JOIN tblSubClass sc ON sc.EventNo = d.EventNo AND sc.ClassNo = d.ClassNo
                          AND IFNULL(sc.SubClass, '') = IFNULL(d.SubClass, '')
  WHERE d.EventNo = @eventNo
  GROUP BY d.TimeTableID
) divs ON divs.TimeTableID = t.TimeTableID
LEFT JOIN tblTimetableArena ta ON ta.TimetableID = t.TimeTableID
LEFT JOIN tblArenaNames an ON an.AutoID = ta.ArenaID
LEFT JOIN tblPhases ph ON ph.PhaseID = t.PhaseType
WHERE t.EventNo = @eventNo", new { eventNo }, commandTimeout: 90)).ToList();

        var entries = (await conn.QueryAsync<EntryRow>(@"
SELECT d.TimeTableID, dr.EntryID, dr.BackNo, IFNULL(dr.RiderAutoID, 0) AS RiderAutoID, IFNULL(dr.HorseAutoID, 0) AS HorseAutoID,
       r.FirstName, r.LastName, h.HorseName, dr.ClassNo, dr.SubClass
FROM tblDivTimeTable d
INNER JOIN tblDraw dr ON dr.EventNo = d.EventNo AND dr.ClassNo = d.ClassNo
                     AND IFNULL(dr.SubClass, '') = IFNULL(d.SubClass, '')
LEFT JOIN tblRider r ON r.AutoID = dr.RiderAutoID
LEFT JOIN tblSecHorses h ON h.HorseAutoID = dr.HorseAutoID
WHERE d.EventNo = @eventNo
  AND IFNULL(dr.Scratched, 0) = 0", new { eventNo }, commandTimeout: 90)).ToList();

        List<StewardsRiders.YardRow> yards;
        try
        {
            yards = (await conn.QueryAsync<StewardsRiders.YardRow>(@"
SELECT YardNo, RiderAutoID, HorseAutoID FROM tblYards
WHERE EventNo = @eventNo AND TRIM(IFNULL(YardNo, '')) <> ''", new { eventNo })).ToList();
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Stewards] tblYards read skipped: {ex.Message}");
            yards = new();
        }
        return Build(tts, entries, yards);
    }

    /// <summary>Puts timetables in ring order, then day and start time, each with its entries (pure; no database).</summary>
    public static List<Timetable> Build(IEnumerable<TtRow> tts, IEnumerable<EntryRow> entries, IEnumerable<StewardsRiders.YardRow> yards)
    {
        var yardList = yards.Where(y => !string.IsNullOrWhiteSpace(y.YardNo)).ToList();
        var byTt = entries.GroupBy(e => e.TimeTableID).ToDictionary(g => g.Key, g => g.ToList());

        string[] YardsFor(EntryRow e) => yardList
            .Where(y => (e.HorseAutoID != 0 && (y.HorseAutoID ?? 0) == e.HorseAutoID)
                     || (e.HorseAutoID == 0 && e.RiderAutoID != 0 && (y.RiderAutoID ?? 0) == e.RiderAutoID))
            .Select(y => y.YardNo!.Trim()).Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(y => y, StringComparer.OrdinalIgnoreCase).ToArray();

        return tts
            .Select(t =>
            {
                var list = byTt.TryGetValue(t.TimeTableID, out var l) ? l : new List<EntryRow>();
                var es = list
                    .GroupBy(e => e.EntryID).Select(g => g.First())
                    .OrderBy(e => (e.BackNo ?? 0) == 0 ? 1 : 0).ThenBy(e => e.BackNo ?? 0)
                    .ThenBy(e => (e.LastName ?? "").Trim(), StringComparer.OrdinalIgnoreCase)
                    .ThenBy(e => (e.FirstName ?? "").Trim(), StringComparer.OrdinalIgnoreCase)
                    .Select(e => new Entry(e.EntryID, e.BackNo ?? 0, e.RiderAutoID, (e.FirstName ?? "").Trim(), (e.LastName ?? "").Trim(),
                        e.HorseAutoID, e.HorseAutoID != 0 ? (e.HorseName ?? "").Trim() : "",
                        (e.ClassNo?.ToString() ?? "") + (e.SubClass ?? "").Trim(), YardsFor(e)))
                    .ToArray();
                var ring = (t.RingName ?? "").Trim();
                if (ring.Length == 0) ring = (t.Ring ?? 0) > 0 ? $"Ring {t.Ring}" : "No ring";
                var desc = (t.ClassDesc ?? "").Trim();
                return new Timetable(t.TimeTableID, t.Day1Key ?? "", (t.Day2Key ?? "") == (t.Day1Key ?? "") ? "" : t.Day2Key ?? "",
                    t.StartTime ?? "", ring, t.ArenaOrder ?? 999, t.PhaseType ?? 0, (t.PhaseDesc ?? "").Trim(),
                    desc.Length > 0 ? desc : $"Timetable {t.TimeTableID}",
                    // Rider only: the timetable says so, or it has entries and none of them has a horse
                    t.RiderOnly || (es.Length > 0 && es.All(e => e.HorseAutoID == 0)),
                    es);
            })
            .OrderBy(t => t.ArenaOrder).ThenBy(t => t.RingName, StringComparer.OrdinalIgnoreCase)
            .ThenBy(t => t.Day1Key, StringComparer.Ordinal)
            .ThenBy(t => t.StartTime.Length == 0 ? "99:99" : t.StartTime, StringComparer.Ordinal)
            .ThenBy(t => t.TimeTableID)
            .ToList();
    }
}
