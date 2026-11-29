import type { User } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import { digitsOnly, isValidPatientPhone, normalizePhone } from "../utils/phone.js";
import {
  parseAgeOrDobToAge,
  parseBloodGroup,
} from "../utils/patient-demographics.js";
import {
  generateUniqueReference,
  hashPassword,
  toPrismaRole,
} from "./auth.helpers.js";
import { logPatientActivity } from "./activity.service.js";
import {
  findPatientByPhone,
  isUniqueConflict,
  syncPatientPhoneIdentity,
} from "./patient-phone.service.js";
import {
  FALLBACK_PATIENT_NAME,
  resolvedPatientName,
} from "./synthflow-fields.service.js";
import crypto from "node:crypto";

function placeholderEmail(phone: string) {
  const digits = digitsOnly(phone) || crypto.randomBytes(4).toString("hex");
  return `voice.${digits}@patients.receptionist.local`;
}

async function uniqueEmail(base: string) {
  const normalized = base.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email: normalized } });
  if (!existing) return normalized;
  const [local, domain] = normalized.split("@");
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${local}+${suffix}@${domain || "patients.receptionist.local"}`;
}

function phonesEqual(a: string, b: string) {
  return normalizePhone(a) === normalizePhone(b);
}

export type VoicePatientDemographics = {
  /** Raw age or DOB text from the agent. */
  ageOrDob?: string | null;
  /** Raw blood group text from the agent. */
  bloodGroup?: string | null;
};

function resolveVoiceDemographics(input: VoicePatientDemographics) {
  const age = parseAgeOrDobToAge(input.ageOrDob ?? "");
  const bloodGroup = parseBloodGroup(input.bloodGroup ?? "");
  return { age, bloodGroup };
}

/** Persist valid age/bloodGroup onto PatientMedicalHistory without clearing Unknown answers. */
export async function applyVoicePatientDemographics(
  userId: string,
  phone: string,
  demographics: VoicePatientDemographics,
  client: Pick<typeof prisma, "patientMedicalHistory"> = prisma,
) {
  const { age, bloodGroup } = resolveVoiceDemographics(demographics);

  // Only write valid new values. Unknown/declined never clears prior age or blood group.
  await client.patientMedicalHistory.upsert({
    where: { userId },
    create: {
      userId,
      phone,
      ...(age != null ? { age } : {}),
      ...(bloodGroup ? { bloodGroup } : {}),
    },
    update: {
      phone,
      ...(age != null ? { age } : {}),
      ...(bloodGroup ? { bloodGroup } : {}),
    },
  });
}

export async function registerPatientFromPhone(input: {
  fullName: string;
  phone: string;
  email?: string;
  ageOrDob?: string | null;
  bloodGroup?: string | null;
}) {
  const phone = normalizePhone(input.phone);
  if (!isValidPatientPhone(phone)) {
    throw new AppError(400, "A valid phone number is required to register a patient");
  }

  const name = resolvedPatientName(input.fullName, "");
  if (!name) {
    throw new AppError(400, "Patient full name is required");
  }

  const demographics = {
    ageOrDob: input.ageOrDob,
    bloodGroup: input.bloodGroup,
  };

  const existing = await findPatientByPhone(phone);
  if (existing) {
    if (!existing.phone?.trim() || !phonesEqual(existing.phone, phone)) {
      await prisma.user.update({
        where: { id: existing.id },
        data: { phone },
      });
    }
    await syncPatientPhoneIdentity(existing.id, phone).catch(() => undefined);
    await applyVoicePatientDemographics(existing.id, phone, demographics);
    return prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
  }

  const email = await uniqueEmail(input.email?.trim() || placeholderEmail(phone));
  const reference = await generateUniqueReference(toPrismaRole("patient"));
  const passwordHash = await hashPassword(crypto.randomBytes(16).toString("hex"));
  const { age, bloodGroup } = resolveVoiceDemographics(demographics);

  try {
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          fullName: name,
          passwordHash,
          role: "PATIENT",
          reference,
          isActive: true,
          phone,
        },
      });

      await tx.patientMedicalHistory.create({
        data: {
          userId: created.id,
          phone,
          ...(age != null ? { age } : {}),
          ...(bloodGroup ? { bloodGroup } : {}),
        },
      });

      await syncPatientPhoneIdentity(created.id, phone, tx);
      return created;
    });

    await logPatientActivity({
      userId: user.id,
      type: "patient_registered_via_phone",
      label: "Registered via phone",
      detail: `Account created from AI receptionist call (${phone})`,
    }).catch(() => undefined);

    return user;
  } catch (error) {
    if (isUniqueConflict(error)) {
      const raced = await findPatientByPhone(phone);
      if (raced) {
        await applyVoicePatientDemographics(raced.id, phone, demographics);
        return raced;
      }
    }
    throw error;
  }
}

export async function findOrCreatePatientForVoice(input: {
  phone: string;
  fullName?: string;
  email?: string;
  allowCreate: boolean;
  ageOrDob?: string | null;
  bloodGroup?: string | null;
}): Promise<User | null> {
  const phone = normalizePhone(input.phone);
  if (!isValidPatientPhone(phone)) return null;

  const demographics = {
    ageOrDob: input.ageOrDob,
    bloodGroup: input.bloodGroup,
  };

  const existing = await findPatientByPhone(phone);
  if (existing) {
    const name = resolvedPatientName(input.fullName, "");
    const data: { fullName?: string; phone?: string } = {};
    if (name && name.toLowerCase() !== existing.fullName.trim().toLowerCase()) {
      data.fullName = name;
    }
    if (!existing.phone?.trim() || normalizePhone(existing.phone) !== phone) {
      data.phone = phone;
    }
    const updated =
      Object.keys(data).length > 0
        ? await prisma.user.update({ where: { id: existing.id }, data })
        : existing;
    await syncPatientPhoneIdentity(updated.id, phone).catch(() => undefined);
    await applyVoicePatientDemographics(updated.id, phone, demographics);
    return updated;
  }

  if (!input.allowCreate) return null;

  const name = resolvedPatientName(input.fullName, FALLBACK_PATIENT_NAME);
  return registerPatientFromPhone({
    fullName: name,
    phone,
    email: input.email,
    ageOrDob: input.ageOrDob,
    bloodGroup: input.bloodGroup,
  });
}
