import crypto from "node:crypto";
import { Role, type Appointment, type AppointmentMode, type AppointmentStatus, type Prisma, type User } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import { digitsOnly, isValidPatientPhone, normalizePhone, phonesMatch } from "../utils/phone.js";
import { parseAvailabilityConfig } from "../utils/doctor-profile.js";
import {
  findPatientIdsByPhone,
  findPatientByPhone,
  syncPatientPhoneIdentity,
} from "./patient-phone.service.js";
import { createMessagesForAppointment } from "./messages.service.js";
import { cancelPendingReminders, scheduleAppointmentReminders } from "./appointment-reminders.service.js";
import {
  civilDateKey,
  clinicTimeZoneLabel,
  formatClinicDate,
  formatClinicDateTime,
  formatClinicInput,
  formatClinicTime,
} from "../utils/clinic-time.js";
import { sendPatientReminderSms } from "./synthflow.client.js";
import { isDoctorSmsEnabled } from "./doctor-sms-preferences.service.js";
import { recordAppointmentStatus } from "./patient-chart.service.js";
import { logAppointmentBooked, logPatientActivity } from "./activity.service.js";
import { generateUniqueReference, hashPassword } from "./auth.helpers.js";
import {
  syncDoctorAppointmentInvoices,
  toPublicAppointmentInvoice,
  type PublicAppointmentInvoice,
} from "./appointment-invoices.service.js";
import {
  logAppointmentBookedForDoctor,
  logAppointmentCancelledForDoctor,
  logAppointmentRescheduledForDoctor,
} from "./notifications.service.js";
import { sendEmail } from "./mailer.service.js";
import {
  resolvedAppointmentReason,
  resolvedPatientName,
} from "./synthflow-fields.service.js";

/** Only these statuses can block a new booking. COMPLETED / CANCELLED never block. */
const ACTIVE_BOOKING_STATUSES: AppointmentStatus[] = ["PENDING", "CONFIRMED"];

/** A voice hold is not a booking until the caller submits the correct OTP. */
export const excludeUnconfirmedVoiceHold: Prisma.AppointmentWhereInput = {
  NOT: {
    status: "PENDING",
    source: "AI_AGENT",
    otps: { some: { usedAt: null } },
  },
};

/** True while the visit window is still upcoming or in progress. */
function appointmentWindowOpen(row: { startsAt: Date; durationMinutes: number }) {
  return row.startsAt.getTime() + Math.max(1, row.durationMinutes) * 60_000 > Date.now();
}

export type PublicAppointmentRecordRequest = {
  status: string;
  smsSent: boolean;
  smsError: string;
  expiresAt: string;
  createdAt: string;
  recordsCount: number;
};

export type PublicAppointment = {
  id: string;
  reference: string;
  doctorId: string;
  doctorName: string;
  speciality: string;
  patientId: string;
  patientName: string;
  date: string;
  time: string;
  /** Clinic-timezone civil date `YYYY-MM-DD` for filtering (never browser-local). */
  dateKey: string;
  duration: string;
  mode: "In clinic" | "Video call";
  reason: string;
  status: "confirmed" | "pending" | "completed" | "cancelled";
  source: "ai_agent" | "manual";
  notes: string;
  clinic: string;
  fee: string;
  startsAt: string;
  createdAt: string;
  followUpOfId: string | null;
  followUpOfReference: string | null;
  isFollowUp: boolean;
  recordRequest: PublicAppointmentRecordRequest | null;
  invoice: PublicAppointmentInvoice | null;
};

type AppointmentWithPeople = Appointment & {
  patient: User;
  doctorUser: User;
  followUpOf?: { id: string; reference: string } | null;
  recordRequest?: {
    status: string;
    smsSent: boolean;
    smsError: string;
    expiresAt: Date;
    createdAt: Date;
    _count?: { records: number };
  } | null;
  invoice?: {
    status: import("@prisma/client").AppointmentInvoiceStatus;
    amountCents: number;
    currency: string;
    hostedInvoiceUrl: string;
    phone: string;
    smsError: string;
    sentAt: Date | null;
    paidAt: Date | null;
  } | null;
};

const STATUS_MAP: Record<PublicAppointment["status"], AppointmentStatus> = {
  confirmed: "CONFIRMED",
  pending: "PENDING",
  completed: "COMPLETED",
  cancelled: "CANCELLED",
};

