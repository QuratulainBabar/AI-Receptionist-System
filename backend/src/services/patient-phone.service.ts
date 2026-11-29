import type { Prisma, User } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import {
  isValidPatientPhone,
  normalizePhone,
  phoneKey,
  phoneLookupKeys,
  phonesMatch,
} from "../utils/phone.js";

type PatientPhoneClient = {
  user: typeof prisma.user;
  patientMedicalHistory: typeof prisma.patientMedicalHistory;
  patientPhoneIdentity: typeof prisma.patientPhoneIdentity;
};

function isUniqueConflict(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

/**
 * Persist / refresh the unique phone → patient mapping.
 * Throws 409 if another patient already owns this phoneKey.
 */
export async function syncPatientPhoneIdentity(
  userId: string,
  phone: string,
  client: PatientPhoneClient | Prisma.TransactionClient = prisma,
) {
  const normalized = normalizePhone(phone);
  if (!isValidPatientPhone(normalized)) return null;

  const key = phoneKey(normalized);
  const existingByKey = await client.patientPhoneIdentity.findUnique({
    where: { phoneKey: key },
  });
  if (existingByKey && existingByKey.userId !== userId) {
    throw new AppError(409, "Another patient already uses this phone number");
  }

  // Soft last-10 collisions: prefer explicit identity rows over creating a second key.
  const last10 = key.slice(-10);
  if (last10.length === 10) {
    const cousins = await client.patientPhoneIdentity.findMany({
      where: {
        OR: [{ phoneKey: last10 }, { phoneKey: { endsWith: last10 } }],
        NOT: { userId },
      },
      take: 5,
    });
    const conflict = cousins.find((row) => phonesMatch(row.normalizedPhone, normalized));
    if (conflict) {
      throw new AppError(409, "Another patient already uses this phone number");
    }
  }

  return client.patientPhoneIdentity.upsert({
    where: { userId },
    create: {
      userId,
      phoneKey: key,
      normalizedPhone: normalized,
    },
    update: {
      phoneKey: key,
      normalizedPhone: normalized,
    },
  });
}

async function findPatientMatches(
  phone: string,
  client: PatientPhoneClient,
  options?: { includeInactive?: boolean },
) {
  const normalized = normalizePhone(phone);
  if (!normalized || !isValidPatientPhone(normalized)) return [];

  const keys = phoneLookupKeys(normalized);
  const last10 = phoneKey(normalized).slice(-10);

  const identities = await client.patientPhoneIdentity.findMany({
    where: {
      OR: [
        { phoneKey: { in: keys } },
        ...(last10.length === 10 ? [{ phoneKey: { endsWith: last10 } }] : []),
      ],
    },
    include: { user: true },
    take: 20,
  });

  const matches = new Map<string, User>();
  for (const row of identities) {
    if (!phonesMatch(row.normalizedPhone, normalized)) continue;
    if (!options?.includeInactive && !row.user.isActive) continue;
    if (row.user.role !== "PATIENT") continue;
    matches.set(row.userId, row.user);
  }

  if (matches.size) return [...matches.values()];

  // Legacy fallback for patients not yet backfilled into patient_phone_identities.
  const [users, histories] = await Promise.all([
    client.user.findMany({
      where: {
        role: "PATIENT",
        OR: [{ phone: { in: [normalized, ...keys.map((k) => `+${k}`)] } }, { phone: { endsWith: last10 } }],
      },
      take: 40,
    }),
    client.patientMedicalHistory.findMany({
      where: {
        OR: [
          { phone: { in: [normalized, ...keys.map((k) => `+${k}`)] } },
          { phone: { endsWith: last10 } },
        ],
      },
      include: { user: true },
      take: 40,
    }),
  ]);

  for (const user of users) {
    if (phonesMatch(user.phone, normalized)) matches.set(user.id, user);
  }
  for (const history of histories) {
    if (
      history.user.role === "PATIENT" &&
      phonesMatch(history.phone, normalized) &&
      !matches.has(history.userId)
    ) {
      matches.set(history.userId, history.user);
    }
  }

  return [...matches.values()].filter(
    (user) => options?.includeInactive || user.isActive,
  );
}

/** Prefer the oldest active patient when legacy duplicates still share a number. */
function pickPreferredPatient(matches: User[]) {
  if (!matches.length) return null;
  return [...matches].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  )[0];
}

export async function findPatientIdsByPhone(
  phone: string,
  client: PatientPhoneClient = prisma,
) {
  const matches = await findPatientMatches(phone, client);
  return matches.map((user) => user.id);
}

export async function findPatientByPhone(
  phone: string,
  client: PatientPhoneClient = prisma,
  options?: { includeInactive?: boolean },
) {
  const matches = await findPatientMatches(phone, client, options);
  return pickPreferredPatient(matches);
}

export { isUniqueConflict };
