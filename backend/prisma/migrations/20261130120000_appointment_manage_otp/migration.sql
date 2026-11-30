-- CreateTable
CREATE TABLE "appointment_manage_otps" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_manage_otps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_manage_sessions" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_manage_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "appointment_manage_otps_email_createdAt_idx" ON "appointment_manage_otps"("email", "createdAt");

-- CreateIndex
CREATE INDEX "appointment_manage_otps_userId_createdAt_idx" ON "appointment_manage_otps"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "appointment_manage_otps_expiresAt_idx" ON "appointment_manage_otps"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "appointment_manage_sessions_tokenHash_key" ON "appointment_manage_sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "appointment_manage_sessions_userId_createdAt_idx" ON "appointment_manage_sessions"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "appointment_manage_sessions_expiresAt_idx" ON "appointment_manage_sessions"("expiresAt");

-- AddForeignKey
ALTER TABLE "appointment_manage_otps" ADD CONSTRAINT "appointment_manage_otps_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_manage_sessions" ADD CONSTRAINT "appointment_manage_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
