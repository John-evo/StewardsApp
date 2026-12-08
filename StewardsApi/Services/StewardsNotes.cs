using Dapper;
using Evo.Common;
using MySqlConnector;

namespace StewardsApi.Services;

/// <summary>
/// Steward notes on riders (John, 9 Dec 2026): an interaction a steward had with a rider, saved against the rider at the event and
/// seen by every steward on the event. Who wrote it (and who last changed it) is kept and shown. Table tblStewardRiderNotes
/// (sql/04_steward_notes.sql). Changing a note's text writes the edit log (action 6010) with the old and new text.
/// </summary>
public static class StewardsNotes
{
    public const int ActionNoteEdited = 6010;
    public const int MaxLength = 4000;

    public sealed class NoteRow
    {
        public int NoteID { get; set; }
        public int EventNo { get; set; }
        public int RiderAutoID { get; set; }
        public string? NoteText { get; set; }
        public int CreatedByRiderAutoID { get; set; }
        public DateTime CreatedAtUtc { get; set; }
        public int? UpdatedByRiderAutoID { get; set; }
        public DateTime? UpdatedAtUtc { get; set; }
        public string? CreatedByFirst { get; set; }
        public string? CreatedByLast { get; set; }
        public string? UpdatedByFirst { get; set; }
        public string? UpdatedByLast { get; set; }
        public string? EventDesc { get; set; }
    }

    public sealed record Note(int NoteID, int EventNo, bool ThisEvent, string EventDesc, int RiderAutoID, string Text,
        string CreatedBy, int CreatedByRiderAutoID, string CreatedAtNz, string UpdatedBy, string UpdatedAtNz, bool Mine);

    public sealed class CountRow
    {
        public int RiderAutoID { get; set; }
        public int Count { get; set; }
        public DateTime LastAtUtc { get; set; }
    }

    public sealed class SaveRequest
    {
        public int EventNo { get; set; }
        public int RiderAutoID { get; set; }
        /// <summary>0 = a new note.</summary>
        public int NoteID { get; set; }
        public string? Text { get; set; }
        /// <summary>Offline de-duplication of a new note.</summary>
        public string? ClientNoteId { get; set; }
    }

    static string Name(string? first, string? last) => string.Join(" ", new[] { first, last }.Select(s => (s ?? "").Trim()).Where(s => s.Length > 0));

    const string Select = @"
SELECT n.NoteID, n.EventNo, n.RiderAutoID, n.NoteText, n.CreatedByRiderAutoID, n.CreatedAtUtc, n.UpdatedByRiderAutoID, n.UpdatedAtUtc,
       cb.FirstName AS CreatedByFirst, cb.LastName AS CreatedByLast, ub.FirstName AS UpdatedByFirst, ub.LastName AS UpdatedByLast,
       (SELECT MAX(e.EventDesc) FROM tblSecEvent e WHERE e.EventNo = n.EventNo) AS EventDesc
FROM tblStewardRiderNotes n
LEFT JOIN tblRider cb ON cb.AutoID = n.CreatedByRiderAutoID
LEFT JOIN tblRider ub ON ub.AutoID = n.UpdatedByRiderAutoID
";

    public static Note ToNote(NoteRow r, int eventNo, int caller)
    {
        string Nz(DateTime? utc) => utc.HasValue ? EventWindow.UtcToNz(DateTime.SpecifyKind(utc.Value, DateTimeKind.Utc)).ToString("yyyy-MM-dd HH:mm") : "";
        return new Note(r.NoteID, r.EventNo, r.EventNo == eventNo, (r.EventDesc ?? "").Trim(), r.RiderAutoID, r.NoteText ?? "",
            Name(r.CreatedByFirst, r.CreatedByLast) is { Length: > 0 } c ? c : "#" + r.CreatedByRiderAutoID, r.CreatedByRiderAutoID,
            Nz(r.CreatedAtUtc),
            r.UpdatedByRiderAutoID is int u && u != 0 ? (Name(r.UpdatedByFirst, r.UpdatedByLast) is { Length: > 0 } un ? un : "#" + u) : "",
            Nz(r.UpdatedAtUtc), r.CreatedByRiderAutoID == caller && caller != 0);
    }

