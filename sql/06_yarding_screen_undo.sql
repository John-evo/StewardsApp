-- Undo 06_yarding_screen.sql: removes the Yarding screen and its role mappings from EvoStewards.
DELETE r FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID WHERE a.AppCode = 'Stewards' AND r.ScreenCode = 'yarding';
DELETE s FROM tblAppScreens s JOIN tblApps a ON a.AutoID = s.AppID WHERE a.AppCode = 'Stewards' AND s.ScreenCode = 'yarding';
