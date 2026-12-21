-- =============================================================================
-- EvoWelfare (was EvoStewards): rename the app's display name in the catalog (John, 21 Dec 2026).
-- Run on the CLONE, then on PRODUCTION. Safe to re-run. Only the display name changes:
-- AppCode 'Stewards', Path '/stewardsapp', screens and role mappings stay as they are.
-- =============================================================================
UPDATE tblApps SET Name = 'EvoWelfare' WHERE AppCode = 'Stewards';
SELECT AutoID, AppCode, Name, Path FROM tblApps WHERE AppCode = 'Stewards';
