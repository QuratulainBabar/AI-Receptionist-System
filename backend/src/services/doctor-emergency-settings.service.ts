import { Role } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import { ensureDoctorProfileForUser } from "./doctor-profile.service.js";
import { listTeamMembersForDoctor } from "./clinic-team.service.js";
import { STAFF_ROLE_OPTIONS } from "./clinic-team.permissions.js";

export type EmergencyCountry = {
  code: string;
  name: string;
  defaultNumber: string;
};

export type EmergencySettings = {
  countryCode: string;
  countryName: string;
  emergencyNumber: string;
  alertRecipientUserId: string;
};

export type EmergencyAlertRecipientOption = {
  userId: string;
  fullName: string;
  roleLabel: string;
  kind: "doctor" | "team";
  phone: string;
  email: string;
};

export type EmergencySettingsPayload = {
  settings: EmergencySettings;
  countries: EmergencyCountry[];
  recipients: EmergencyAlertRecipientOption[];
};

export const EMERGENCY_COUNTRIES: EmergencyCountry[] = [
  { code: "US", name: "United States", defaultNumber: "911" },
  { code: "CA", name: "Canada", defaultNumber: "911" },
  { code: "GB", name: "United Kingdom", defaultNumber: "999" },
  { code: "AU", name: "Australia", defaultNumber: "000" },
  { code: "NZ", name: "New Zealand", defaultNumber: "111" },
  { code: "IE", name: "Ireland", defaultNumber: "112" },
  { code: "IN", name: "India", defaultNumber: "112" },
  { code: "PK", name: "Pakistan", defaultNumber: "15" },
  { code: "AE", name: "United Arab Emirates", defaultNumber: "999" },
  { code: "SA", name: "Saudi Arabia", defaultNumber: "911" },
  { code: "DE", name: "Germany", defaultNumber: "112" },
  { code: "FR", name: "France", defaultNumber: "112" },
  { code: "ES", name: "Spain", defaultNumber: "112" },
  { code: "IT", name: "Italy", defaultNumber: "112" },
  { code: "NL", name: "Netherlands", defaultNumber: "112" },
  { code: "SE", name: "Sweden", defaultNumber: "112" },
  { code: "NO", name: "Norway", defaultNumber: "112" },
  { code: "DK", name: "Denmark", defaultNumber: "112" },
  { code: "FI", name: "Finland", defaultNumber: "112" },
  { code: "CH", name: "Switzerland", defaultNumber: "112" },
  { code: "AT", name: "Austria", defaultNumber: "112" },
  { code: "BE", name: "Belgium", defaultNumber: "112" },
  { code: "PT", name: "Portugal", defaultNumber: "112" },
  { code: "PL", name: "Poland", defaultNumber: "112" },
  { code: "JP", name: "Japan", defaultNumber: "119" },
  { code: "KR", name: "South Korea", defaultNumber: "119" },
  { code: "SG", name: "Singapore", defaultNumber: "999" },
  { code: "MY", name: "Malaysia", defaultNumber: "999" },
  { code: "PH", name: "Philippines", defaultNumber: "911" },
  { code: "MX", name: "Mexico", defaultNumber: "911" },
  { code: "BR", name: "Brazil", defaultNumber: "192" },
  { code: "ZA", name: "South Africa", defaultNumber: "10111" },
];

const DEFAULT_COUNTRY = EMERGENCY_COUNTRIES[0]!;

function findCountry(code: string) {
  const normalized = code.trim().toUpperCase();
  return EMERGENCY_COUNTRIES.find((country) => country.code === normalized) ?? DEFAULT_COUNTRY;
}

