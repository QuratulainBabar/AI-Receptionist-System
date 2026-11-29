-- Clinic Knowledge Base for Doctor Dashboard → My Clinic (AI receptionist facts).
CREATE TABLE IF NOT EXISTS "clinic_knowledge_base" (
  "id" TEXT NOT NULL,
  "doctorUserId" TEXT NOT NULL,
  "clinicType" TEXT NOT NULL DEFAULT 'physical',
  "clinicHours" JSONB,
  "insuranceProviders" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "addressLine1" TEXT NOT NULL DEFAULT '',
  "addressLine2" TEXT NOT NULL DEFAULT '',
  "addressCity" TEXT NOT NULL DEFAULT '',
  "addressState" TEXT NOT NULL DEFAULT '',
  "addressPostalCode" TEXT NOT NULL DEFAULT '',
  "addressCountry" TEXT NOT NULL DEFAULT '',
  "directions" TEXT NOT NULL DEFAULT '',
  "availableServices" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "clinic_knowledge_base_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "clinic_knowledge_base_doctorUserId_key"
  ON "clinic_knowledge_base"("doctorUserId");

CREATE INDEX IF NOT EXISTS "clinic_knowledge_base_clinicType_idx"
  ON "clinic_knowledge_base"("clinicType");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clinic_knowledge_base_doctorUserId_fkey'
  ) THEN
    ALTER TABLE "clinic_knowledge_base"
      ADD CONSTRAINT "clinic_knowledge_base_doctorUserId_fkey"
      FOREIGN KEY ("doctorUserId") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
