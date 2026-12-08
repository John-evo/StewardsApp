-- Undo 05_steward_role.sql
DELETE r FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID
WHERE a.AppCode = 'Stewards' AND r.RoleID = 2133966562 AND r.ScreenCode = 'stewards';