const ALLOWED_STATUS_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  PENDING: ["CONFIRMED", "COMPLETED", "CANCELLED"],
  CONFIRMED: ["PENDING", "COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

function toPublicStatus(status: AppointmentStatus): PublicAppointment["status"] {
  switch (status) {
    case "PENDING":
      return "pending";
    case "COMPLETED":
      return "completed";
    case "CANCELLED":
      return "cancelled";
    default:
      return "confirmed";
  }
}

function toPublicMode(mode: AppointmentMode): PublicAppointment["mode"] {
  return mode === "VIDEO_CALL" ? "Video call" : "In clinic";
}

function formatDateLabel(date: Date) {
  return formatClinicDate(date);
}

function formatTimeLabel(date: Date) {
  return formatClinicTime(date);
}

export type ActiveAppointmentForMobile = {
  id: string;
  reference: string;
  status: PublicAppointment["status"];
  doctorName: string;
  date: string;
  time: string;
  patientId: string;
  spokenSummary: string;
  blockMessage: string;
};

/**
 * Find a Pending/Confirmed appointment for this mobile (and optional patient id).
 * COMPLETED and CANCELLED never block. Past visit windows (start + duration elapsed)
 * also do not block, even if status was left PENDING/CONFIRMED.
 */
export async function findActiveAppointmentForMobile(input: {
  phone?: string;
  patientId?: string;
  /** When false, an in-progress OTP hold also blocks a new booking (patient portal). */
  ignoreOpenOtpHolds?: boolean;
}): Promise<ActiveAppointmentForMobile | null> {
  const patientIds = new Set<string>();
  if (input.patientId) patientIds.add(input.patientId);

  let phone = normalizePhone(input.phone || "");
  if (!phone && input.patientId) {
    const history = await prisma.patientMedicalHistory.findUnique({
      where: { userId: input.patientId },
      select: { phone: true },
    });
    phone = normalizePhone(history?.phone || "");
  }

  if (phone) {
    for (const id of await findPatientIdsByPhone(phone)) {
      patientIds.add(id);
    }
  }

  if (patientIds.size === 0 && !phone) return null;

  await releaseExpiredOtpHolds();

  // Active = PENDING or CONFIRMED only. Completed/Cancelled are never queried.
  // When ignoreOpenOtpHolds is true (voice), skip in-progress OTP holds
  // (PENDING with an unused OTP) so the current caller can finish verification.
  const statusFilter: Prisma.AppointmentWhereInput =
    input.ignoreOpenOtpHolds === false
      ? { status: { in: ACTIVE_BOOKING_STATUSES } }
      : {
          status: { in: ACTIVE_BOOKING_STATUSES },
          ...excludeUnconfirmedVoiceHold,
        };

  type ActiveRow = {
    id: string;
    reference: string;
    status: AppointmentStatus;
    startsAt: Date;
    durationMinutes: number;
    patientId: string;
    bookingPhone: string;
    doctorUser: { fullName: string };
  };

  const candidates: ActiveRow[] = [];

  if (patientIds.size > 0) {
    const byPatient = await prisma.appointment.findMany({
      where: {
        AND: [{ patientId: { in: [...patientIds] } }, statusFilter],
      },
      include: { doctorUser: true },
      orderBy: { startsAt: "asc" },
      take: 50,
    });
    candidates.push(...byPatient);
  }

  // Also match by bookingPhone — voice bookings may not share medical-history phone yet.
  if (phone) {
    const byBookingPhone = await prisma.appointment.findMany({
      where: {
        AND: [{ bookingPhone: { not: "" } }, statusFilter],
      },
      include: { doctorUser: true },
      orderBy: { startsAt: "asc" },
      take: 200,
    });
    for (const row of byBookingPhone) {
      if (!phonesMatch(row.bookingPhone, phone)) continue;
      if (candidates.some((c) => c.id === row.id)) continue;
      candidates.push(row);
    }
  }

  const active = candidates
    .filter((row) => appointmentWindowOpen(row))
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0];

  if (!active) {
    if (candidates.length > 0) {
      console.log(
        `[appointments] Ignoring ${candidates.length} past PENDING/CONFIRMED visit(s) for phone=${phone || "(none)"} — window ended, not blocking.`,
      );
    }
    return null;
  }

  const status = toPublicStatus(active.status);
  const date = formatDateLabel(active.startsAt);
  const time = formatTimeLabel(active.startsAt);
  const spokenSummary = `${active.reference}, ${status}, with ${active.doctorUser.fullName} on ${date} at ${time}`;
  return {
    id: active.id,
    reference: active.reference,
    status,
    doctorName: active.doctorUser.fullName,
    date,
    time,
    patientId: active.patientId,
    spokenSummary,
    blockMessage:
      "It looks like you already have an active appointment associated with this number. Please complete your existing appointment before booking another one.",
  };
}

/**
 * One active appointment per mobile: PENDING/CONFIRMED block new bookings;
 * COMPLETED/CANCELLED do not.
 */
async function assertNoActiveAppointmentForMobile(
  patientId: string,
  phoneHint?: string,
  options?: { ignoreOpenOtpHolds?: boolean },
) {
  const active = await findActiveAppointmentForMobile({
    patientId,
    phone: phoneHint,
    ignoreOpenOtpHolds: options?.ignoreOpenOtpHolds,
  });
  if (!active) return;
  throw new AppError(409, active.blockMessage);
}

function toPublicRecordRequest(
  row: AppointmentWithPeople["recordRequest"],
): PublicAppointmentRecordRequest | null {
  if (!row) return null;
  const recordsCount = row._count?.records ?? 0;
  const expired = row.expiresAt.getTime() < Date.now();
  const status = recordsCount > 0 ? "uploaded" : expired ? "expired" : row.status;
  return {
    status,
    smsSent: row.smsSent,
    smsError: row.smsError,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    recordsCount,
  };
}

function toPublicAppointment(row: AppointmentWithPeople): PublicAppointment {
  return {
    id: row.id,
    reference: row.reference,
    doctorId: row.doctorUserId,
    doctorName: row.doctorUser.fullName,
    speciality: row.specialtyName,
    patientId: row.patientId,
    patientName: resolvedPatientName(row.patient.fullName),
    date: formatDateLabel(row.startsAt),
    time: formatTimeLabel(row.startsAt),
    dateKey: civilDateKey(row.startsAt),
    duration: `${row.durationMinutes} min`,
    mode: toPublicMode(row.mode),
    reason: resolvedAppointmentReason(row.reason),
    status: toPublicStatus(row.status),
    source: row.source === "MANUAL" ? "manual" : "ai_agent",
    notes: row.notes,
    clinic: row.clinic,
    fee: row.fee,
    startsAt: row.startsAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    followUpOfId: row.followUpOfId ?? null,
    followUpOfReference: row.followUpOf?.reference ?? null,
    isFollowUp: Boolean(row.followUpOfId),
    recordRequest: toPublicRecordRequest(row.recordRequest),
    invoice: toPublicAppointmentInvoice(row.invoice ?? null),
  };
}

const appointmentInclude = {
  patient: true,
  doctorUser: true,
  followUpOf: { select: { id: true, reference: true } },
  recordRequest: { include: { _count: { select: { records: true } } } },
  invoice: {
    select: {
      status: true,
      amountCents: true,
      currency: true,
      hostedInvoiceUrl: true,
      phone: true,
      smsError: true,
      sentAt: true,
      paidAt: true,
    },
  },
} as const;

async function generateAppointmentReference(
  client: Pick<typeof prisma, "appointment"> = prisma,
) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const reference = `APT-${Math.floor(1000 + Math.random() * 9000)}`;
    const existing = await client.appointment.findUnique({ where: { reference } });
    if (!existing) return reference;
  }
  throw new AppError(500, "Could not generate an appointment reference");
}

async function bookingPhoneForPatient(patientId: string, explicit?: string) {
  const direct = normalizePhone(explicit || "");
  if (direct) return direct;
  const history = await prisma.patientMedicalHistory.findUnique({
    where: { userId: patientId },
    select: { phone: true },
  });
  return normalizePhone(history?.phone || "");
}

