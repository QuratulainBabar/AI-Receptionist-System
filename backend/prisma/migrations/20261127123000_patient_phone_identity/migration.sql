-- Unique patient phone identity (prevents duplicate PATIENT users for the same mobile).
CREATE TABLE IF NOT EXISTS "patient_phone_identities" (
    "id" TEXT NOT NULL,
    "phoneKey" TEXT NOT NULL,
    "normalizedPhone" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "patient_phone_identities_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "patient_phone_identities_phoneKey_key" ON "patient_phone_identities"("phoneKey");
CREATE UNIQUE INDEX IF NOT EXISTS "patient_phone_identities_userId_key" ON "patient_phone_identities"("userId");
CREATE INDEX IF NOT EXISTS "patient_phone_identities_normalizedPhone_idx" ON "patient_phone_identities"("normalizedPhone");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'patient_phone_identities_userId_fkey'
  ) THEN
    ALTER TABLE "patient_phone_identities"
      ADD CONSTRAINT "patient_phone_identities_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "users_phone_idx" ON "users"("phone");
CREATE INDEX IF NOT EXISTS "patient_medical_histories_phone_idx" ON "patient_medical_histories"("phone");
