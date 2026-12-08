-- =============================================================================
-- EvoStewards: role Stewards (2133966562, John 9 Dec 2026) opens the Stewards screen. Run on the CLONE, then PRODUCTION. Safe to re-run.
-- People with this role on a live event get the Stewards button. The API re-reads these tables every 20 seconds: no deploy needed.
-- =============================================================================
INSERT INTO tblAppRoleScreens (AppID, RoleID, ScreenCode)
SELECT a.AutoID, 2133966562, 'stewards'
FROM tblApps a
WHERE a.AppCode = 'Stewards'
  AND NOT EXISTS (SELECT 1 FROM tblAppRoleScreens e WHERE e.AppID = a.AutoID AND e.RoleID = 2133966562 AND e.ScreenCode = 'stewards');

-- Check
SELECT r.ScreenCode, r.RoleID, ro.RoleDescription
FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID LEFT JOIN tblRoles ro ON ro.AutoID = r.RoleID
WHERE a.AppCode = 'Stewards';