export type ManualAppointmentPatient = {
  fullName: string;
  phone: string;
  email?: string;
  /** Required for clinic manual bookings; stored on PatientMedicalHistory.age. */
  age: number;
  /** Required for clinic manual bookings; stored on PatientMedicalHistory.bloodGroup. */
  bloodGroup: string;
};

const MANUAL_BLOOD_GROUPS = new Set(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]);

function normalizeManualBloodGroup(value: string) {
  const bloodGroup = value.trim().toUpperCase();
  if (!MANUAL_BLOOD_GROUPS.has(bloodGroup)) {
    throw new AppError(400, "Select a blood group");
  }
  return bloodGroup;
}

function normalizeManualAge(age: number) {
  if (!Number.isFinite(age) || age < 1 || age > 130) {
    throw new AppError(400, "Enter a valid age between 1 and 130");
  }
  return Math.round(age);
}

async function resolveManualPatient(
  tx: Prisma.TransactionClient,
  input: ManualAppointmentPatient,
  passwordHash: string,
) {
  const phone = normalizePhone(input.phone);
  if (!isValidPatientPhone(phone)) {
    throw new AppError(400, "Enter a valid phone number with at least 10 digits");
  }
  const fullName = resolvedPatientName(input.fullName.trim().replace(/\s+/g, " "), "");
  if (!fullName) {
    throw new AppError(400, "Patient name is required");
  }
  const age = normalizeManualAge(input.age);
  const bloodGroup = normalizeManualBloodGroup(input.bloodGroup);
  const email = input.email?.trim().toLowerCase() || "";
  const existing = await findPatientByPhone(phone, tx, { includeInactive: true });

  if (existing) {
    if (!existing.isActive) {
      throw new AppError(403, "This phone number belongs to an inactive patient account");
    }
    if (email) {
      const taken = await tx.user.findUnique({ where: { email } });
      if (taken && taken.id !== existing.id) {
        throw new AppError(409, "An account with this email already exists");
      }
    }

    const patient = await tx.user.update({
      where: { id: existing.id },
      data: {
        fullName,
        phone,
        ...(email ? { email } : {}),
      },
    });
    await tx.patientMedicalHistory.upsert({
      where: { userId: patient.id },
      create: { userId: patient.id, phone, age, bloodGroup },
      update: { phone, age, bloodGroup },
    });
    await syncPatientPhoneIdentity(patient.id, phone, tx);
    return { patient, created: false };
  }

  let patientEmail = email;
  if (patientEmail) {
    const taken = await tx.user.findUnique({ where: { email: patientEmail } });
    if (taken) throw new AppError(409, "An account with this email already exists");
  } else {
    const suffix = crypto.randomBytes(4).toString("hex");
    patientEmail = `manual.${digitsOnly(phone)}.${suffix}@patients.receptionist.local`;
  }

  const reference = await generateUniqueReference(Role.PATIENT);
  const patient = await tx.user.create({
    data: {
      email: patientEmail,
      fullName,
      phone,
      passwordHash,
      role: Role.PATIENT,
      reference,
      isActive: true,
    },
  });
  await tx.patientMedicalHistory.create({
    data: { userId: patient.id, phone, age, bloodGroup },
  });
  await syncPatientPhoneIdentity(patient.id, phone, tx);
  return { patient, created: true };
}