    /// <summary>The rider's notes: this event first (newest first), then other events in the last 12 months.</summary>
    public static async Task<List<Note>> LoadAsync(MySqlConnection conn, int eventNo, int riderAutoID, int caller)
    {
        var since = DateTime.UtcNow.AddMonths(-12);
        var rows = await conn.QueryAsync<NoteRow>(Select + @"
WHERE n.RiderAutoID = @riderAutoID AND IFNULL(n.Deleted, 0) = 0 AND (n.EventNo = @eventNo OR n.CreatedAtUtc >= @since)
ORDER BY (n.EventNo = @eventNo) DESC, n.CreatedAtUtc DESC, n.NoteID DESC", new { eventNo, riderAutoID, since });
        return rows.Select(r => ToNote(r, eventNo, caller)).ToList();
    }

    /// <summary>Riders with notes at this event (for the marker on the lists).</summary>
    public static async Task<List<CountRow>> CountsAsync(MySqlConnection conn, int eventNo)
        => (await conn.QueryAsync<CountRow>(@"
SELECT RiderAutoID, COUNT(*) AS Count, MAX(IFNULL(UpdatedAtUtc, CreatedAtUtc)) AS LastAtUtc
FROM tblStewardRiderNotes WHERE EventNo = @eventNo AND IFNULL(Deleted, 0) = 0
GROUP BY RiderAutoID", new { eventNo })).ToList();

    public sealed record SaveResult(bool Ok, int NoteID, bool Created, string? Error, string? OldText);

    /// <summary>Adds a note, or changes the text of one (any steward may correct a note; the edit log keeps the old text).</summary>
    public static async Task<SaveResult> SaveAsync(MySqlConnection conn, SaveRequest req, int caller)
    {
        var text = (req.Text ?? "").Trim();
        if (text.Length == 0) return new SaveResult(false, 0, false, "Type the note first.", null);
        if (text.Length > MaxLength) text = text[..MaxLength];
        var clientId = string.IsNullOrWhiteSpace(req.ClientNoteId) ? null : req.ClientNoteId!.Trim()[..Math.Min(40, req.ClientNoteId!.Trim().Length)];

        if (req.NoteID == 0)
        {
            if (clientId != null)
            {
                var seen = await conn.ExecuteScalarAsync<int?>("SELECT NoteID FROM tblStewardRiderNotes WHERE ClientNoteId = @clientId LIMIT 1", new { clientId });
                if (seen is int s) return new SaveResult(true, s, false, null, null);
            }
            try
            {
                await conn.ExecuteAsync(@"
INSERT INTO tblStewardRiderNotes (EventNo, RiderAutoID, NoteText, CreatedByRiderAutoID, CreatedAtUtc, ClientNoteId)
VALUES (@ev, @rider, @text, @caller, UTC_TIMESTAMP(), @clientId)", new { ev = req.EventNo, rider = req.RiderAutoID, text, caller, clientId });
            }
            catch (MySqlException ex) when (ex.Number == 1062 && clientId != null)
            {
                var won = await conn.ExecuteScalarAsync<int?>("SELECT NoteID FROM tblStewardRiderNotes WHERE ClientNoteId = @clientId LIMIT 1", new { clientId });
                return new SaveResult(true, won ?? 0, false, null, null);
            }
            var id = await conn.ExecuteScalarAsync<int>("SELECT LAST_INSERT_ID()");
            return new SaveResult(true, id, true, null, null);
        }

        var old = await conn.QuerySingleOrDefaultAsync<NoteRow>(
            "SELECT NoteID, EventNo, RiderAutoID, NoteText FROM tblStewardRiderNotes WHERE NoteID = @id AND IFNULL(Deleted, 0) = 0",
            new { id = req.NoteID });
        if (old == null || old.EventNo != req.EventNo || old.RiderAutoID != req.RiderAutoID)
            return new SaveResult(false, 0, false, "That note was not found for this rider at this event.", null);
        if ((old.NoteText ?? "") == text) return new SaveResult(true, old.NoteID, false, null, null);
        await conn.ExecuteAsync(@"
UPDATE tblStewardRiderNotes SET NoteText = @text, UpdatedByRiderAutoID = @caller, UpdatedAtUtc = UTC_TIMESTAMP() WHERE NoteID = @id",
            new { text, caller, id = old.NoteID });
        return new SaveResult(true, old.NoteID, false, null, old.NoteText ?? "");
    }

    public static bool MissingTable(Exception ex)
        => ex is MySqlException m && (m.Number == 1146 || m.Number == 1054);
}
