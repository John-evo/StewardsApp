using Dapper;
using MySqlConnector;

namespace StewardsApi.Services;

/// <summary>
/// One rider's details for the Stewards Details screen (John, 7 Dec 2026): their phone numbers (tblRider), the after-hours
/// contact for this event (tblSecRiderEvent.AfterHoursContact / AfterHoursContactCell), the account holder who entered them
/// (tblDraw.LoggedOnRider -> tblRider name and cell) only when the rider is under 18, then each animal with its back numbers
/// and yard numbers (tblYards). Only riders with an unscratched entry at the event are served. Personal contact data: the
/// endpoint checks the steward screen role, and phone numbers are blanked on the test event (as XC/SJ hide phones there).
/// Read only.
/// </summary>
public static class StewardsRiderDetails
{
    // Class with properties, not a positional record: Dapper maps a record only when every column type matches exactly
    // (MySQL IFNULL/COALESCE give BIGINT, which broke the read with "matching signature (System.Int64 ...)").
    public sealed class PersonRow { public int AutoID { get; set; } public string? FirstName { get; set; } public string? LastName { get; set; } public string? PhoneMobile { get; set; } public string? PhoneHome { get; set; } public DateTime? DateOfBirth { get; set; } }
    // Class with properties, not a positional record: Dapper maps a record only when every column type matches exactly
    // (MySQL IFNULL/COALESCE give BIGINT, which broke the read with "matching signature (System.Int64 ...)").
    public sealed class EntryRow { public int HorseAutoID { get; set; } public string? HorseName { get; set; } public int? BackNo { get; set; } public int? LoggedOnRider { get; set; } }
    // Class with properties, not a positional record: Dapper maps a record only when every column type matches exactly
    // (MySQL IFNULL/COALESCE give BIGINT, which broke the read with "matching signature (System.Int64 ...)").
    public sealed class AfterHoursRow { public string? AfterHoursContact { get; set; } public string? AfterHoursContactCell { get; set; } }

    public sealed record Animal(int HorseAutoID, string HorseName, int[] BackNos, string[] YardNos);
    /// <summary>RiderAutoID: the person's Evo account (account holder), 0 for the after-hours contact (name and cell only).</summary>
    public sealed record Contact(string Name, string Phone, int RiderAutoID = 0);
    public sealed record Details(int RiderAutoID, string FirstName, string LastName, int? Age, bool AgeKnown, bool Under18,
        string PhoneMobile, string PhoneHome, Contact? AfterHours, Contact[] AccountHolders, Animal[] Animals, bool PhonesHidden,
        string[] RiderYardNos);