export async function createAppointment(input: {
  patientId?: string;
  /** Doctor-entered patient details for a manual booking. */
  manualPatient?: ManualAppointmentPatient;
  manualStatus?: "CONFIRMED" | "PENDING";
  notes?: string;
  doctorId: string;
  slotId: string;
  reason?: string;
  /** Optional mobile used for the one-active-appointment rule (voice / Synthflow). */
  phone?: string;
  /** Voice booking: claim the slot but stay pending until the OTP is verified. */
  holdForOtp?: boolean;
}) {
  if (Boolean(input.patientId) === Boolean(input.manualPatient)) {
    throw new AppError(400, "Provide either an existing patient or manual patient details");
  }
  if (input.manualPatient && input.holdForOtp) {
    throw new AppError(400, "Manual appointments do not use voice verification holds");
  }

  const patient = input.patientId
    ? await prisma.user.findUnique({ where: { id: input.patientId } })
    : null;
  if (input.patientId && (!patient || patient.role !== "PATIENT" || !patient.isActive)) {
    throw new AppError(403, "Only active patients can book appointments");
  }

  if (patient) {
    await assertNoActiveAppointmentForMobile(patient.id, input.phone, {
      ignoreOpenOtpHolds: Boolean(input.holdForOtp),
    });
  } else if (input.manualPatient) {
    // Match AI / patient portal: one PENDING/CONFIRMED visit per mobile.
    const manualPhone = normalizePhone(input.manualPatient.phone);
    const existingByPhone = await findPatientByPhone(manualPhone);
    const active = await findActiveAppointmentForMobile({
      patientId: existingByPhone?.id,
      phone: manualPhone,
    });
    if (active) throw new AppError(409, active.blockMessage);
  }

  const bookingPhone = patient
    ? await bookingPhoneForPatient(patient.id, input.phone)
    : normalizePhone(input.manualPatient?.phone);
  const manualPasswordHash = input.manualPatient
    ? await hashPassword(crypto.randomBytes(16).toString("hex"))
    : "";

  const profile = await prisma.doctorProfile.findUnique({
    where: { userId: input.doctorId },
    include: {
      user: true,
      specialty: true,
    },
  });

  if (!profile || !profile.user.isActive || profile.user.role !== "DOCTOR") {
    throw new AppError(404, "Doctor not found");
  }

  const result = await prisma.$transaction(async (tx) => {
    const slot = await tx.availabilitySlot.findUnique({
      where: { id: input.slotId },
    });

    if (!slot || slot.doctorId !== profile.id) {
      throw new AppError(404, "Time slot not found for this doctor");
    }
    if (slot.startsAt.getTime() <= Date.now()) {
      throw new AppError(400, "This time slot has already passed");
    }

    // Cancelled visits release their time in the existing management flow.
    await tx.appointment.updateMany({
      where: { slotId: slot.id, status: "CANCELLED" },
      data: { slotId: null },
    });

    let claimed = await tx.availabilitySlot.updateMany({
      where: { id: slot.id, isBooked: false, appointment: null },
      data: { isBooked: true },
    });
    if (claimed.count === 0 && input.holdForOtp) {
      // Clear a leftover AI OTP hold occupying this slot, then claim again.
      const held = await tx.appointment.findFirst({
        where: { slotId: slot.id, status: "PENDING", source: "AI_AGENT" },
        select: { id: true },
      });
      if (held) {
        await tx.appointment.delete({ where: { id: held.id } });
        await tx.availabilitySlot.update({ where: { id: slot.id }, data: { isBooked: false } });
        claimed = await tx.availabilitySlot.updateMany({
          where: { id: slot.id, isBooked: false, appointment: null },
          data: { isBooked: true },
        });
      }
    }
    if (claimed.count === 0) {
      throw new AppError(409, "This time slot is no longer available");
    }

    const manual = input.manualPatient
      ? await resolveManualPatient(tx, input.manualPatient, manualPasswordHash)
      : null;
    const bookingPatient = manual?.patient ?? patient;
    if (!bookingPatient) {
      throw new AppError(400, "A patient is required to book this appointment");
    }

    const reference = await generateAppointmentReference(tx);
    const appointment = await tx.appointment.create({
      data: {
        reference,
        patientId: bookingPatient.id,
        doctorUserId: profile.userId,
        slotId: slot.id,
        startsAt: slot.startsAt,
        durationMinutes: parseAvailabilityConfig(profile.weeklyHours).slotDurationMinutes,
        mode: "IN_CLINIC",
        reason: resolvedAppointmentReason(input.reason, ""),
        fee: profile.fee,
        clinic: profile.clinic,
        specialtyName: profile.specialty.name,
        status: input.manualStatus ?? (input.holdForOtp ? "PENDING" : "CONFIRMED"),
        source: input.manualPatient ? "MANUAL" : "AI_AGENT",
        notes: input.manualPatient ? input.notes?.trim() || "" : "",
        bookingPhone,
      },
      include: appointmentInclude,
    });
    return { appointment, patientCreated: manual?.created ?? false };
  });
  const { appointment, patientCreated } = result;

  // Do not write an initial "" → status snapshot. Those use createdAt and showed up
  // on the Medical Timeline as a second calendar day next to the visit slot.

  if (!input.holdForOtp) {
    if (appointment.status === "CONFIRMED") {
      await createMessagesForAppointment(appointment);
    }
    await logAppointmentBooked(appointment);
    await logAppointmentBookedForDoctor(appointment);
    if (patientCreated) {
      await logPatientActivity({
        userId: appointment.patientId,
        type: "patient_registered_by_doctor",
        label: "Added by doctor",
        detail: `Patient profile created during manual booking ${appointment.reference}`,
        relatedId: appointment.id,
      });
    }
  }
  // Voice OTP holds do not notify the doctor until verification confirms the visit.

  return toPublicAppointment(appointment);
}

export async function confirmHeldAppointment(appointmentId: string) {
  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.appointment.findUnique({ where: { id: appointmentId } });
    if (!existing || existing.status !== "PENDING" || existing.source !== "AI_AGENT") {
      throw new AppError(409, "This appointment is not waiting for a verification code.");
    }
    return tx.appointment.update({
      where: { id: appointmentId },
      data: { status: "CONFIRMED" },
      include: appointmentInclude,
    });
  });

  await recordAppointmentStatus({
    appointmentId: updated.id,
    patientId: updated.patientId,
    doctorUserId: updated.doctorUserId,
    fromStatus: "PENDING",
    toStatus: "CONFIRMED",
  });
  await createMessagesForAppointment(updated);
  await logAppointmentBooked(updated);
  await logAppointmentBookedForDoctor(updated);
  return toPublicAppointment(updated);
}

export async function cancelOtpHold(appointmentId: string) {
  const existing = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!existing || existing.status !== "PENDING" || existing.source !== "AI_AGENT") return;

  await prisma.$transaction(async (tx) => {
    if (existing.slotId) {
      await tx.availabilitySlot.update({
        where: { id: existing.slotId },
        data: { isBooked: false },
      });
    }
    // Remove the unconfirmed hold so this slot can be booked again.
    await tx.appointment.delete({ where: { id: appointmentId } });
  });
}

/** Detach CANCELLED appointments still holding this slotId so a new book can succeed. */
export async function detachCancelledFromSlot(slotId: string) {
  await prisma.appointment.updateMany({
    where: { slotId, status: "CANCELLED" },
    data: { slotId: null },
  });
}

/** Drop pending voice holds whose code has expired so the slot can be booked again. */
export async function releaseExpiredOtpHolds() {
  const stale = await prisma.appointmentOtp.findMany({
    where: {
      usedAt: null,
      expiresAt: { lt: new Date() },
      appointment: { status: "PENDING", source: "AI_AGENT" },
    },
    select: { id: true, appointmentId: true },
  });

  for (const row of stale) {
    await prisma.appointmentOtp.update({
      where: { id: row.id },
      data: { usedAt: new Date() },
    });
    await cancelOtpHold(row.appointmentId);
  }

  // Free PENDING holds with no OTP rows or only expired codes (keeps in-flight verifies safe).
  const stuck = await prisma.appointment.findMany({
    where: { status: "PENDING", source: "AI_AGENT" },
    select: {
      id: true,
      otps: { orderBy: { createdAt: "desc" }, take: 1, select: { expiresAt: true } },
    },
  });
  const now = Date.now();
  for (const row of stuck) {
    const latest = row.otps[0];
    if (!latest || latest.expiresAt.getTime() <= now) {
      await cancelOtpHold(row.id);
    }
  }
}

/** Release a PENDING OTP hold on a specific slot (if any) so it can be rebooked. */
export async function releaseOtpHoldOnSlot(slotId: string) {
  const held = await prisma.appointment.findFirst({
    where: { slotId, status: "PENDING", source: "AI_AGENT" },
    select: { id: true },
  });
  if (held) {
    await cancelOtpHold(held.id);
    return;
  }
  // Orphaned row: appointment still owns slotId but slot.isBooked was cleared.
  const orphan = await prisma.appointment.findFirst({
    where: { slotId, source: "AI_AGENT" },
    select: { id: true, status: true },
  });
  if (orphan?.status === "PENDING") {
    await prisma.appointment.delete({ where: { id: orphan.id } }).catch(() => undefined);
  }
}

