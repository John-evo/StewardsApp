-- =============================================================================
-- EvoStewards: Yarding coordinator screen (John, 18 Dec 2026). Run on the CLONE, then on PRODUCTION. Safe to re-run.
--
-- 1. tblAppScreens 'yarding' (home button "Yarding").
-- 2. Lists the roles with "yard" in the name, so you can pick the yarding coordinator role.
-- 3. Maps that role to the Yarding screen: put its RoleID in place of 0 below and run step 3.
-- The test event shows the Yarding button to everyone on it already. The API re-reads these tables every 20 seconds:
-- no deploy needed after a change.
-- =============================================================================

-- 1. Yarding screen
INSERT INTO tblAppScreens (AppID, ScreenCode, Label, SortOrder, IsActive)
SELECT a.AutoID, 'yarding', 'Yarding', 30, 1
FROM tblApps a
WHERE a.AppCode = 'Stewards'
ON DUPLICATE KEY UPDATE Label = VALUES(Label), IsActive = 1;

-- 2. Which role is the yarding coordinator?
SELECT AutoID AS RoleID, RoleDescription FROM tblRoles WHERE RoleDescription LIKE '%yard%' ORDER BY RoleDescription;

-- 3. Yarding role -> Yarding screen (replace 0 with the RoleID from step 2)
SET @YardingRoleID = 0;
INSERT INTO tblAppRoleScreens (AppID, RoleID, ScreenCode)
SELECT a.AutoID, @YardingRoleID, 'yarding'
FROM tblApps a
WHERE a.AppCode = 'Stewards' AND @YardingRoleID <> 0
  AND NOT EXISTS (SELECT 1 FROM tblAppRoleScreens e WHERE e.AppID = a.AutoID AND e.RoleID = @YardingRoleID AND e.ScreenCode = 'yarding');

-- Check
SELECT r.ScreenCode, r.RoleID, ro.RoleDescription
FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID LEFT JOIN tblRoles ro ON ro.AutoID = r.RoleID
WHERE a.AppCode = 'Stewards';
