-- Undo 08_rename_evowelfare.sql
UPDATE tblApps SET Name = 'EvoStewards' WHERE AppCode = 'Stewards';