export async function getPublicAppointmentById(appointmentId: string) {
  const row = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: appointmentInclude,
  });
  if (!row) return null;
  return toPublicAppointment(row);
}

export async function getAppointmentForPatient(appointmentId: string, patientId: string) {
  const row = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: appointmentInclude,
  });

  if (!row || row.patientId !== patientId) {
    throw new AppError(404, "Appointment not found");
  }

  return toPublicAppointment(row);
}

export async function listAppointmentsForPatient(patientId: string) {
  const rows = await prisma.appointment.findMany({
    where: { AND: [{ patientId }, excludeUnconfirmedVoiceHold] },
    include: appointmentInclude,
    orderBy: { startsAt: "asc" },
  });

  return rows.map(toPublicAppointment);
}

export async function listAppointmentsForDoctor(doctorUserId: string) {
  const doctor = await prisma.user.findUnique({ where: { id: doctorUserId } });
  if (!doctor || doctor.role !== "DOCTOR" || !doctor.isActive) {
    throw new AppError(403, "Only active doctors can view appointments");
  }

  await syncDoctorAppointmentInvoices(doctorUserId);

  // Include PENDING voice OTP holds so doctors see bookings awaiting verification
  // (and so Notifications / Pending tabs match what the phone agent just created).
  const rows = await prisma.appointment.findMany({
    where: { doctorUserId },
    include: appointmentInclude,
    orderBy: { startsAt: "asc" },
  });

  return rows.map(toPublicAppointment);
}

export async function getAppointmentForDoctor(appointmentId: string, doctorUserId: string) {
  const row = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: appointmentInclude,
  });

  if (!row || row.doctorUserId !== doctorUserId) {
    throw new AppError(404, "Appointment not found");
  }

  return toPublicAppointment(row);
}

async function updateAppointmentStatus(
  appointmentId: string,
  statusInput: PublicAppointment["status"],
  options?: { doctorUserId?: string },
) {
  const nextStatus = STATUS_MAP[statusInput];
  if (!nextStatus) {
    throw new AppError(400, "Invalid appointment status");
  }

  const existing = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: { patient: true },
  });
  if (!existing) {
    throw new AppError(404, "Appointment not found");
  }
  if (options?.doctorUserId && existing.doctorUserId !== options.doctorUserId) {
    throw new AppError(404, "Appointment not found");
  }

  if (existing.status === nextStatus) {
    const current = await prisma.appointment.findUnique({
      where: { id: existing.id },
      include: appointmentInclude,
    });
    return toPublicAppointment(current!);
  }

  const allowed = ALLOWED_STATUS_TRANSITIONS[existing.status] || [];
  if (!allowed.includes(nextStatus)) {
    throw new AppError(
      400,
      `Cannot change status from ${toPublicStatus(existing.status)} to ${statusInput}`,
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    // Cancelled and completed visits must not keep the calendar slot booked.
    if (nextStatus === "CANCELLED" || nextStatus === "COMPLETED") {
      if (existing.slotId) {
        await tx.availabilitySlot.update({
          where: { id: existing.slotId },
          data: { isBooked: false },
        });
      }
      // Detach slotId so a new booking can claim this time (unique constraint).
      return tx.appointment.update({
        where: { id: existing.id },
        data: { status: nextStatus, slotId: null },
        include: appointmentInclude,
      });
    }

    return tx.appointment.update({
      where: { id: existing.id },
      data: { status: nextStatus },
      include: appointmentInclude,
    });
  });

  await recordAppointmentStatus({
    appointmentId: updated.id,
    patientId: updated.patientId,
    doctorUserId: updated.doctorUserId,
    fromStatus: existing.status,
    toStatus: nextStatus,
  });

  if (nextStatus === "CANCELLED") {
    await logAppointmentCancelledForDoctor(updated);
    await cancelPendingReminders(updated.id);
    // Email after DB success — failure must not affect the cancel result.
    await sendAppointmentCancelledEmail(updated);
  } else if (nextStatus === "COMPLETED" || nextStatus === "PENDING") {
    await cancelPendingReminders(updated.id);
  } else if (nextStatus === "CONFIRMED") {
    await createMessagesForAppointment(updated);
    await scheduleAppointmentReminders(updated.id);
  }

  return toPublicAppointment(updated);
}

export async function updateAppointmentStatusForDoctor(
  appointmentId: string,
  doctorUserId: string,
  statusInput: PublicAppointment["status"],
) {
  return updateAppointmentStatus(appointmentId, statusInput, { doctorUserId });
}

export async function updateAppointmentStatusForAdmin(
  appointmentId: string,
  statusInput: PublicAppointment["status"],
) {
  return updateAppointmentStatus(appointmentId, statusInput);
}

/** Patient-owned cancel (soft status change — never deletes the row). */
export async function cancelAppointmentForPatient(appointmentId: string, patientId: string) {
  const existing = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!existing || existing.patientId !== patientId) {
    throw new AppError(404, "Appointment not found");
  }
  return updateAppointmentStatus(appointmentId, "cancelled");
}

/**
 * Upcoming visits a patient can cancel/reschedule by phone after email OTP.
 * Excludes unconfirmed voice OTP holds and past / terminal statuses.
 */
export async function listUpcomingManageableAppointmentsForPatient(patientId: string) {
  const now = new Date();
  const rows = await prisma.appointment.findMany({
    where: {
      AND: [
        { patientId },
        { status: { in: ["PENDING", "CONFIRMED"] } },
        { startsAt: { gt: now } },
        excludeUnconfirmedVoiceHold,
      ],
    },
    include: appointmentInclude,
    orderBy: { startsAt: "asc" },
  });
  return rows.map(toPublicAppointment);
}

