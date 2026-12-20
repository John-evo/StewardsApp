using Dapper;
using Evo.Common;
using MySqlConnector;

namespace StewardsApi.Services;

/// <summary>
/// Vet screen (John, 21 Dec 2026), modelled on the Access "Veterinary Inspection" sheet (rptVeterinaryForm):
/// <list type="bullet">
/// <item>Horse inspections: every inspection timetable at the event (tblTimeTable.PhaseType 0 arrival, 1 first horse inspection,
/// 4 second horse inspection, 22 second arrival, or a phase whose name says inspection / trot up), entries by back number.
/// The vet records ID checked, (arrival) vaccinations checked, the result (Accepted / Held / Not accepted / Withdrawn), the
/// re-inspection of a held horse, and comments. The final result of a 1st / 2nd horse inspection also goes to
/// tblScores.Inspection1 / Inspection2 the way Access results read it (Accepted / Held = empty, Not accepted = 'V',
/// Withdrawn = 'W'), with TrotUp1Result = 'C' so the website upload picks it up.</item>
/// <item>XC recovery (events with an XC timetable, phase 3): temperature + heart rate at 0-2, 10 and 20 minutes after the finish
/// (tblScores.XCFinishTime, seconds after NZ midnight, written by the XC app), then OK or refer to the treating vet.</item>
/// <item>Vet calls: anything outside the formal parts (horse fall on course, lame in the warm-up, treating vet called to the
/// stables), for an entered horse or a horse not at the event.</item>
/// </list>
/// Everything is in tblVetRecords (sql/07_vet_screen.sql).
/// </summary>
public static class StewardsVet
{
    public const int KindInspection = 1;
    public const int KindXc = 2;
    public const int KindCall = 3;

    public const int ActionInspection = 6020;
    public const int ActionXc = 6021;
    public const int ActionCall = 6022;

    public const int MaxComment = 2000;

    public static readonly string[] Results = { "A", "H", "NP", "WD" };
    public static readonly string[] ReResults = { "A", "NP" };
    public static readonly string[] CallOutcomes = { "Open", "Fit to continue", "Treated, stays", "Withdrawn", "Referred to clinic" };

    // ---------- which timetables ----------

    static bool NameSaysInspection(string? desc)
    {
        var d = (desc ?? "").ToLowerInvariant();
        return d.Contains("inspection") || d.Contains("trot up") || d.Contains("trot-up") || d.Contains("trotup") || d.Contains("vetting");
    }

    /// <summary>Inspection timetable: phase 1 / 4 (horse inspections), 22 (second arrival), 0 when its name says arrival or
    /// inspection (0 is also what a missing phase reads as), or any phase whose name says inspection / trot up.</summary>
    public static bool IsInspection(int phaseType, string? phaseDesc)
    {
        if (phaseType == 1 || phaseType == 4 || phaseType == 22) return true;
        var d = (phaseDesc ?? "").ToLowerInvariant();
        if (phaseType == 0) return d.Contains("arriv") || NameSaysInspection(d);
        if (phaseType == 3) return false;
        return NameSaysInspection(d);
    }

    public static bool IsXc(int phaseType, string? phaseDesc)
        => phaseType == 3 || (phaseDesc ?? "").ToLowerInvariant().Contains("cross country");

    /// <summary>tblScores column the final result of this inspection goes to (Access results read them), or null.</summary>
    public static string? ScoresColumn(int phaseType) => phaseType switch { 1 => "Inspection1", 4 => "Inspection2", _ => null };

    public static string InspectionTitle(int phaseType, string? phaseDesc)
    {
        var d = (phaseDesc ?? "").Trim();
        return phaseType switch
        {
            0 => d.Length > 0 ? d : "Arrival Inspection",
            1 => "1st Horse Inspection",
            4 => "2nd Horse Inspection",
            22 => "2nd Arrival Inspection",
            _ => d.Length > 0 ? d : "Horse Inspection"
        };
    }

    /// <summary>Arrival inspections also tick vaccinations (mockup 21 Dec).</summary>
    public static bool IsArrival(int phaseType, string? phaseDesc)
        => phaseType == 22 || (phaseType == 0 && (phaseDesc ?? "").ToLowerInvariant().Contains("arriv"))
           || (phaseType != 1 && phaseType != 4 && (phaseDesc ?? "").ToLowerInvariant().Contains("arriv"));

    /// <summary>Final result: a held horse takes its re-inspection result; Held with no re-inspection stays Held.</summary>
    public static string? FinalResult(string? r1, string? r2)
    {
        r1 = Norm(r1, Results); r2 = Norm(r2, ReResults);
        if (r1 == "H") return r2 ?? "H";
        return r1;
    }

