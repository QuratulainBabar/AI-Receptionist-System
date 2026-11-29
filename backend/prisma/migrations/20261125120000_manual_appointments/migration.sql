-- CreateEnum
CREATE TYPE "AppointmentSource" AS ENUM ('AI_AGENT', 'MANUAL');

-- AlterTable
ALTER TABLE "appointments"
ADD COLUMN "source" "AppointmentSource" NOT NULL DEFAULT 'AI_AGENT',
ADD COLUMN "notes" TEXT NOT NULL DEFAULT '';