    /// <summary>Null when the rider has no unscratched entry at the event.</summary>
    public static async Task<Details?> LoadAsync(MySqlConnection conn, int eventNo, int riderAutoID, bool hidePhones, DateTime todayNz)
    {
        if (riderAutoID == 0) return null;
        var entries = (await conn.QueryAsync<EntryRow>(@"
SELECT IFNULL(d.HorseAutoID, 0) AS HorseAutoID, h.HorseName, d.BackNo, d.LoggedOnRider
FROM tblDraw d
LEFT JOIN tblSecHorses h ON h.HorseAutoID = d.HorseAutoID
WHERE d.EventNo = @eventNo AND d.RiderAutoID = @riderAutoID AND IFNULL(d.Scratched, 0) = 0",
            new { eventNo, riderAutoID })).ToList();
        if (entries.Count == 0) return null;

        var rider = await conn.QueryFirstOrDefaultAsync<PersonRow>(@"
SELECT AutoID, FirstName, LastName, PhoneMobile, PhoneHome, DateOfBirth FROM tblRider WHERE AutoID = @riderAutoID",
            new { riderAutoID });
        if (rider == null) return null;

        AfterHoursRow? afterHours = null;
        try
        {
            afterHours = await conn.QueryFirstOrDefaultAsync<AfterHoursRow>(@"
SELECT AfterHoursContact, AfterHoursContactCell FROM tblSecRiderEvent
WHERE EventNo = @eventNo AND RiderAutoID = @riderAutoID
  AND (TRIM(IFNULL(AfterHoursContact, '')) <> '' OR TRIM(IFNULL(AfterHoursContactCell, '')) <> '')
ORDER BY AutoID DESC LIMIT 1", new { eventNo, riderAutoID });
        }
        catch (Exception ex) { Console.WriteLine($"[Stewards] after-hours read skipped: {ex.Message}"); }

        var (age, under18) = AgeOn(rider.DateOfBirth, todayNz);
        var holders = new List<PersonRow>();
        if (under18)
        {
            var ids = entries.Select(e => e.LoggedOnRider ?? 0).Where(id => id != 0 && id != riderAutoID).Distinct().ToArray();
            if (ids.Length > 0)
                holders = (await conn.QueryAsync<PersonRow>(@"
SELECT AutoID, FirstName, LastName, PhoneMobile, PhoneHome, DateOfBirth FROM tblRider WHERE AutoID IN @ids", new { ids })).ToList();
        }

        List<StewardsRiders.YardRow> yards;
        try
        {
            var horseIds = entries.Select(e => e.HorseAutoID).Where(h => h != 0).Distinct().ToArray();
            yards = (await conn.QueryAsync<StewardsRiders.YardRow>(@"
SELECT YardNo, RiderAutoID, HorseAutoID FROM tblYards
WHERE EventNo = @eventNo AND TRIM(IFNULL(YardNo, '')) <> ''
  AND (RiderAutoID = @riderAutoID OR HorseAutoID IN @horseIds)",
                new { eventNo, riderAutoID, horseIds = horseIds.Length > 0 ? horseIds : new[] { int.MinValue } })).ToList();
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Stewards] tblYards read skipped: {ex.Message}");
            yards = new();
        }
        return Build(rider, entries, afterHours, holders, yards, hidePhones, age, under18);
    }

    /// <summary>Whole years on the given NZ date; Under18 false when the date of birth is not recorded.</summary>
    public static (int? Age, bool Under18) AgeOn(DateTime? dob, DateTime todayNz)
    {
        if (dob is not DateTime d || d.Year < 1900 || d.Date > todayNz.Date) return (null, false);
        int age = todayNz.Year - d.Year;
        if (todayNz.Month < d.Month || (todayNz.Month == d.Month && todayNz.Day < d.Day)) age--;
        return (age, age < 18);
    }

    private static string Name(string? first, string? last) => string.Join(" ", new[] { first, last }
        .Select(s => (s ?? "").Trim()).Where(s => s.Length > 0));

    /// <summary>Puts the details together (pure; no database).</summary>
    public static Details Build(PersonRow rider, IEnumerable<EntryRow> entries, AfterHoursRow? afterHours, IEnumerable<PersonRow> holders,
        IEnumerable<StewardsRiders.YardRow> yards, bool hidePhones, int? age, bool under18)
    {
        string Phone(string? p) => hidePhones ? "" : (p ?? "").Trim();
        var yardList = yards.Where(y => !string.IsNullOrWhiteSpace(y.YardNo)).ToList();
        var entryList = entries.ToList();

        var animals = entryList.Where(e => e.HorseAutoID != 0)
            .GroupBy(e => e.HorseAutoID)
            .Select(g => new Animal(
                g.Key,
                (g.Select(e => e.HorseName).FirstOrDefault(n => !string.IsNullOrWhiteSpace(n)) ?? "").Trim(),
                g.Select(e => e.BackNo ?? 0).Where(b => b != 0).Distinct().OrderBy(b => b).ToArray(),
                yardList.Where(y => (y.HorseAutoID ?? 0) == g.Key).Select(y => y.YardNo!.Trim())
                    .Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(y => y, StringComparer.OrdinalIgnoreCase).ToArray()))
            .OrderBy(a => a.BackNos.Length == 0 ? int.MaxValue : a.BackNos[0]).ThenBy(a => a.HorseName, StringComparer.OrdinalIgnoreCase)
            .ToArray();

        // Yards booked against the rider with no horse (e.g. rider-only classes)
        var riderYards = yardList.Where(y => (y.RiderAutoID ?? 0) == rider.AutoID && (y.HorseAutoID ?? 0) == 0)
            .Select(y => y.YardNo!.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();

        Contact? ah = null;
        if (afterHours != null)
        {
            var n = (afterHours.AfterHoursContact ?? "").Trim();
            var c = Phone(afterHours.AfterHoursContactCell);
            if (n.Length > 0 || c.Length > 0) ah = new Contact(n, c);
        }

        var holderContacts = under18
            ? holders.Where(h => h.AutoID != rider.AutoID)
                .Select(h => new Contact(Name(h.FirstName, h.LastName), Phone(string.IsNullOrWhiteSpace(h.PhoneMobile) ? h.PhoneHome : h.PhoneMobile), h.AutoID))
                .Where(h => h.Name.Length > 0 || h.Phone.Length > 0).ToArray()
            : Array.Empty<Contact>();

        return new Details(rider.AutoID, (rider.FirstName ?? "").Trim(), (rider.LastName ?? "").Trim(), age, age.HasValue, under18,
            Phone(rider.PhoneMobile), Phone(rider.PhoneHome), ah, holderContacts, animals, hidePhones, riderYards);
    }
}
