/**
 * Backfill patient_phone_identities from User.phone + PatientMedicalHistory.phone.
 * When multiple patients share a phoneKey, keeps the oldest and leaves the rest
 * for report-duplicate-patients.ts (no automatic merge).
 *
 * Usage: npx tsx scripts/backfill-patient-phone-identities.ts
 */
import { prisma } from "../src/lib/prisma.js";
import { isValidPatientPhone, normalizePhone, phoneKey } from "../src/utils/phone.js";
import crypto from "node:crypto";

type Candidate = {
  userId: string;
  createdAt: Date;
  normalizedPhone: string;
  key: string;
  source: "user" | "history";
};

async function main() {
  const [users, histories] = await Promise.all([
    prisma.user.findMany({
      where: { role: "PATIENT" },
      select: { id: true, phone: true, createdAt: true },
    }),
    prisma.patientMedicalHistory.findMany({
      select: { userId: true, phone: true, user: { select: { createdAt: true, role: true } } },
    }),
  ]);

  const byKey = new Map<string, Candidate[]>();

  const add = (candidate: Candidate) => {
    const list = byKey.get(candidate.key) ?? [];
    list.push(candidate);
    byKey.set(candidate.key, list);
  };

  for (const user of users) {
    const normalized = normalizePhone(user.phone);
    if (!isValidPatientPhone(normalized)) continue;
    add({
      userId: user.id,
      createdAt: user.createdAt,
      normalizedPhone: normalized,
      key: phoneKey(normalized),
      source: "user",
    });
  }

  for (const history of histories) {
    if (history.user.role !== "PATIENT") continue;
    const normalized = normalizePhone(history.phone);
    if (!isValidPatientPhone(normalized)) continue;
    add({
      userId: history.userId,
      createdAt: history.user.createdAt,
      normalizedPhone: normalized,
      key: phoneKey(normalized),
      source: "history",
    });
  }

  let created = 0;
  let skippedDuplicate = 0;
  let alreadyPresent = 0;

  for (const [key, candidates] of byKey) {
    const uniqueUsers = new Map<string, Candidate>();
    for (const row of candidates) {
      const prev = uniqueUsers.get(row.userId);
      if (!prev || row.source === "user") uniqueUsers.set(row.userId, row);
    }
    const sorted = [...uniqueUsers.values()].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.userId.localeCompare(b.userId),
    );
    const winner = sorted[0];
    if (sorted.length > 1) skippedDuplicate += sorted.length - 1;

    const existing = await prisma.patientPhoneIdentity.findUnique({ where: { phoneKey: key } });
    if (existing) {
      alreadyPresent += 1;
      continue;
    }
    const owned = await prisma.patientPhoneIdentity.findUnique({ where: { userId: winner.userId } });
    if (owned) {
      // User already has another identity key — leave for manual review.
      skippedDuplicate += 1;
      continue;
    }

    await prisma.patientPhoneIdentity.create({
      data: {
        id: crypto.randomUUID().replace(/-/g, "").slice(0, 24),
        phoneKey: key,
        normalizedPhone: winner.normalizedPhone,
        userId: winner.userId,
      },
    });
    created += 1;

    // Keep User.phone aligned for the winner.
    await prisma.user.update({
      where: { id: winner.userId },
      data: { phone: winner.normalizedPhone },
    });
    await prisma.patientMedicalHistory.upsert({
      where: { userId: winner.userId },
      create: { userId: winner.userId, phone: winner.normalizedPhone },
      update: { phone: winner.normalizedPhone },
    });
  }

  console.log(
    JSON.stringify(
      {
        phoneGroups: byKey.size,
        identitiesCreated: created,
        alreadyPresent,
        duplicateUsersLeftUnmerged: skippedDuplicate,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
