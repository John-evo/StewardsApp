-- =============================================================================
-- EvoStewards: Medic screen (rider falls + medic checks, 9 Dec 2026). Run on the CLONE, then on PRODUCTION. Safe to re-run.
--
-- RUN FIRST: evo-server-common sql/004_rider_medical.sql (new columns on tblIncidents_Events, incident type
-- "Medic check (no fall)", edit log actions 6001-6004). Without it the Medic screen says the database is not set up yet.
--
-- 1. tblAppScreens 'medic'.
-- 2. Role Medic (1051926308, John 9 Dec) opens the Medic screen. Fall alerts go to people with this screen on the event.
-- The API re-reads these tables every 20 seconds: no deploy needed after a change.
-- =============================================================================

-- 1. Medic screen
INSERT INTO tblAppScreens (AppID, ScreenCode, Label, SortOrder, IsActive)
SELECT a.AutoID, 'medic', 'Medic', 20, 1
FROM tblApps a
WHERE a.AppCode = 'Stewards'
ON DUPLICATE KEY UPDATE Label = VALUES(Label), IsActive = 1;

-- 2. Medic role -> Medic screen
INSERT INTO tblAppRoleScreens (AppID, RoleID, ScreenCode)
SELECT a.AutoID, 1051926308, 'medic'
FROM tblApps a
WHERE a.AppCode = 'Stewards'
  AND NOT EXISTS (SELECT 1 FROM tblAppRoleScreens e WHERE e.AppID = a.AutoID AND e.RoleID = 1051926308 AND e.ScreenCode = 'medic');

-- Check
SELECT s.ScreenCode, s.Label, s.IsActive FROM tblAppScreens s JOIN tblApps a ON a.AutoID = s.AppID WHERE a.AppCode = 'Stewards';
SELECT r.ScreenCode, r.RoleID, ro.RoleDescription
FROM tblAppRoleScreens r JOIN tblApps a ON a.AutoID = r.AppID LEFT JOIN tblRoles ro ON ro.AutoID = r.RoleID
WHERE a.AppCode = 'Stewards';