async function rescheduleAppointment(
  appointmentId: string,
  slotId: string,
  options?: { doctorUserId?: string },
) {
  const existing = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: { patient: true, doctorUser: true },
  });
  if (!existing) {
    throw new AppError(404, "Appointment not found");
  }
  if (options?.doctorUserId && existing.doctorUserId !== options.doctorUserId) {
    throw new AppError(404, "Appointment not found");
  }
  if (existing.status === "CANCELLED" || existing.status === "COMPLETED") {
    throw new AppError(400, `Cannot reschedule a ${toPublicStatus(existing.status)} appointment`);
  }

  const profile = await prisma.doctorProfile.findUnique({
    where: { userId: existing.doctorUserId },
  });
  if (!profile) {
    throw new AppError(404, "Doctor profile not found");
  }

  const previousStartsAt = existing.startsAt;

  const updated = await prisma.$transaction(async (tx) => {
    const newSlot = await tx.availabilitySlot.findUnique({ where: { id: slotId } });
    if (!newSlot || newSlot.doctorId !== profile.id) {
      throw new AppError(404, "Time slot not found for this doctor");
    }
    if (newSlot.startsAt.getTime() <= Date.now()) {
      throw new AppError(400, "This time slot has already passed");
    }
    if (newSlot.id === existing.slotId) {
      throw new AppError(400, "Choose a different time slot to reschedule");
    }

    const claimed = await tx.availabilitySlot.updateMany({
      where: { id: newSlot.id, isBooked: false },
      data: { isBooked: true },
    });
    if (claimed.count === 0) {
      throw new AppError(409, "This time slot is no longer available");
    }

    if (existing.slotId) {
      await tx.availabilitySlot.update({
        where: { id: existing.slotId },
        data: { isBooked: false },
      });
    }

    return tx.appointment.update({
      where: { id: existing.id },
      data: {
        slotId: newSlot.id,
        startsAt: newSlot.startsAt,
        status: "CONFIRMED",
      },
      include: appointmentInclude,
    });
  });

  await logAppointmentRescheduledForDoctor(updated, previousStartsAt);
  await createMessagesForAppointment(updated);
  await scheduleAppointmentReminders(updated.id);
  // Email after DB success — failure must not affect the reschedule result.
  await sendAppointmentRescheduledEmail(updated, previousStartsAt);

  return toPublicAppointment(updated);
}

export async function rescheduleAppointmentForAdmin(appointmentId: string, slotId: string) {
  return rescheduleAppointment(appointmentId, slotId);
}

export async function rescheduleAppointmentForDoctor(
  appointmentId: string,
  doctorUserId: string,
  slotId: string,
) {
  return rescheduleAppointment(appointmentId, slotId, { doctorUserId });
}

/** Patient-owned reschedule — updates the same appointment row onto a free slot. */
export async function rescheduleAppointmentForPatient(
  appointmentId: string,
  patientId: string,
  slotId: string,
) {
  const existing = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!existing || existing.patientId !== patientId) {
    throw new AppError(404, "Appointment not found");
  }
  return rescheduleAppointment(appointmentId, slotId);
}

/** Permanently remove an appointment and free its calendar slot. */
export async function deleteAppointmentForDoctor(appointmentId: string, doctorUserId: string) {
  const existing = await prisma.appointment.findUnique({
    where: { id: appointmentId },
  });
  if (!existing || existing.doctorUserId !== doctorUserId) {
    throw new AppError(404, "Appointment not found");
  }

  const reference = existing.reference;
  const slotId = existing.slotId;

  await cancelPendingReminders(existing.id);

  await prisma.$transaction(async (tx) => {
    // Detach first — AvailabilitySlot relation uses onDelete: Restrict.
    if (slotId) {
      await tx.appointment.update({
        where: { id: existing.id },
        data: { slotId: null },
      });
      await tx.availabilitySlot.update({
        where: { id: slotId },
        data: { isBooked: false },
      });
    }
    await tx.appointment.delete({ where: { id: existing.id } });
  });

  return { id: appointmentId, reference };
}

export async function listOpenSlotsForDoctorAdmin(doctorUserId: string) {
  const profile = await prisma.doctorProfile.findUnique({
    where: { userId: doctorUserId },
    include: { user: true },
  });
  if (!profile || profile.user.role !== "DOCTOR") {
    throw new AppError(404, "Doctor not found");
  }

  const now = new Date();
  const rows = await prisma.availabilitySlot.findMany({
    where: {
      doctorId: profile.id,
      isBooked: false,
      startsAt: { gt: now },
    },
    orderBy: { startsAt: "asc" },
    take: 200,
  });

  return rows.map((row) => ({
    id: row.id,
    startsAt: row.startsAt.toISOString(),
    date: formatDateLabel(row.startsAt),
    time: formatTimeLabel(row.startsAt),
    isBooked: row.isBooked,
    startsAtLocal: formatClinicInput(row.startsAt),
  }));
}

function toStoredMode(mode: PublicAppointment["mode"] | undefined, fallback: AppointmentMode): AppointmentMode {
  if (mode === "Video call") return "VIDEO_CALL";
  if (mode === "In clinic") return "IN_CLINIC";
  return fallback;
}

function isDeliverablePatientEmail(email: string) {
  const value = email.trim().toLowerCase();
  if (!value || !value.includes("@")) return false;
  if (value.endsWith("@patients.receptionist.local")) return false;
  return true;
}

function formatAppointmentWhen(at: Date) {
  return `${formatClinicDate(at)} at ${formatClinicTime(at)}`;
}

type AppointmentEmailPeople = {
  reference: string;
  clinic: string | null;
  startsAt: Date;
  patient: { fullName: string; email: string };
  doctorUser: { fullName: string };
};

/**
 * Patient cancellation notice. Called once from updateAppointmentStatus after DB commit.
 * Covers voice manage, doctor dashboard, and admin cancel paths. Never throws.
 */