    /// <summary>The letter Access results expect in tblScores.Inspection1/2 for a final result (null = empty).</summary>
    public static string? ScoresValue(string? final) => final switch { "NP" => "V", "WD" => "W", _ => null };

    static string? Norm(string? v, string[] allowed)
    {
        var s = (v ?? "").Trim().ToUpperInvariant();
        return allowed.Contains(s) ? s : null;
    }

    // ---------- load ----------

    public sealed class ScoreRow
    {
        public int EntryID { get; set; }
        public string? Inspection1 { get; set; }
        public string? Inspection2 { get; set; }
        public int? XCStartTime { get; set; }
        public int? XCFinishTime { get; set; }
        public bool XCNoFinish { get; set; }
    }

    public sealed class RecordRow
    {
        public int VetRecordID { get; set; }
        public int EventNo { get; set; }
        public int Kind { get; set; }
        public int? TimeTableID { get; set; }
        public int? PhaseType { get; set; }
        public int? EntryID { get; set; }
        public int? HorseAutoID { get; set; }
        public int? RiderAutoID { get; set; }
        public int? BackNo { get; set; }
        public string? HorseText { get; set; }
        public bool IdChecked { get; set; }
        public bool VaccChecked { get; set; }
        public string? Result1 { get; set; }
        public DateTime? Result1AtUtc { get; set; }
        public string? Result2 { get; set; }
        public DateTime? Result2AtUtc { get; set; }
        public string? FinalResult { get; set; }
        public decimal? Temp1 { get; set; }
        public int? Hr1 { get; set; }
        public DateTime? Reading1AtUtc { get; set; }
        public decimal? Temp2 { get; set; }
        public int? Hr2 { get; set; }
        public DateTime? Reading2AtUtc { get; set; }
        public decimal? Temp3 { get; set; }
        public int? Hr3 { get; set; }
        public DateTime? Reading3AtUtc { get; set; }
        public string? XcOutcome { get; set; }
        public string? Tags { get; set; }
        public string? Location { get; set; }
        public string? Reason { get; set; }
        public string? CalledBy { get; set; }
        public string? TreatingVet { get; set; }
        public string? Outcome { get; set; }
        public bool Closed { get; set; }
        public DateTime? CallAtUtc { get; set; }
        public string? Comment { get; set; }
        public int CreatedByRiderAutoID { get; set; }
        public DateTime CreatedAtUtc { get; set; }
        public int? UpdatedByRiderAutoID { get; set; }
        public DateTime? UpdatedAtUtc { get; set; }
        public string? CreatedByName { get; set; }
        public string? UpdatedByName { get; set; }
        public string? HorseName { get; set; }
        public string? RiderName { get; set; }
    }

    static string Nz(DateTime? utc) => utc.HasValue ? EventWindow.UtcToNz(DateTime.SpecifyKind(utc.Value, DateTimeKind.Utc)).ToString("yyyy-MM-dd HH:mm") : "";

    public sealed record Rec(int VetRecordID, int Kind, int TimeTableID, int EntryID, int HorseAutoID, int RiderAutoID, int BackNo,
        string HorseText, string HorseName, string RiderName, bool IdChecked, bool VaccChecked,
        string Result1, string Result1AtNz, string Result2, string Result2AtNz, string FinalResult,
        decimal? Temp1, int? Hr1, string Reading1AtNz, decimal? Temp2, int? Hr2, string Reading2AtNz, decimal? Temp3, int? Hr3, string Reading3AtNz,
        string XcOutcome, string Tags, string Location, string Reason, string CalledBy, string TreatingVet, string Outcome, bool Closed,
        string CallAtNz, string Comment, string CreatedBy, string CreatedAtNz, string UpdatedBy, string UpdatedAtNz);

    public static Rec ToRec(RecordRow r) => new(r.VetRecordID, r.Kind, r.TimeTableID ?? 0, r.EntryID ?? 0, r.HorseAutoID ?? 0, r.RiderAutoID ?? 0,
        r.BackNo ?? 0, (r.HorseText ?? "").Trim(), (r.HorseName ?? "").Trim(), (r.RiderName ?? "").Trim(), r.IdChecked, r.VaccChecked,
        r.Result1 ?? "", Nz(r.Result1AtUtc), r.Result2 ?? "", Nz(r.Result2AtUtc), r.FinalResult ?? "",
        r.Temp1, r.Hr1, Nz(r.Reading1AtUtc), r.Temp2, r.Hr2, Nz(r.Reading2AtUtc), r.Temp3, r.Hr3, Nz(r.Reading3AtUtc),
        r.XcOutcome ?? "", r.Tags ?? "", r.Location ?? "", r.Reason ?? "", r.CalledBy ?? "", r.TreatingVet ?? "", r.Outcome ?? "", r.Closed,
        Nz(r.CallAtUtc ?? r.CreatedAtUtc), r.Comment ?? "", (r.CreatedByName ?? "").Trim(), Nz(r.CreatedAtUtc),
        (r.UpdatedByName ?? "").Trim(), Nz(r.UpdatedAtUtc));

