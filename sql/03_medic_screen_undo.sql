-- Undo 03_medic_screen.sql (the falls and checks already recorded stay in tblIncidents_Events).
DELETE r FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID WHERE a.AppCode = 'Stewards' AND r.ScreenCode = 'medic';
DELETE s FROM tblAppScreens s JOIN tblApps a ON a.AutoID = s.AppID WHERE a.AppCode = 'Stewards' AND s.ScreenCode = 'medic';
