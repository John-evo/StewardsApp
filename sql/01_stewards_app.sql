-- =============================================================================
-- EvoStewards: app catalog rows (run on the CLONE, then on PRODUCTION). MySQL 8 / Aurora, EquestrianEntries. Safe to re-run.
--
-- 1. tblApps row 'Stewards' (test event = 2135888624 Multi-Discipline Test Event, the same as Showing).
-- 2. tblAppScreens 'stewards' (the Stewards screen). Medics and yarding get their own screens later.
-- 3. Which roles count as stewards: step 3 lists the candidates; pick them, then run step 4 with their AutoIDs.
--
-- The API re-reads these tables every 20 seconds: no deploy needed after a change.
-- Until step 4 has run, EvoStewards has no roles, so only people already on the test event can open it.
-- =============================================================================

-- 1. App row
INSERT INTO tblApps (AppCode, Name, Path, TestEventNo, TestDatabase, IsActive, AppDescription)
SELECT 'Stewards', 'EvoStewards', '/stewardsapp', 2135888624, 'Production', 1, 'Stewards, medics, yarding'
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM tblApps WHERE AppCode = 'Stewards');

-- 2. Stewards screen
INSERT INTO tblAppScreens (AppID, ScreenCode, Label, SortOrder, IsActive)
SELECT a.AutoID, 'stewards', 'Stewards', 10, 1
FROM tblApps a
WHERE a.AppCode = 'Stewards'
ON DUPLICATE KEY UPDATE Label = VALUES(Label), IsActive = 1;

-- 3. Candidate roles (read only). Pick the ones that should open the Stewards screen.
SELECT r.AutoID, r.RoleDescription, r.RoleType,
       (SELECT COUNT(*) FROM tblEventPeople ep WHERE ep.RoleID = r.AutoID) AS TimesUsed
FROM tblRoles r
WHERE IFNULL(r.Inactive, 0) = 0
  AND r.RoleDescription LIKE '%steward%'
ORDER BY TimesUsed DESC, r.RoleDescription;

-- 4. Give the Stewards screen to the chosen roles: replace the numbers in the list, then run.
-- INSERT INTO tblAppRoleScreens (AppID, RoleID, ScreenCode)
-- SELECT a.AutoID, r.RoleID, 'stewards'
-- FROM tblApps a
-- JOIN (SELECT 111111111 AS RoleID UNION ALL SELECT 222222222) r
-- WHERE a.AppCode = 'Stewards'
--   AND NOT EXISTS (SELECT 1 FROM tblAppRoleScreens e WHERE e.AppID = a.AutoID AND e.RoleID = r.RoleID AND e.ScreenCode = 'stewards');

-- Check
SELECT a.AutoID, a.AppCode, a.TestEventNo, s.ScreenCode, s.Label
FROM tblApps a LEFT JOIN tblAppScreens s ON s.AppID = a.AutoID
WHERE a.AppCode = 'Stewards';
SELECT r.ScreenCode, r.RoleID FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID WHERE a.AppCode = 'Stewards';