    public sealed record VetEntry(int EntryID, int BackNo, int RiderAutoID, string FirstName, string LastName, int HorseAutoID,
        string HorseName, string ClassNo, string[] YardNos, string ScoresInspection, int? XcStart, int? XcFinish, bool XcNoFinish);

    public sealed record VetTimetable(int TimeTableID, string Kind, int PhaseType, string Title, string Day1Key, string Day2Key,
        string StartTime, string RingName, string ClassDesc, bool Arrival, bool WritesResults, VetEntry[] Entries);

    public sealed record VetData(List<VetTimetable> Timetables, List<Rec> Records, bool HasInspections, bool HasXc);

    const string RecordSelect = @"
SELECT v.*,
       TRIM(CONCAT(IFNULL(cb.FirstName, ''), ' ', IFNULL(cb.LastName, ''))) AS CreatedByName,
       TRIM(CONCAT(IFNULL(ub.FirstName, ''), ' ', IFNULL(ub.LastName, ''))) AS UpdatedByName,
       h.HorseName,
       TRIM(CONCAT(IFNULL(r.FirstName, ''), ' ', IFNULL(r.LastName, ''))) AS RiderName
FROM tblVetRecords v
LEFT JOIN tblRider cb ON cb.AutoID = v.CreatedByRiderAutoID
LEFT JOIN tblRider ub ON ub.AutoID = v.UpdatedByRiderAutoID
LEFT JOIN tblSecHorses h ON h.HorseAutoID = v.HorseAutoID AND IFNULL(v.HorseAutoID, 0) <> 0
LEFT JOIN tblRider r ON r.AutoID = v.RiderAutoID AND IFNULL(v.RiderAutoID, 0) <> 0
";

