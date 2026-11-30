-- Undo sql/01_stewards_app.sql (removes the EvoStewards catalog rows only).
DELETE r FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID WHERE a.AppCode = 'Stewards';
DELETE s FROM tblAppScreens s JOIN tblApps a ON a.AutoID = s.AppID WHERE a.AppCode = 'Stewards';
DELETE FROM tblApps WHERE AppCode = 'Stewards';
