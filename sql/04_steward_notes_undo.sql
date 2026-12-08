-- Undo 04_steward_notes.sql. WARNING: drops every steward note.
DROP TABLE IF EXISTS tblStewardRiderNotes;
DELETE FROM tblAppEditActions WHERE ActionID = 6010;
