using Dapper;
using Evo.Common;
using MySqlConnector;

namespace StewardsApi.Services;

/// <summary>
/// Rider falls and medic checks for EvoStewards (John, 9 Dec 2026). Everything is kept in the existing incident tables
/// (tblIncidents_Events + tblIncidentTypes / tblIncidentSubType), through Evo.Common EvoRiderMedical, so every app reads the same
/// status. Stewards add falls outside the competition rings; medics see every fall at the event, record the result with a comment,
/// and record a fall nobody captured ("Rider came to me"). The medic's comment is only ever sent to the Medic screen.
/// </summary>
public static class StewardsMedic
{
    // Classes with properties, not positional records: Dapper maps a record only when every column type matches exactly.
    public sealed class FallRow
    {
        public int AutoID { get; set; }
        public int EventNo { get; set; }
        public int EntryID { get; set; }
        public int RiderAutoID { get; set; }
        public int HorseAutoID { get; set; }
        public DateTime? IncidentTime { get; set; }
        public int IncidentType { get; set; }
        public int IncidentSubType { get; set; }
        public string? Comment { get; set; }
        public int TimetableID { get; set; }
        public string? Source { get; set; }
        public string? LocationText { get; set; }
        public int? ReportedByRiderAutoID { get; set; }
        public int? MedicStatusID { get; set; }
        public string? MedicComment { get; set; }
        public DateTime? MedicCheckedAtUtc { get; set; }
        public int? MedicCheckedByRiderAutoID { get; set; }
        public DateTime? StandDownUntilUtc { get; set; }
        public bool ESNZNotified { get; set; }
        public string? FirstName { get; set; }
        public string? LastName { get; set; }
        public string? HorseName { get; set; }
        public int? BackNo { get; set; }
        public int? ClassNo { get; set; }
        public string? ClassDesc { get; set; }
        public string? RingName { get; set; }
        public string? TypeDesc { get; set; }
        public string? ReportedByName { get; set; }
        public string? CheckedByName { get; set; }
    }

    /// <summary>One fall as the Medic screen shows it. MedicComment only filled in for the rider sheet (medic only).</summary>
    public sealed record Fall(int IncidentID, int EventNo, int RiderAutoID, string RiderName, int HorseAutoID, string HorseName, int BackNo,
        string TimeNz, string DateNz, string Where, string ClassText, int Severity, string SeverityLabel, bool CheckOnly, bool HorseFell,
        string FallComment, string Source, string ReportedBy, int MedicStatusID, string MedicStatusLabel, string CheckedAtNz, string CheckedBy,
        string StandDownUntilNz, bool ESNZNotified, string? MedicComment);

    const string FallSelect = @"
SELECT i.AutoID, IFNULL(i.EventNo, 0) AS EventNo, IFNULL(i.EntryID, 0) AS EntryID, IFNULL(i.RiderAutoID, 0) AS RiderAutoID,
       IFNULL(i.HorseAutoID, 0) AS HorseAutoID, i.IncidentTime, IFNULL(i.IncidentType, 0) AS IncidentType,
       IFNULL(i.IncidentSubType, 0) AS IncidentSubType, i.Comment, IFNULL(i.TimetableID, 0) AS TimetableID, i.Source, i.LocationText,
       i.ReportedByRiderAutoID, i.MedicStatusID, {0} AS MedicComment, i.MedicCheckedAtUtc, i.MedicCheckedByRiderAutoID,
       i.StandDownUntilUtc, IFNULL(i.ESNZNotified, 0) <> 0 AS ESNZNotified,
       r.FirstName, r.LastName, h.HorseName, d.BackNo, d.ClassNo,
       (SELECT MAX(c.ClassDesc) FROM tblSecClass c WHERE c.EventNo = d.EventNo AND c.ClassNo = d.ClassNo) AS ClassDesc,
       (SELECT MAX(an.RingName) FROM tblTimetableArena ta JOIN tblArenaNames an ON an.AutoID = ta.ArenaID
         WHERE ta.TimetableID = i.TimetableID) AS RingName,
       t.`Desc` AS TypeDesc,
       TRIM(CONCAT(IFNULL(rb.FirstName, ''), ' ', IFNULL(rb.LastName, ''))) AS ReportedByName,
       TRIM(CONCAT(IFNULL(rc.FirstName, ''), ' ', IFNULL(rc.LastName, ''))) AS CheckedByName
FROM tblIncidents_Events i
LEFT JOIN tblRider r ON r.AutoID = i.RiderAutoID
LEFT JOIN tblSecHorses h ON h.HorseAutoID = i.HorseAutoID
LEFT JOIN tblDraw d ON d.EntryID = i.EntryID AND i.EntryID <> 0
LEFT JOIN tblIncidentTypes t ON t.AutoID = i.IncidentType
LEFT JOIN tblRider rb ON rb.AutoID = i.ReportedByRiderAutoID
LEFT JOIN tblRider rc ON rc.AutoID = i.MedicCheckedByRiderAutoID
";