async function sendAppointmentCancelledEmail(appointment: AppointmentEmailPeople): Promise<void> {
  const to = appointment.patient.email?.trim() || "";
  if (!isDeliverablePatientEmail(to)) {
    console.log(
      `[appointments] Cancel email skipped (no deliverable patient email) ref=${appointment.reference}`,
    );
    return;
  }

  const when = formatAppointmentWhen(appointment.startsAt);
  const zone = clinicTimeZoneLabel(appointment.startsAt);
  const clinicName = appointment.clinic?.trim() || "Clinic";
  const patientName = appointment.patient.fullName;
  const doctorName = appointment.doctorUser.fullName;

  const subject = `Appointment cancelled — ${appointment.reference}`;
  const text = [
    `Hello ${patientName},`,
    "",
    "Your appointment has been cancelled.",
    "",
    `Reference: ${appointment.reference}`,
    `Patient: ${patientName}`,
    `Doctor: ${doctorName}`,
    `Clinic: ${clinicName}`,
    `Cancelled date & time: ${when} (${zone})`,
    "",
    "If this was unexpected or you wish to book again, please contact the clinic.",
    "",
    `Thank you,`,
    clinicName,
  ].join("\n");

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a">
      <p>Hello ${escapeHtml(patientName)},</p>
      <p>Your appointment has been <strong>cancelled</strong>.</p>
      <table style="border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Reference</td><td><strong>${escapeHtml(appointment.reference)}</strong></td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Patient</td><td>${escapeHtml(patientName)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Doctor</td><td>${escapeHtml(doctorName)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Clinic</td><td>${escapeHtml(clinicName)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Cancelled date &amp; time</td><td>${escapeHtml(when)} (${escapeHtml(zone)})</td></tr>
      </table>
      <p style="color:#64748b">If this was unexpected or you wish to book again, please contact the clinic.</p>
      <p>Thank you,<br/>${escapeHtml(clinicName)}</p>
    </div>
  `.trim();

  const delivery = await sendEmail({ to, subject, text, html });
  if (delivery.ok) {
    console.log(
      `[appointments] Cancel email sent → ${to} ref=${appointment.reference} id=${delivery.messageId}`,
    );
    return;
  }
  console.warn(
    `[appointments] Cancel email failed → ${to} ref=${appointment.reference}: ${delivery.error}`,
  );
}

/**
 * Patient reschedule notice. Called once from rescheduleAppointment after DB commit.
 * Covers voice manage, doctor dashboard, and admin reschedule paths. Never throws.
 */
async function sendAppointmentRescheduledEmail(
  appointment: AppointmentEmailPeople,
  previousStartsAt: Date,
): Promise<void> {
  const to = appointment.patient.email?.trim() || "";
  if (!isDeliverablePatientEmail(to)) {
    console.log(
      `[appointments] Reschedule email skipped (no deliverable patient email) ref=${appointment.reference}`,
    );
    return;
  }

  const previousWhen = formatAppointmentWhen(previousStartsAt);
  const newWhen = formatAppointmentWhen(appointment.startsAt);
  const previousZone = clinicTimeZoneLabel(previousStartsAt);
  const newZone = clinicTimeZoneLabel(appointment.startsAt);
  const clinicName = appointment.clinic?.trim() || "Clinic";
  const patientName = appointment.patient.fullName;
  const doctorName = appointment.doctorUser.fullName;

  const subject = `Appointment rescheduled — ${appointment.reference}`;
  const text = [
    `Hello ${patientName},`,
    "",
    "Your appointment has been rescheduled.",
    "",
    `Reference: ${appointment.reference}`,
    `Patient: ${patientName}`,
    `Doctor: ${doctorName}`,
    `Clinic: ${clinicName}`,
    `Previous date & time: ${previousWhen} (${previousZone})`,
    `New date & time: ${newWhen} (${newZone})`,
    "",
    "Please arrive (or join) at the new time. Contact the clinic if you need further changes.",
    "",
    `Thank you,`,
    clinicName,
  ].join("\n");

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a">
      <p>Hello ${escapeHtml(patientName)},</p>
      <p>Your appointment has been <strong>rescheduled</strong>.</p>
      <table style="border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Reference</td><td><strong>${escapeHtml(appointment.reference)}</strong></td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Patient</td><td>${escapeHtml(patientName)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Doctor</td><td>${escapeHtml(doctorName)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Clinic</td><td>${escapeHtml(clinicName)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Previous date &amp; time</td><td>${escapeHtml(previousWhen)} (${escapeHtml(previousZone)})</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">New date &amp; time</td><td><strong>${escapeHtml(newWhen)} (${escapeHtml(newZone)})</strong></td></tr>
      </table>
      <p style="color:#64748b">Please arrive (or join) at the new time. Contact the clinic if you need further changes.</p>
      <p>Thank you,<br/>${escapeHtml(clinicName)}</p>
    </div>
  `.trim();

  const delivery = await sendEmail({ to, subject, text, html });
  if (delivery.ok) {
    console.log(
      `[appointments] Reschedule email sent → ${to} ref=${appointment.reference} id=${delivery.messageId}`,
    );
    return;
  }
  console.warn(
    `[appointments] Reschedule email failed → ${to} ref=${appointment.reference}: ${delivery.error}`,
  );
}

