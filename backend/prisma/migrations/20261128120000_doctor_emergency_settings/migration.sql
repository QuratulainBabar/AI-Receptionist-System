-- Clinic emergency settings on the owning doctor's profile.
ALTER TABLE "doctor_profiles"
  ADD COLUMN IF NOT EXISTS "emergencyCountryCode" TEXT NOT NULL DEFAULT 'US';

ALTER TABLE "doctor_profiles"
  ADD COLUMN IF NOT EXISTS "emergencyNumber" TEXT NOT NULL DEFAULT '911';

ALTER TABLE "doctor_profiles"
  ADD COLUMN IF NOT EXISTS "emergencyAlertRecipientUserId" TEXT NOT NULL DEFAULT '';
