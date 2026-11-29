-- Optional Google Maps pin for Clinic Knowledge Base physical locations.
ALTER TABLE "clinic_knowledge_base"
  ADD COLUMN IF NOT EXISTS "latitude" DOUBLE PRECISION;

ALTER TABLE "clinic_knowledge_base"
  ADD COLUMN IF NOT EXISTS "longitude" DOUBLE PRECISION;
