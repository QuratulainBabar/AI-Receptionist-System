-- Separate emergency escalation records (not linked to appointments).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyEscalationStatus') THEN
    CREATE TYPE "EmergencyEscalationStatus" AS ENUM ('DETECTED', 'NOTIFIED', 'NOTIFICATION_FAILED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "emergency_escalations" (
    "id" TEXT NOT NULL,
    "clinicDoctorUserId" TEXT NOT NULL,
    "patientId" TEXT,
    "patientName" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "callerPhone" TEXT NOT NULL DEFAULT '',
    "synthflowCallId" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL,
    "status" "EmergencyEscalationStatus" NOT NULL DEFAULT 'DETECTED',
    "emergencyCountryCode" TEXT NOT NULL DEFAULT 'US',
    "emergencyNumber" TEXT NOT NULL DEFAULT '911',
    "alertRecipientUserId" TEXT,
    "alertRecipientName" TEXT NOT NULL DEFAULT '',
    "notificationChannel" TEXT NOT NULL DEFAULT '',
    "notificationError" TEXT NOT NULL DEFAULT '',
    "notifiedAt" TIMESTAMP(3),
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "emergency_escalations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "emergency_escalations_clinicDoctorUserId_createdAt_idx"
  ON "emergency_escalations"("clinicDoctorUserId", "createdAt");
CREATE INDEX IF NOT EXISTS "emergency_escalations_status_createdAt_idx"
  ON "emergency_escalations"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "emergency_escalations_synthflowCallId_idx"
  ON "emergency_escalations"("synthflowCallId");
CREATE INDEX IF NOT EXISTS "emergency_escalations_phone_idx"
  ON "emergency_escalations"("phone");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'emergency_escalations_clinicDoctorUserId_fkey'
  ) THEN
    ALTER TABLE "emergency_escalations"
      ADD CONSTRAINT "emergency_escalations_clinicDoctorUserId_fkey"
      FOREIGN KEY ("clinicDoctorUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'emergency_escalations_patientId_fkey'
  ) THEN
    ALTER TABLE "emergency_escalations"
      ADD CONSTRAINT "emergency_escalations_patientId_fkey"
      FOREIGN KEY ("patientId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'emergency_escalations_alertRecipientUserId_fkey'
  ) THEN
    ALTER TABLE "emergency_escalations"
      ADD CONSTRAINT "emergency_escalations_alertRecipientUserId_fkey"
      FOREIGN KEY ("alertRecipientUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