    public static async Task<VetData> LoadAsync(MySqlConnection conn, int eventNo)
    {
        var tts = await StewardsTimetables.LoadAsync(conn, eventNo);
        var vetTts = tts.Where(t => IsInspection(t.PhaseType, t.PhaseDesc) || IsXc(t.PhaseType, t.PhaseDesc)).ToList();
        var entryIds = vetTts.SelectMany(t => t.Entries.Select(e => e.EntryID)).Where(id => id != 0).Distinct().ToArray();
        var scores = new Dictionary<int, ScoreRow>();
        if (entryIds.Length > 0)
        {
            foreach (var s in await conn.QueryAsync<ScoreRow>(@"
SELECT EntryID, Inspection1, Inspection2, XCStartTime, XCFinishTime, IFNULL(XCNoFinish, 0) <> 0 AS XCNoFinish
FROM tblScores WHERE EventNo = @eventNo AND EntryID IN @entryIds", new { eventNo, entryIds }, commandTimeout: 60))
                scores[s.EntryID] = s;
        }
        var records = (await conn.QueryAsync<RecordRow>(RecordSelect + @"
WHERE v.EventNo = @eventNo ORDER BY v.VetRecordID", new { eventNo })).Select(ToRec).ToList();
        return Build(vetTts, scores, records);
    }

    /// <summary>Pure: the vet timetables with their entries' inspection / XC values (no database).</summary>
    public static VetData Build(IEnumerable<StewardsTimetables.Timetable> tts, IReadOnlyDictionary<int, ScoreRow> scores, List<Rec> records)
    {
        var list = new List<VetTimetable>();
        foreach (var t in tts)
        {
            bool insp = IsInspection(t.PhaseType, t.PhaseDesc);
            bool xc = !insp && IsXc(t.PhaseType, t.PhaseDesc);
            if (!insp && !xc) continue;
            var col = insp ? ScoresColumn(t.PhaseType) : null;
            var entries = t.Entries.Where(e => e.HorseAutoID != 0 || !t.RiderOnly).Select(e =>
            {
                scores.TryGetValue(e.EntryID, out var s);
                string insVal = col == "Inspection1" ? s?.Inspection1 ?? "" : col == "Inspection2" ? s?.Inspection2 ?? "" : "";
                return new VetEntry(e.EntryID, e.BackNo, e.RiderAutoID, e.FirstName, e.LastName, e.HorseAutoID, e.HorseName, e.ClassNo,
                    e.YardNos, insVal.Trim(), xc ? s?.XCStartTime : null, xc ? s?.XCFinishTime : null, xc && (s?.XCNoFinish ?? false));
            }).ToArray();
            list.Add(new VetTimetable(t.TimeTableID, insp ? "insp" : "xc", t.PhaseType,
                insp ? InspectionTitle(t.PhaseType, t.PhaseDesc) : (t.PhaseDesc.Length > 0 ? t.PhaseDesc : "Cross Country"),
                t.Day1Key, t.Day2Key, t.StartTime, t.RingName, t.ClassDesc, insp && IsArrival(t.PhaseType, t.PhaseDesc), col != null, entries));
        }
        list = list.OrderBy(t => t.Day1Key, StringComparer.Ordinal)
            .ThenBy(t => t.StartTime.Length == 0 ? "99:99" : t.StartTime, StringComparer.Ordinal)
            .ThenBy(t => t.TimeTableID).ToList();
        return new VetData(list, records, list.Any(t => t.Kind == "insp"), list.Any(t => t.Kind == "xc"));
    }

    // ---------- saves ----------

    public sealed class InspectionRequest
    {
        public int EventNo { get; set; }
        public int TimeTableID { get; set; }
        public int EntryID { get; set; }
        public bool IdChecked { get; set; }
        public bool VaccChecked { get; set; }
        public string? Result1 { get; set; }
        public string? Result2 { get; set; }
        /// <summary>New comment to add (earlier comments are kept).</summary>
        public string? Comment { get; set; }
        /// <summary>When the vet pressed Save on the phone (UTC). Used for the times when it is sent later with no signal.</summary>
        public DateTime? ClientAtUtc { get; set; }
        public string? ClientId { get; set; }
    }

    public sealed class XcRequest
    {
        public int EventNo { get; set; }
        public int TimeTableID { get; set; }
        public int EntryID { get; set; }
        public decimal? Temp1 { get; set; }
        public int? Hr1 { get; set; }
        public decimal? Temp2 { get; set; }
        public int? Hr2 { get; set; }
        public decimal? Temp3 { get; set; }
        public int? Hr3 { get; set; }
        public string? Tags { get; set; }
        /// <summary>"" still watching, OK, REFER (refer to the treating vet).</summary>
        public string? Outcome { get; set; }
        public string? Comment { get; set; }
        public DateTime? ClientAtUtc { get; set; }
        public string? ClientId { get; set; }
    }

    public sealed class CallRequest
    {
        public int EventNo { get; set; }
        /// <summary>0 = a new call.</summary>
        public int VetRecordID { get; set; }
        public int EntryID { get; set; }
        public int HorseAutoID { get; set; }
        public int RiderAutoID { get; set; }
        public int BackNo { get; set; }
        public string? HorseText { get; set; }
        public string? Location { get; set; }
        public string? Reason { get; set; }
        public string? CalledBy { get; set; }
        public string? TreatingVet { get; set; }
        public string? Outcome { get; set; }
        public string? Comment { get; set; }
        public DateTime? ClientAtUtc { get; set; }
        /// <summary>Offline de-duplication of a new call.</summary>
        public string? ClientId { get; set; }
    }

    public sealed record SaveResult(bool Ok, int VetRecordID, string? Error, int StatusCode = 400)
    {
        public List<EvoEditField> Changes { get; init; } = new();
        public string? ScoresColumn { get; init; }
        public int PhaseType { get; init; }
        public int BackNo { get; init; }
    }

    /// <summary>The phone's save time if it is believable (not in the future, within 24 hours), else now.</summary>
    public static DateTime StampUtc(DateTime? clientAtUtc, DateTime nowUtc)
    {
        if (clientAtUtc is not DateTime c) return nowUtc;
        c = c.Kind == DateTimeKind.Local ? c.ToUniversalTime() : DateTime.SpecifyKind(c, DateTimeKind.Utc);
        if (c > nowUtc.AddMinutes(2) || c < nowUtc.AddHours(-24)) return nowUtc;
        return c > nowUtc ? nowUtc : c;
    }

    /// <summary>Adds "HH:mm Name: text" under the earlier comments. A resend of the same text (offline replay) is not added twice.</summary>
    public static string AppendComment(string? existing, string? add, string name, DateTime atUtc)
    {
        var text = (add ?? "").Trim();
        var old = (existing ?? "").TrimEnd();
        if (text.Length == 0) return old;
        if (text.Length > MaxComment) text = text[..MaxComment];
        var lastLine = old.Split('\n').LastOrDefault() ?? "";
        if (lastLine.EndsWith(": " + text, StringComparison.Ordinal)) return old;
        var line = EventWindow.UtcToNz(atUtc).ToString("HH:mm") + " " + name + ": " + text;
        var all = old.Length == 0 ? line : old + "\n" + line;
        return all.Length > 60000 ? all[^60000..] : all;
    }

    static string Clip(string? s, int max) { var t = (s ?? "").Trim(); return t.Length > max ? t[..max] : t; }

    public sealed class EntryInTt
    {
        public int PhaseType { get; set; }
        public string? PhaseDesc { get; set; }
        public int EntryID { get; set; }
        public int? BackNo { get; set; }
        public int? HorseAutoID { get; set; }
        public int? RiderAutoID { get; set; }
    }

    static Task<EntryInTt?> EntryInTimetableAsync(MySqlConnection conn, int eventNo, int ttId, int entryId)
        => conn.QuerySingleOrDefaultAsync<EntryInTt>(@"
SELECT IFNULL(t.PhaseType, 0) AS PhaseType, ph.PhaseDesc, dr.EntryID, dr.BackNo, dr.HorseAutoID, dr.RiderAutoID
FROM tblTimeTable t
INNER JOIN tblDivTimeTable d ON d.TimeTableID = t.TimeTableID AND d.EventNo = t.EventNo
INNER JOIN tblDraw dr ON dr.EventNo = d.EventNo AND dr.ClassNo = d.ClassNo AND IFNULL(dr.SubClass, '') = IFNULL(d.SubClass, '')
LEFT JOIN tblPhases ph ON ph.PhaseID = t.PhaseType
WHERE t.EventNo = @eventNo AND t.TimeTableID = @ttId AND dr.EntryID = @entryId
LIMIT 1", new { eventNo, ttId, entryId });

    static Task<RecordRow?> FindAsync(MySqlConnection conn, int eventNo, int kind, int ttId, int entryId)
        => conn.QuerySingleOrDefaultAsync<RecordRow>(
            "SELECT * FROM tblVetRecords WHERE EventNo = @eventNo AND Kind = @kind AND TimeTableID = @ttId AND EntryID = @entryId ORDER BY VetRecordID LIMIT 1",
            new { eventNo, kind, ttId, entryId });

    public static async Task<string> NameOfAsync(MySqlConnection conn, int riderAutoID)
    {
        var n = await conn.ExecuteScalarAsync<string?>(
            "SELECT TRIM(CONCAT(IFNULL(FirstName, ''), ' ', IFNULL(LastName, ''))) FROM tblRider WHERE AutoID = @riderAutoID LIMIT 1", new { riderAutoID });
        return string.IsNullOrWhiteSpace(n) ? "#" + riderAutoID : n.Trim();
    }

    /// <summary>Records a horse inspection (upsert per timetable + entry) and, for a 1st / 2nd horse inspection, the final
    /// result in tblScores.Inspection1 / Inspection2.</summary>
    public static async Task<SaveResult> SaveInspectionAsync(MySqlConnection conn, InspectionRequest req, int caller, DateTime nowUtc)
    {
        var at = StampUtc(req.ClientAtUtc, nowUtc);
        var entry = await EntryInTimetableAsync(conn, req.EventNo, req.TimeTableID, req.EntryID);
        if (entry == null) return new SaveResult(false, 0, "That horse is not in this inspection.", 404);
        if (!IsInspection(entry.PhaseType, entry.PhaseDesc)) return new SaveResult(false, 0, "That timetable is not a horse inspection.");
        var r1 = Norm(req.Result1, Results);
        var r2 = r1 == "H" ? Norm(req.Result2, ReResults) : null;
        var final = FinalResult(r1, r2);
        var name = await NameOfAsync(conn, caller);
        var old = await FindAsync(conn, req.EventNo, KindInspection, req.TimeTableID, req.EntryID);
        int id;
        if (old == null)
        {
            await conn.ExecuteAsync(@"
INSERT INTO tblVetRecords (EventNo, Kind, TimeTableID, PhaseType, EntryID, HorseAutoID, RiderAutoID, BackNo, IdChecked, VaccChecked,
  Result1, Result1AtUtc, Result2, Result2AtUtc, FinalResult, Comment, CreatedByRiderAutoID, CreatedAtUtc)
VALUES (@ev, 1, @tt, @phase, @entry, @horse, @rider, @bn, @idc, @vac, @r1, @r1at, @r2, @r2at, @final, @comment, @caller, @at)",
                new
                {
                    ev = req.EventNo, tt = req.TimeTableID, phase = entry.PhaseType, entry = req.EntryID, horse = entry.HorseAutoID, rider = entry.RiderAutoID,
                    bn = entry.BackNo, idc = req.IdChecked, vac = req.VaccChecked, r1, r1at = r1 == null ? (DateTime?)null : at, r2,
                    r2at = r2 == null ? (DateTime?)null : at, final, comment = NullIfEmpty(AppendComment(null, req.Comment, name, at)), caller, at
                });
            id = await conn.ExecuteScalarAsync<int>("SELECT LAST_INSERT_ID()");
        }
        else
        {
            id = old.VetRecordID;
            await conn.ExecuteAsync(@"
UPDATE tblVetRecords SET IdChecked = @idc, VaccChecked = @vac,
  Result1 = @r1, Result1AtUtc = @r1at, Result2 = @r2, Result2AtUtc = @r2at, FinalResult = @final, Comment = @comment,
  UpdatedByRiderAutoID = @caller, UpdatedAtUtc = @at
WHERE VetRecordID = @id",
                new
                {
                    id, idc = req.IdChecked, vac = req.VaccChecked, r1,
                    r1at = r1 == null ? (DateTime?)null : (r1 == old.Result1 ? old.Result1AtUtc ?? at : at),
                    r2, r2at = r2 == null ? (DateTime?)null : (r2 == old.Result2 ? old.Result2AtUtc ?? at : at),
                    final, comment = NullIfEmpty(AppendComment(old.Comment, req.Comment, name, at)), caller, at
                });
        }

        var col = ScoresColumn(entry.PhaseType);
        var changes = new List<EvoEditField>();
        if (col != null)
        {
            var before = await conn.ExecuteScalarAsync<string?>(
                $"SELECT {col} FROM tblScores WHERE EventNo = @ev AND EntryID = @entry LIMIT 1", new { ev = req.EventNo, entry = req.EntryID });
            var value = ScoresValue(final);
            if ((before ?? "").Trim() != (value ?? ""))
            {
                var n = await conn.ExecuteAsync(
                    $"UPDATE tblScores SET {col} = @value, TrotUp1Result = 'C' WHERE EventNo = @ev AND EntryID = @entry",
                    new { value, ev = req.EventNo, entry = req.EntryID });
                if (n > 0) changes = EvoEditLog.Changes((col, before, value));
                else Console.WriteLine($"[Vet] no tblScores row for entry {req.EntryID} (event {req.EventNo}): {col} not written");
            }
        }
        return new SaveResult(true, id, null) { Changes = changes, ScoresColumn = col, PhaseType = entry.PhaseType, BackNo = entry.BackNo ?? 0 };
    }

    static string? NullIfEmpty(string s) => string.IsNullOrEmpty(s) ? null : s;

    /// <summary>XC recovery readings (upsert per XC timetable + entry). A reading's time is set when it is first entered.</summary>
    public static async Task<SaveResult> SaveXcAsync(MySqlConnection conn, XcRequest req, int caller, DateTime nowUtc)
    {
        var at = StampUtc(req.ClientAtUtc, nowUtc);
        var entry = await EntryInTimetableAsync(conn, req.EventNo, req.TimeTableID, req.EntryID);
        if (entry == null) return new SaveResult(false, 0, "That horse is not in this cross country.", 404);
        string? bad = CheckReading(req.Temp1, req.Hr1) ?? CheckReading(req.Temp2, req.Hr2) ?? CheckReading(req.Temp3, req.Hr3);
        if (bad != null) return new SaveResult(false, 0, bad);
        var outcome = (req.Outcome ?? "").Trim().ToUpperInvariant() is "OK" or "REFER" ? req.Outcome!.Trim().ToUpperInvariant() : null;
        var name = await NameOfAsync(conn, caller);
        var old = await FindAsync(conn, req.EventNo, KindXc, req.TimeTableID, req.EntryID);
        var tags = NullIfEmpty(Clip(req.Tags, 200));
        DateTime? Stamp(decimal? t, int? hr, decimal? oldT, int? oldHr, DateTime? oldAt)
            => t == null && hr == null ? null : (oldAt != null && (oldT != null || oldHr != null) ? oldAt : at);
        var changes = new List<EvoEditField>();
        int id;
        if (old == null)
        {
            await conn.ExecuteAsync(@"
INSERT INTO tblVetRecords (EventNo, Kind, TimeTableID, PhaseType, EntryID, HorseAutoID, RiderAutoID, BackNo,
  Temp1, Hr1, Reading1AtUtc, Temp2, Hr2, Reading2AtUtc, Temp3, Hr3, Reading3AtUtc, XcOutcome, Tags, Comment, CreatedByRiderAutoID, CreatedAtUtc)
VALUES (@ev, 2, @tt, @phase, @entry, @horse, @rider, @bn, @t1, @h1, @a1, @t2, @h2, @a2, @t3, @h3, @a3, @outcome, @tags, @comment, @caller, @at)",
                new
                {
                    ev = req.EventNo, tt = req.TimeTableID, phase = entry.PhaseType, entry = req.EntryID, horse = entry.HorseAutoID, rider = entry.RiderAutoID,
                    bn = entry.BackNo, t1 = req.Temp1, h1 = req.Hr1, a1 = Stamp(req.Temp1, req.Hr1, null, null, null),
                    t2 = req.Temp2, h2 = req.Hr2, a2 = Stamp(req.Temp2, req.Hr2, null, null, null),
                    t3 = req.Temp3, h3 = req.Hr3, a3 = Stamp(req.Temp3, req.Hr3, null, null, null),
                    outcome, tags, comment = NullIfEmpty(AppendComment(null, req.Comment, name, at)), caller, at
                });
            id = await conn.ExecuteScalarAsync<int>("SELECT LAST_INSERT_ID()");
        }
        else
        {
            id = old.VetRecordID;
            void Was(string f, object? o, object? n) { if (o != null && !Equals(o, n)) changes.Add(new EvoEditField(f, Convert.ToString(o, System.Globalization.CultureInfo.InvariantCulture), n == null ? null : Convert.ToString(n, System.Globalization.CultureInfo.InvariantCulture))); }
            Was("Temp1", old.Temp1, req.Temp1); Was("Hr1", old.Hr1, req.Hr1);
            Was("Temp2", old.Temp2, req.Temp2); Was("Hr2", old.Hr2, req.Hr2);
            Was("Temp3", old.Temp3, req.Temp3); Was("Hr3", old.Hr3, req.Hr3);
            await conn.ExecuteAsync(@"
UPDATE tblVetRecords SET Temp1 = @t1, Hr1 = @h1, Reading1AtUtc = @a1, Temp2 = @t2, Hr2 = @h2, Reading2AtUtc = @a2,
  Temp3 = @t3, Hr3 = @h3, Reading3AtUtc = @a3, XcOutcome = @outcome, Tags = @tags, Comment = @comment,
  UpdatedByRiderAutoID = @caller, UpdatedAtUtc = @at
WHERE VetRecordID = @id",
                new
                {
                    id, t1 = req.Temp1, h1 = req.Hr1, a1 = Stamp(req.Temp1, req.Hr1, old.Temp1, old.Hr1, old.Reading1AtUtc),
                    t2 = req.Temp2, h2 = req.Hr2, a2 = Stamp(req.Temp2, req.Hr2, old.Temp2, old.Hr2, old.Reading2AtUtc),
                    t3 = req.Temp3, h3 = req.Hr3, a3 = Stamp(req.Temp3, req.Hr3, old.Temp3, old.Hr3, old.Reading3AtUtc),
                    outcome, tags, comment = NullIfEmpty(AppendComment(old.Comment, req.Comment, name, at)), caller, at
                });
        }
        return new SaveResult(true, id, null) { Changes = changes, PhaseType = entry.PhaseType, BackNo = entry.BackNo ?? 0 };
    }

    public static string? CheckReading(decimal? temp, int? hr)
    {
        if (temp != null && (temp < 34m || temp > 44m)) return "Temperature " + temp + " °C looks wrong (34 to 44).";
        if (hr != null && (hr < 20 || hr > 250)) return "Heart rate " + hr + " looks wrong (20 to 250).";
        return null;
    }

    /// <summary>A vet call: new (VetRecordID 0, de-duplicated by ClientId) or an update (outcome, details, a further comment).</summary>
    public static async Task<SaveResult> SaveCallAsync(MySqlConnection conn, CallRequest req, int caller, DateTime nowUtc)
    {
        var at = StampUtc(req.ClientAtUtc, nowUtc);
        var name = await NameOfAsync(conn, caller);
        var outcome = CallOutcomes.FirstOrDefault(o => string.Equals(o, (req.Outcome ?? "").Trim(), StringComparison.OrdinalIgnoreCase)) ?? "Open";
        bool closed = outcome != "Open";
        var location = Clip(req.Location, 80); var reason = Clip(req.Reason, 80); var calledBy = Clip(req.CalledBy, 40);
        var treating = Clip(req.TreatingVet, 100); var horseText = Clip(req.HorseText, 100);

        int entryId = 0, horse = 0, rider = 0, backNo = 0;
        if (req.EntryID != 0 || req.HorseAutoID != 0)
        {
            var e = await conn.QuerySingleOrDefaultAsync<EntryInTt>(@"
SELECT 0 AS PhaseType, NULL AS PhaseDesc, EntryID, BackNo, HorseAutoID, RiderAutoID FROM tblDraw
WHERE EventNo = @ev AND ((@entry <> 0 AND EntryID = @entry) OR (@entry = 0 AND HorseAutoID = @horse))
ORDER BY IFNULL(Scratched, 0), EntryID LIMIT 1", new { ev = req.EventNo, entry = req.EntryID, horse = req.HorseAutoID });
            if (e == null) return new SaveResult(false, 0, "That horse is not entered at this event.", 404);
            entryId = e.EntryID; horse = e.HorseAutoID ?? 0; rider = e.RiderAutoID ?? 0; backNo = e.BackNo ?? 0;
        }
        else if (horseText.Length == 0) horseText = "Unknown horse";

        if (req.VetRecordID == 0)
        {
            var clientId = string.IsNullOrWhiteSpace(req.ClientId) ? null : Clip(req.ClientId, 60);
            if (clientId != null)
            {
                var seen = await conn.ExecuteScalarAsync<int?>("SELECT VetRecordID FROM tblVetRecords WHERE ClientId = @clientId LIMIT 1", new { clientId });
                if (seen is int s) return new SaveResult(true, s, null);
            }
            if (reason.Length == 0 && (req.Comment ?? "").Trim().Length == 0)
                return new SaveResult(false, 0, "Say why the vet was called (or add a note).");
            try
            {
                await conn.ExecuteAsync(@"
INSERT INTO tblVetRecords (EventNo, Kind, EntryID, HorseAutoID, RiderAutoID, BackNo, HorseText, Location, Reason, CalledBy, TreatingVet,
  Outcome, Closed, CallAtUtc, Comment, CreatedByRiderAutoID, CreatedAtUtc, ClientId)
VALUES (@ev, 3, @entry, @horse, @rider, @bn, @horseText, @location, @reason, @calledBy, @treating, @outcome, @closed, @at, @comment, @caller, @at, @clientId)",
                    new
                    {
                        ev = req.EventNo, entry = entryId == 0 ? (int?)null : entryId, horse = horse == 0 ? (int?)null : horse,
                        rider = rider == 0 ? (int?)null : rider, bn = backNo == 0 ? (int?)null : backNo,
                        horseText = NullIfEmpty(horseText), location = NullIfEmpty(location), reason = NullIfEmpty(reason),
                        calledBy = NullIfEmpty(calledBy), treating = NullIfEmpty(treating), outcome, closed,
                        at, comment = NullIfEmpty(AppendComment(null, req.Comment, name, at)), caller, clientId
                    });
            }
            catch (MySqlException ex) when (ex.Number == 1062 && clientId != null)
            {
                var won = await conn.ExecuteScalarAsync<int?>("SELECT VetRecordID FROM tblVetRecords WHERE ClientId = @clientId LIMIT 1", new { clientId });
                return new SaveResult(true, won ?? 0, null);
            }
            return new SaveResult(true, await conn.ExecuteScalarAsync<int>("SELECT LAST_INSERT_ID()"), null) { BackNo = backNo };
        }

        var old = await conn.QuerySingleOrDefaultAsync<RecordRow>(
            "SELECT * FROM tblVetRecords WHERE VetRecordID = @id AND EventNo = @ev AND Kind = 3", new { id = req.VetRecordID, ev = req.EventNo });
        if (old == null) return new SaveResult(false, 0, "That vet call was not found at this event.", 404);
        var changes = new List<EvoEditField>();
        void Was(string f, string? o, string n) { if ((o ?? "") != n) changes.Add(new EvoEditField(f, o, n.Length == 0 ? null : n)); }
        Was("Outcome", old.Outcome, outcome); Was("Location", old.Location, location); Was("Reason", old.Reason, reason);
        Was("CalledBy", old.CalledBy, calledBy); Was("TreatingVet", old.TreatingVet, treating);
        Was("EntryID", old.EntryID?.ToString(), entryId == 0 ? "" : entryId.ToString());
        await conn.ExecuteAsync(@"
UPDATE tblVetRecords SET EntryID = @entry, HorseAutoID = @horse, RiderAutoID = @rider, BackNo = @bn, HorseText = @horseText,
  Location = @location, Reason = @reason, CalledBy = @calledBy, TreatingVet = @treating, Outcome = @outcome, Closed = @closed,
  Comment = @comment, UpdatedByRiderAutoID = @caller, UpdatedAtUtc = @at
WHERE VetRecordID = @id",
            new
            {
                id = old.VetRecordID, entry = entryId == 0 ? (int?)null : entryId, horse = horse == 0 ? (int?)null : horse,
                rider = rider == 0 ? (int?)null : rider, bn = backNo == 0 ? (int?)null : backNo,
                horseText = entryId != 0 ? null : NullIfEmpty(horseText), location = NullIfEmpty(location), reason = NullIfEmpty(reason),
                calledBy = NullIfEmpty(calledBy), treating = NullIfEmpty(treating), outcome, closed,
                comment = NullIfEmpty(AppendComment(old.Comment, req.Comment, name, at)), caller, at
            });
        // Only the changed details go to the edit log (a first-time detail is not an edit).
        changes = changes.Where(c => !string.IsNullOrEmpty(c.OldValue)).ToList();
        return new SaveResult(true, old.VetRecordID, null) { Changes = changes, BackNo = backNo };
    }

    public static bool MissingTable(Exception ex) => ex is MySqlException m && (m.Number == 1146 || m.Number == 1054);
}
