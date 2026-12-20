-- =============================================================================
-- EvoStewards: Vet screen (John, 21 Dec 2026). Run on the CLONE, then on PRODUCTION. Safe to re-run.
--
-- 1. tblVetRecords: one row per horse per inspection timetable (arrival / 1st / 2nd horse inspection), one row per horse
--    per XC timetable (XC recovery temperature + heart rate at 0-2, 10, 20 min) and one row per vet call.
--    The final result of a 1st / 2nd horse inspection (timetable phase 1 / 4) is ALSO written to tblScores.Inspection1 /
--    Inspection2 the way Access reads it: Accepted or Held = empty, Not accepted = 'V', Withdrawn = 'W' (TrotUp1Result 'C').
-- 2. Edit log actions 6020-6022.
-- 3. tblAppScreens 'vet' (home button "Vet").
-- 4. Lists the roles with "vet" in the name, so you can pick the vet role(s).
-- 5. Maps that role to the Vet screen: put its RoleID in place of 0 below and run step 5 (repeat for a second role).
-- The test event shows the Vet button to everyone on it already. The API re-reads the screen tables every 20 seconds.
-- =============================================================================

-- 1. Vet records
CREATE TABLE IF NOT EXISTS tblVetRecords (
  VetRecordID INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  EventNo INT NOT NULL,
  Kind TINYINT NOT NULL,                 -- 1 inspection, 2 XC recovery, 3 vet call
  TimeTableID INT NULL,
  PhaseType INT NULL,
  EntryID INT NULL,
  HorseAutoID INT NULL,
  RiderAutoID INT NULL,
  BackNo INT NULL,
  HorseText VARCHAR(100) NULL,           -- vet call for a horse not entered ("Unknown horse")
  IdChecked TINYINT NOT NULL DEFAULT 0,
  VaccChecked TINYINT NOT NULL DEFAULT 0,
  Result1 VARCHAR(2) NULL,               -- A accepted, H held, NP not accepted, WD withdrawn
  Result1AtUtc DATETIME NULL,
  Result2 VARCHAR(2) NULL,               -- re-inspection after Held: A / NP
  Result2AtUtc DATETIME NULL,
  FinalResult VARCHAR(2) NULL,
  Temp1 DECIMAL(4,1) NULL, Hr1 INT NULL, Reading1AtUtc DATETIME NULL,   -- XC 0-2 min
  Temp2 DECIMAL(4,1) NULL, Hr2 INT NULL, Reading2AtUtc DATETIME NULL,   -- XC 10 min
  Temp3 DECIMAL(4,1) NULL, Hr3 INT NULL, Reading3AtUtc DATETIME NULL,   -- XC 20 min
  XcOutcome VARCHAR(10) NULL,            -- OK / REFER
  Tags VARCHAR(200) NULL,
  Location VARCHAR(80) NULL,
  Reason VARCHAR(80) NULL,
  CalledBy VARCHAR(40) NULL,
  TreatingVet VARCHAR(100) NULL,
  Outcome VARCHAR(40) NULL,              -- vet call: Open / Fit to continue / Treated, stays / Withdrawn / Referred to clinic
  Closed TINYINT NOT NULL DEFAULT 0,
  CallAtUtc DATETIME NULL,
  Comment TEXT NULL,                     -- lines "HH:mm Name: text", newest last
  CreatedByRiderAutoID INT NOT NULL,
  CreatedAtUtc DATETIME NOT NULL,
  UpdatedByRiderAutoID INT NULL,
  UpdatedAtUtc DATETIME NULL,
  ClientId VARCHAR(60) NULL,
  UNIQUE KEY UX_VetRecord_Client (ClientId),
  KEY IX_VetRecord_EventKind (EventNo, Kind),
  KEY IX_VetRecord_Entry (EventNo, TimeTableID, EntryID)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2. Edit log
INSERT IGNORE INTO tblAppEditActions (ActionID, AppCode, Description) VALUES
 (6020, 'Stewards', 'Vet horse inspection result (tblScores.Inspection1/2)'),
 (6021, 'Stewards', 'Vet XC recovery reading changed'),
 (6022, 'Stewards', 'Vet call changed');

-- 3. Vet screen
INSERT INTO tblAppScreens (AppID, ScreenCode, Label, SortOrder, IsActive)
SELECT a.AutoID, 'vet', 'Vet', 25, 1
FROM tblApps a
WHERE a.AppCode = 'Stewards'
ON DUPLICATE KEY UPDATE Label = VALUES(Label), IsActive = 1;

-- 4. Which role(s) are the vets?
SELECT AutoID AS RoleID, RoleDescription FROM tblRoles WHERE RoleDescription LIKE '%vet%' ORDER BY RoleDescription;

-- 5. Vet role -> Vet screen (replace 0 with the RoleID from step 4)
SET @VetRoleID = 0;
INSERT INTO tblAppRoleScreens (AppID, RoleID, ScreenCode)
SELECT a.AutoID, @VetRoleID, 'vet'
FROM tblApps a
WHERE a.AppCode = 'Stewards' AND @VetRoleID <> 0
  AND NOT EXISTS (SELECT 1 FROM tblAppRoleScreens e WHERE e.AppID = a.AutoID AND e.RoleID = @VetRoleID AND e.ScreenCode = 'vet');

-- Check
SELECT COUNT(*) AS VetRecords FROM tblVetRecords;
SELECT r.ScreenCode, r.RoleID, ro.RoleDescription
FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID LEFT JOIN tblRoles ro ON ro.AutoID = r.RoleID
WHERE a.AppCode = 'Stewards';