    /// <summary>Every fall (and check-only row) at the event, newest first. No medic comments.</summary>
    public static async Task<List<Fall>> LoadFallsAsync(MySqlConnection conn, int eventNo)
    {
        var rows = await conn.QueryAsync<FallRow>(string.Format(FallSelect, "NULL") + @"
WHERE i.EventNo = @eventNo
ORDER BY i.IncidentTime DESC, i.AutoID DESC", new { eventNo });
        int checkType = await EvoRiderMedical.CheckOnlyTypeIdAsync(conn);
        return rows.Select(r => ToFall(r, checkType, withComment: false)).ToList();
    }

    /// <summary>One rider's falls and checks: this event, plus every other event in the last 12 months. With medic comments.</summary>
    public static async Task<List<Fall>> LoadRiderHistoryAsync(MySqlConnection conn, int eventNo, int riderAutoID)
    {
        var rows = await conn.QueryAsync<FallRow>(string.Format(FallSelect, "i.MedicComment") + @"
WHERE i.RiderAutoID = @riderAutoID AND (i.EventNo = @eventNo OR i.IncidentTime >= @since)
ORDER BY i.IncidentTime DESC, i.AutoID DESC", new { eventNo, riderAutoID, since = EventWindow.Today.AddMonths(-12) });
        int checkType = await EvoRiderMedical.CheckOnlyTypeIdAsync(conn);
        return rows.Select(r => ToFall(r, checkType, withComment: true)).ToList();
    }

    public static Fall ToFall(FallRow r, int checkOnlyType, bool withComment)
    {
        string where = !string.IsNullOrWhiteSpace(r.LocationText) ? r.LocationText!.Trim() : (r.RingName ?? "").Trim();
        string cls = r.ClassNo is int cn && cn != 0 ? ("Class " + cn + (string.IsNullOrWhiteSpace(r.ClassDesc) ? "" : " " + r.ClassDesc!.Trim())) : "";
        bool checkOnly = checkOnlyType != 0 && r.IncidentType == checkOnlyType;
        int status = r.MedicStatusID ?? 0;
        string NzTime(DateTime? utc, string fmt) => utc.HasValue ? EventWindow.UtcToNz(utc.Value).ToString(fmt) : "";
        return new Fall(
            r.AutoID, r.EventNo, r.RiderAutoID, Name(r.FirstName, r.LastName), r.HorseAutoID, (r.HorseName ?? "").Trim(), r.BackNo ?? 0,
            r.IncidentTime?.ToString("HH:mm") ?? "", r.IncidentTime?.ToString("yyyy-MM-dd") ?? "", where, cls,
            r.IncidentSubType, checkOnly ? "" : EvoRiderMedical.SeverityLabel(r.IncidentSubType), checkOnly,
            r.IncidentType == EvoRiderMedical.TypeRiderAndHorseFall,
            (r.Comment ?? "").Trim(), SourceLabel(r.Source, r.EntryID), (r.ReportedByName ?? "").Trim(),
            status, status > 0 ? EvoRiderMedical.CheckLabel(status, r.StandDownUntilUtc.HasValue ? EventWindow.UtcToNz(r.StandDownUntilUtc.Value) : null) : "", NzTime(r.MedicCheckedAtUtc, "HH:mm"), (r.CheckedByName ?? "").Trim(),
            NzTime(r.StandDownUntilUtc, "yyyy-MM-dd HH:mm"), r.ESNZNotified, withComment ? (r.MedicComment ?? "") : null);
    }

    public static string SourceLabel(string? source, int entryId) => (source ?? "").Trim() switch
    {
        "SJ-elim" => "SJ scorer (elimination)",
        "SJ-jxj" => "SJ scorer",
        "Stewards" => "Steward",
        "Medic" => "Medic",
        "XC-jump" => "XC jump judge",
        "" => entryId != 0 ? "Scorer (Access)" : "",
        var s => s
    };

    static string Name(string? first, string? last) => string.Join(" ", new[] { first, last }.Select(s => (s ?? "").Trim()).Where(s => s.Length > 0));

    // ---------------------------------------------------------------- report a fall

    public sealed class FallRequest
    {
        public int EventNo { get; set; }
        public int RiderAutoID { get; set; }
        /// <summary>Someone not on the entry list (RiderAutoID 0): their name, kept in the comment.</summary>
        public string? PersonName { get; set; }
        public int HorseAutoID { get; set; }
        public int TimeTableID { get; set; }
        public int Severity { get; set; }
        public bool HorseFell { get; set; }
        public string? LocationText { get; set; }
        public string? Comment { get; set; }
        /// <summary>"HH:mm" NZ today, or empty = now.</summary>
        public string? TimeNz { get; set; }
        public bool MedicNeededNow { get; set; }
        public string? ClientIncidentId { get; set; }
        /// <summary>Saved from the Medic screen ("Rider came to me"), not the Stewards screen.</summary>
        public bool FromMedicScreen { get; set; }
        // Medic "Rider came to me": the result in the same save (0 = check later)
        public int StatusID { get; set; }
        public string? MedicComment { get; set; }
        public string? ClientCheckId { get; set; }
        /// <summary>Recheck only: "HH:mm" NZ today (empty = 2 hours from now).</summary>
        public string? RecheckAtNz { get; set; }
    }

    public sealed class EntryPick { public int EntryID { get; set; } public int HorseAutoID { get; set; } public int? BackNo { get; set; } }

    /// <summary>Time "HH:mm" on today's NZ date; empty or bad = now. A time later than now is taken as now.</summary>
    public static DateTime ParseTimeNz(string? hhmm, DateTime nowNz)
    {
        if (string.IsNullOrWhiteSpace(hhmm) || !TimeSpan.TryParse(hhmm.Trim(), out var t) || t < TimeSpan.Zero || t >= TimeSpan.FromDays(1))
            return nowNz;
        var at = nowNz.Date + t;
        return at > nowNz ? nowNz : at;
    }

    /// <summary>The entry to tie the fall to: the rider's entry on that horse (first by back no), else none.</summary>
    public static async Task<EntryPick?> PickEntryAsync(MySqlConnection conn, int eventNo, int riderAutoID, int horseAutoID)
    {
        if (riderAutoID == 0) return null;
        var rows = (await conn.QueryAsync<EntryPick>(@"
SELECT EntryID, IFNULL(HorseAutoID, 0) AS HorseAutoID, BackNo FROM tblDraw
WHERE EventNo = @eventNo AND RiderAutoID = @riderAutoID AND IFNULL(Scratched, 0) = 0
ORDER BY BackNo, EntryID", new { eventNo, riderAutoID })).ToList();
        if (rows.Count == 0) return new EntryPick { EntryID = -1 }; // not entered here
        return horseAutoID != 0 ? rows.FirstOrDefault(r => r.HorseAutoID == horseAutoID) : null;
    }
}
