-- =============================================================================
-- EvoStewards: steward notes on riders (John, 9 Dec 2026). Run on the CLONE, then on PRODUCTION. Safe to re-run.
-- A steward's interaction with a rider, saved against the rider at the event, seen by every steward on the event.
-- Who wrote it and who last changed it are kept. Changing a note's text is also in the edit log (action 6010) with the old text.
-- =============================================================================

CREATE TABLE IF NOT EXISTS tblStewardRiderNotes (
  NoteID INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  EventNo INT NOT NULL,
  RiderAutoID INT NOT NULL,
  NoteText VARCHAR(4000) NOT NULL,
  CreatedByRiderAutoID INT NOT NULL,
  CreatedAtUtc DATETIME NOT NULL,
  UpdatedByRiderAutoID INT NULL,
  UpdatedAtUtc DATETIME NULL,
  Deleted TINYINT NOT NULL DEFAULT 0,
  ClientNoteId VARCHAR(40) NULL,
  UNIQUE KEY UX_StewardNote_Client (ClientNoteId),
  KEY IX_StewardNote_EventRider (EventNo, RiderAutoID),
  KEY IX_StewardNote_Rider (RiderAutoID, CreatedAtUtc)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO tblAppEditActions (ActionID, AppCode, Description) VALUES
 (6010, 'Stewards', 'Steward note on a rider changed');

-- Check
SELECT COUNT(*) AS Notes FROM tblStewardRiderNotes;
SELECT * FROM tblAppEditActions WHERE ActionID = 6010;