/** Send a real SMTP confirmation for a clinic-created (manual) appointment. Never throws. */
export async function sendManualAppointmentConfirmationEmail(appointmentId: string): Promise<{
  attempted: boolean;
  sent: boolean;
  to?: string;
  error?: string;
  skippedReason?: string;
}> {
  const row = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: { patient: true, doctorUser: true },
  });
  if (!row) {
    return { attempted: false, sent: false, skippedReason: "Appointment not found." };
  }

  const to = row.patient.email?.trim() || "";
  if (!isDeliverablePatientEmail(to)) {
    return {
      attempted: false,
      sent: false,
      skippedReason: "No patient email was provided, so a confirmation email was not sent.",
    };
  }

  const when = `${formatClinicDate(row.startsAt)} at ${formatClinicTime(row.startsAt)}`;
  const zone = clinicTimeZoneLabel(row.startsAt);
  const statusLabel =
    row.status === "PENDING" ? "scheduled (pending clinic confirmation)" : "confirmed";
  const subject = `Your appointment is ${row.status === "PENDING" ? "scheduled" : "confirmed"} — ${row.reference}`;
  const text = [
    `Hello ${row.patient.fullName},`,
    "",
    `Your appointment has been ${statusLabel}.`,
    "",
    `Reference: ${row.reference}`,
    `Patient: ${row.patient.fullName}`,
    `Doctor: ${row.doctorUser.fullName}`,
    `Specialty: ${row.specialtyName || "—"}`,
    `Clinic: ${row.clinic || "Clinic"}`,
    `Date & time: ${when} (${zone})`,
    `Reason: ${row.reason?.trim() || "Not specified"}`,
    "",
    "If you need to reschedule, please contact the clinic.",
    "",
    `Thank you,`,
    row.clinic || row.doctorUser.fullName,
  ].join("\n");

  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a">
      <p>Hello ${escapeHtml(row.patient.fullName)},</p>
      <p>Your appointment has been <strong>${escapeHtml(statusLabel)}</strong>.</p>
      <table style="border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Reference</td><td><strong>${escapeHtml(row.reference)}</strong></td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Patient</td><td>${escapeHtml(row.patient.fullName)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Doctor</td><td>${escapeHtml(row.doctorUser.fullName)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Date &amp; time</td><td>${escapeHtml(when)} (${escapeHtml(zone)})</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Reason</td><td>${escapeHtml(row.reason?.trim() || "Not specified")}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Clinic</td><td>${escapeHtml(row.clinic || "Clinic")}</td></tr>
      </table>
      <p style="color:#64748b">If you need to reschedule, please contact the clinic.</p>
      <p>Thank you,<br/>${escapeHtml(row.clinic || row.doctorUser.fullName)}</p>
    </div>
  `.trim();

  const delivery = await sendEmail({ to, subject, text, html });
  if (delivery.ok) {
    console.log(
      `[appointments] Manual confirmation email sent → ${to} ref=${row.reference} id=${delivery.messageId}`,
    );
    return { attempted: true, sent: true, to };
  }

  console.warn(
    `[appointments] Manual confirmation email failed → ${to} ref=${row.reference}: ${delivery.error}`,
  );
  return { attempted: true, sent: false, to, error: delivery.error };
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function sendNextVisitConfirmation(appointment: AppointmentWithPeople) {
  const phone = normalizePhone(appointment.bookingPhone) || (await bookingPhoneForPatient(appointment.patientId));
  if (!phone) {
    return "Next visit saved. No booking mobile was on file, so the confirmation text was not sent.";
  }
  const when = `${formatClinicDateTime(appointment.startsAt)} ${clinicTimeZoneLabel(appointment.startsAt)}`;
  const visitType = appointment.mode === "VIDEO_CALL" ? "Video call" : "In clinic";
  const reason = appointment.reason.trim();
  const confirmationsOn = await isDoctorSmsEnabled(
    appointment.doctorUserId,
    "appointmentConfirmations",
  );
  if (!confirmationsOn) {
    return `Next visit ${appointment.reference} is confirmed. Confirmation texts are turned off in Settings, so no SMS was sent.`;
  }
  const body = `Qubetech: your next visit is confirmed. ${appointment.reference} with ${appointment.doctorUser.fullName} at ${appointment.clinic || "the clinic"} on ${when}. Type: ${visitType}.${reason ? ` Details: ${reason.slice(0, 180)}` : ""}`;
  try {
    await sendPatientReminderSms({ toPhone: phone, body, purpose: "confirmation" });
    return `Next visit ${appointment.reference} is confirmed. A confirmation text was sent to the patient's booking mobile.`;
  } catch (error) {
    console.error(
      "[appointments] Next-visit confirmation SMS failed:",
      error instanceof Error ? error.message : error,
    );
    return `Next visit ${appointment.reference} is saved. The confirmation text could not be delivered.`;
  }
}

export async function createFollowUpAppointmentForDoctor(input: {
  doctorUserId: string;
  parentAppointmentId: string;
  slotId: string;
  reason?: string;
  mode?: PublicAppointment["mode"];
}) {
  const parent = await prisma.appointment.findUnique({
    where: { id: input.parentAppointmentId },
    include: {
      patient: true,
      doctorUser: true,
      followUpOf: { select: { id: true, reference: true } },
    },
  });

  if (!parent || parent.doctorUserId !== input.doctorUserId) {
    throw new AppError(404, "Previous appointment not found");
  }
  if (parent.status === "CANCELLED") {
    throw new AppError(400, "Cannot schedule a follow-up for a cancelled appointment");
  }

  const profile = await prisma.doctorProfile.findUnique({
    where: { userId: input.doctorUserId },
    include: { specialty: true, user: true },
  });
  if (!profile || !profile.user.isActive) {
    throw new AppError(403, "Only active doctors can schedule follow-ups");
  }

  const reason =
    input.reason?.trim() ||
    `Follow-up after ${parent.reference}${parent.reason ? ` — ${parent.reason}` : ""}`;

  const appointment = await prisma.$transaction(async (tx) => {
    const slot = await tx.availabilitySlot.findUnique({ where: { id: input.slotId } });
    if (!slot || slot.doctorId !== profile.id) {
      throw new AppError(404, "Time slot not found for this doctor");
    }
    if (slot.startsAt.getTime() <= Date.now()) {
      throw new AppError(400, "This time slot has already passed");
    }
    if (slot.startsAt.getTime() <= parent.startsAt.getTime()) {
      throw new AppError(400, "Follow-up must be scheduled after the previous appointment");
    }

    const claimed = await tx.availabilitySlot.updateMany({
      where: { id: slot.id, isBooked: false },
      data: { isBooked: true },
    });
    if (claimed.count === 0) {
      throw new AppError(409, "This time slot is no longer available");
    }

    const reference = await generateAppointmentReference(tx);
    return tx.appointment.create({
      data: {
        reference,
        patientId: parent.patientId,
        doctorUserId: profile.userId,
        slotId: slot.id,
        startsAt: slot.startsAt,
        durationMinutes: parent.durationMinutes,
        mode: toStoredMode(input.mode, parent.mode),
        reason,
        fee: profile.fee,
        clinic: profile.clinic,
        specialtyName: profile.specialty.name,
        status: "CONFIRMED",
        source: "MANUAL",
        followUpOfId: parent.id,
        bookingPhone: parent.bookingPhone || (await bookingPhoneForPatient(parent.patientId)),
      },
      include: appointmentInclude,
    });
  });

  await createMessagesForAppointment(appointment);
  await logAppointmentBooked(appointment);
  await logAppointmentBookedForDoctor(appointment);
  const message = await sendNextVisitConfirmation(appointment);

  return { appointment: toPublicAppointment(appointment), message };
}