function normalizeEmergencyNumber(value: string) {
  return value.trim().replace(/[^\d*#]/g, "");
}

async function readStoredSettings(doctorUserId: string) {
  const rows = await prisma.$queryRaw<
    {
      emergencyCountryCode: string;
      emergencyNumber: string;
      emergencyAlertRecipientUserId: string;
    }[]
  >`
    SELECT
      "emergencyCountryCode",
      "emergencyNumber",
      "emergencyAlertRecipientUserId"
    FROM "doctor_profiles"
    WHERE "userId" = ${doctorUserId}
    LIMIT 1
  `;
  return rows[0] ?? null;
}

async function buildRecipients(doctorUserId: string): Promise<EmergencyAlertRecipientOption[]> {
  const doctor = await prisma.user.findUnique({
    where: { id: doctorUserId },
    include: { doctorProfile: true },
  });
  if (!doctor || doctor.role !== Role.DOCTOR) {
    throw new AppError(403, "Only an active clinic doctor can manage emergency settings.");
  }

  const recipients: EmergencyAlertRecipientOption[] = [
    {
      userId: doctor.id,
      fullName: doctor.fullName,
      roleLabel: "Clinic doctor",
      kind: "doctor",
      phone: doctor.doctorProfile?.phone || doctor.phone || "",
      email: doctor.email,
    },
  ];

  const members = await listTeamMembersForDoctor(doctorUserId, { status: "active" });
  if (members.length) {
    const memberUsers = await prisma.user.findMany({
      where: {
        id: { in: members.map((member) => member.userId) },
        isActive: true,
      },
      select: { id: true, fullName: true, email: true, phone: true },
    });
    const byId = new Map(memberUsers.map((user) => [user.id, user]));
    for (const member of members) {
      const user = byId.get(member.userId);
      if (!user) continue;
      recipients.push({
        userId: user.id,
        fullName: user.fullName,
        roleLabel:
          member.staffRoleLabel ||
          STAFF_ROLE_OPTIONS.find((role) => role.id === member.staffRole)?.label ||
          "Team member",
        kind: "team",
        phone: user.phone || "",
        email: user.email,
      });
    }
  }

  return recipients;
}

function toPublicSettings(
  stored: {
    emergencyCountryCode: string;
    emergencyNumber: string;
    emergencyAlertRecipientUserId: string;
  } | null,
  doctorUserId: string,
  recipients: EmergencyAlertRecipientOption[],
): EmergencySettings {
  const country = findCountry(stored?.emergencyCountryCode || DEFAULT_COUNTRY.code);
  const number =
    normalizeEmergencyNumber(stored?.emergencyNumber || "") || country.defaultNumber;
  const requestedRecipient = (stored?.emergencyAlertRecipientUserId || "").trim() || doctorUserId;
  const recipientExists = recipients.some((row) => row.userId === requestedRecipient);

  return {
    countryCode: country.code,
    countryName: country.name,
    emergencyNumber: number,
    alertRecipientUserId: recipientExists ? requestedRecipient : doctorUserId,
  };
}

export async function getDoctorEmergencySettings(
  doctorUserId: string,
): Promise<EmergencySettingsPayload> {
  await ensureDoctorProfileForUser(doctorUserId);
  const [stored, recipients] = await Promise.all([
    readStoredSettings(doctorUserId),
    buildRecipients(doctorUserId),
  ]);

  return {
    settings: toPublicSettings(stored, doctorUserId, recipients),
    countries: EMERGENCY_COUNTRIES,
    recipients,
  };
}

export async function updateDoctorEmergencySettings(
  doctorUserId: string,
  input: {
    countryCode: string;
    emergencyNumber: string;
    alertRecipientUserId: string;
  },
): Promise<EmergencySettingsPayload> {
  await ensureDoctorProfileForUser(doctorUserId);

  const country = findCountry(input.countryCode);
  const emergencyNumber = normalizeEmergencyNumber(input.emergencyNumber);
  if (!emergencyNumber) {
    throw new AppError(400, "Enter a valid emergency number.");
  }
  if (emergencyNumber.length > 20) {
    throw new AppError(400, "Emergency number is too long.");
  }

  const recipients = await buildRecipients(doctorUserId);
  const alertRecipientUserId = String(input.alertRecipientUserId || "").trim() || doctorUserId;
  if (!recipients.some((row) => row.userId === alertRecipientUserId)) {
    throw new AppError(400, "Select a clinic doctor or an active team member as the alert recipient.");
  }

  await prisma.$executeRawUnsafe(
    `UPDATE "doctor_profiles"
     SET
       "emergencyCountryCode" = $1,
       "emergencyNumber" = $2,
       "emergencyAlertRecipientUserId" = $3,
       "updatedAt" = CURRENT_TIMESTAMP
     WHERE "userId" = $4`,
    country.code,
    emergencyNumber,
    alertRecipientUserId,
    doctorUserId,
  );

  return getDoctorEmergencySettings(doctorUserId);
}

/**
 * Resolve the clinic emergency configuration for notifications / handling.
 * Safe to call from other backend services.
 */
export async function resolveClinicEmergencySettings(doctorUserId: string) {
  const payload = await getDoctorEmergencySettings(doctorUserId);
  const recipient =
    payload.recipients.find((row) => row.userId === payload.settings.alertRecipientUserId) ||
    payload.recipients.find((row) => row.kind === "doctor") ||
    null;

  return {
    ...payload.settings,
    recipient,
  };
}
