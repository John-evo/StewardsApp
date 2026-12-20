-- Undo sql/07_vet_screen.sql (drops every vet record: only if the Vet screen is being removed).
DELETE r FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID WHERE a.AppCode = 'Stewards' AND r.ScreenCode = 'vet';
DELETE s FROM tblAppScreens s JOIN tblApps a ON a.AutoID = s.AppID WHERE a.AppCode = 'Stewards' AND s.ScreenCode = 'vet';
DELETE FROM tblAppEditActions WHERE ActionID IN (6020, 6021, 6022);
DROP TABLE IF EXISTS tblVetRecords;
