import type { Appointment, DoctorNotification, PatientMedicalRecord, User } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import { formatClinicDateTime } from "../utils/clinic-time.js";
import {
  FALLBACK_APPOINTMENT_REASON,
  FALLBACK_PATIENT_NAME,
  resolvedAppointmentReason,
  resolvedPatientName,
} from "./synthflow-fields.service.js";

/** Scrub unresolved Synthflow tokens already persisted in notification copy. */
function scrubNotificationText(value: string) {
  return value
    .replace(/<patient_name>/gi, FALLBACK_PATIENT_NAME)
    .replace(/<reason>/gi, FALLBACK_APPOINTMENT_REASON);
}

export type NotificationKind = "new" | "changed" | "cancelled" | "emergency";

export type PublicDoctorNotificationEmergency = {
  patientName: string;
  phone: string;
  reason: string;
  /** Absolute call / event time for display. */
  callTime: string;
  status: string;
  alertStatusLabel: string;
  emergencyNumber: string;
};

export type PublicDoctorNotification = {
  id: string;
  title: string;
  detail: string;
  time: string;
  kind: NotificationKind;
  /** booking | cancellation | reschedule | report | emergency */
  eventType: string;
  unread: boolean;
  emergency?: PublicDoctorNotificationEmergency | null;
};

type AppointmentWithPatient = Appointment & { patient: User };

function formatNotificationDateTime(date: Date) {
  return formatClinicDateTime(date);
}

function formatRelativeTime(date: Date, now = new Date()) {
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60_000);

  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins} min ago`;

  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours} hour${diffHours === 1 ? "" : "s"} ago`;

  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const startYesterday = new Date(startToday);
  startYesterday.setDate(startYesterday.getDate() - 1);

  if (date >= startYesterday) return "Yesterday";

  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function notificationEmergencyAlertLabel(status: string) {
  switch (status) {
    case "NOTIFIED":
      return "Alert sent";
    case "NOTIFICATION_FAILED":
      return "Alert failed";
    case "DETECTED":
      return "Detected";
    default:
      return status || "Unknown";
  }
}

function toPublic(
  row: DoctorNotification,
  emergency?: PublicDoctorNotificationEmergency | null,
): PublicDoctorNotification {
  const kind =
    row.eventType === "emergency" || row.kind === "emergency"
      ? ("emergency" as const)
      : (row.kind as NotificationKind);
  return {
    id: row.id,
    title: scrubNotificationText(row.title),
    detail: scrubNotificationText(row.detail),
    time: formatRelativeTime(row.occurredAt),
    kind,
    eventType: row.eventType,
    unread: row.readAt == null,
    ...(emergency ? { emergency } : {}),
  };
}

async function assertActiveDoctor(doctorUserId: string) {
  const doctor = await prisma.user.findUnique({ where: { id: doctorUserId } });
  if (!doctor || doctor.role !== "DOCTOR" || !doctor.isActive) {
    throw new AppError(403, "Only active doctors can view notifications");
  }
  return doctor;
}

function bookingDetail(appointment: AppointmentWithPatient) {
  const when = formatNotificationDateTime(appointment.startsAt);
  const reason = resolvedAppointmentReason(appointment.reason);
  return `${when} · ${reason}`;
}

async function upsertNotification(input: {
  doctorUserId: string;
  kind: NotificationKind;
  eventType: string;
  title: string;
  detail: string;
  relatedId: string;
  occurredAt: Date;
}) {
  const existing = await prisma.doctorNotification.findUnique({
    where: {
      doctorUserId_eventType_relatedId: {
        doctorUserId: input.doctorUserId,
        eventType: input.eventType,
        relatedId: input.relatedId,
      },
    },
  });

  if (!existing) {
    return prisma.doctorNotification.create({
      data: {
        doctorUserId: input.doctorUserId,
        kind: input.kind,
        eventType: input.eventType,
        title: input.title,
        detail: input.detail,
        relatedId: input.relatedId,
        occurredAt: input.occurredAt,
      },
    });
  }

  // Preserve readAt when content is unchanged (list/ensure must not revive badges).
  // Re-open as unread only when the event meaningfully changes (e.g. pending → confirmed).
  const contentChanged =
    existing.kind !== input.kind ||
    existing.title !== input.title ||
    existing.detail !== input.detail;

  return prisma.doctorNotification.update({
    where: { id: existing.id },
    data: {
      kind: input.kind,
      title: input.title,
      detail: input.detail,
      occurredAt: input.occurredAt,
      ...(contentChanged ? { readAt: null } : {}),
    },
  });
}

/**
 * Doctor "new booking" alert — only after the appointment is CONFIRMED.
 * PENDING appointments do not create or upgrade a dashboard notification.
 */
export async function logAppointmentBookedForDoctor(appointment: AppointmentWithPatient) {
  if (appointment.status === "PENDING") {
    console.log(
      `[notifications] Skipping doctor alert for PENDING appointment ${appointment.id} (${appointment.reference})`,
    );
    return null;
  }
  if (appointment.status !== "CONFIRMED") {
    return null;
  }
  return upsertNotification({
    doctorUserId: appointment.doctorUserId,
    kind: "new",
    eventType: "booking",
    relatedId: appointment.id,
    title: `New booking — ${resolvedPatientName(appointment.patient.fullName)}`,
    detail: bookingDetail(appointment),
    occurredAt: appointment.updatedAt,
  });
}

export async function logAppointmentCancelledForDoctor(appointment: AppointmentWithPatient) {
  return upsertNotification({
    doctorUserId: appointment.doctorUserId,
    kind: "cancelled",
    eventType: "cancellation",
    relatedId: appointment.id,
    title: `Cancelled — ${resolvedPatientName(appointment.patient.fullName)}`,
    detail: `${formatNotificationDateTime(appointment.startsAt)} slot is now free`,
    occurredAt: appointment.updatedAt,
  });
}

export async function logAppointmentRescheduledForDoctor(
  appointment: AppointmentWithPatient,
  previousStartsAt: Date,
) {
  const from = formatNotificationDateTime(previousStartsAt);
  const to = formatNotificationDateTime(appointment.startsAt);
  return upsertNotification({
    doctorUserId: appointment.doctorUserId,
    kind: "changed",
    eventType: "reschedule",
    relatedId: appointment.id,
    title: `Rescheduled — ${resolvedPatientName(appointment.patient.fullName)}`,
    detail: `Moved from ${from} to ${to}`,
    occurredAt: appointment.updatedAt,
  });
}

/** In-app emergency alert for the clinic doctor's notifications feed. */
export async function logEmergencyAlertForDoctor(input: {
  doctorUserId: string;
  emergencyId: string;
  patientName: string;
  reason: string;
  phone?: string;
  emergencyNumber: string;
  occurredAt?: Date;
}) {
  const who = resolvedPatientName(input.patientName) || "Unknown caller";
  const phonePart = input.phone?.trim() ? ` · ${input.phone.trim()}` : "";
  return upsertNotification({
    doctorUserId: input.doctorUserId,
    kind: "emergency",
    eventType: "emergency",
    relatedId: input.emergencyId,
    title: `Emergency Alert — ${who}`,
    detail: `${input.reason.trim() || "Possible medical emergency"}${phonePart} · Advise caller to dial ${input.emergencyNumber}`,
    occurredAt: input.occurredAt ?? new Date(),
  });
}

export async function logReportUploadedForDoctors(
  record: PatientMedicalRecord & { user: User },
  extra?: { appointmentReference?: string | null },
) {
  const doctors = await prisma.appointment.findMany({
    where: { patientId: record.userId },
    select: { doctorUserId: true },
    distinct: ["doctorUserId"],
  });

  const detail = extra?.appointmentReference
    ? `${record.fileName} uploaded for ${extra.appointmentReference}`
    : `${record.fileName} added to their records`;

  await Promise.all(
    doctors.map(({ doctorUserId }) =>
      upsertNotification({
        doctorUserId,
        kind: "new",
        eventType: "report",
        relatedId: record.id,
        title: `Report uploaded — ${resolvedPatientName(record.user.fullName)}`,
        detail,
        occurredAt: record.createdAt,
      }),
    ),
  );
}

export async function listNotificationsForDoctor(doctorUserId: string) {
  await assertActiveDoctor(doctorUserId);
  // Do not backfill historical appointments/reports on every list poll —
  // notifications are created only at event time (book / cancel / reschedule / upload).

  const rows = await prisma.doctorNotification.findMany({
    where: { doctorUserId },
    orderBy: { occurredAt: "desc" },
  });

  const emergencyIds = rows
    .filter((row) => row.eventType === "emergency" && row.relatedId)
    .map((row) => row.relatedId!)
    .filter(Boolean);

  const escalations =
    emergencyIds.length > 0
      ? await prisma.emergencyEscalation.findMany({
          where: { id: { in: emergencyIds } },
        })
      : [];
  const byId = new Map(escalations.map((row) => [row.id, row]));

  return rows.map((row) => {
    if (row.eventType !== "emergency" || !row.relatedId) return toPublic(row);
    const escalation = byId.get(row.relatedId);
    if (!escalation) return toPublic(row);
    return toPublic(row, {
      patientName: escalation.patientName || "Unknown caller",
      phone: escalation.phone || escalation.callerPhone || "",
      reason: escalation.reason,
      callTime: formatNotificationDateTime(escalation.createdAt),
      status: escalation.status,
      alertStatusLabel: notificationEmergencyAlertLabel(escalation.status),
      emergencyNumber: escalation.emergencyNumber || "911",
    });
  });
}

/** Marks every unread notification as read when the doctor opens the Notifications page. */
export async function markAllNotificationsReadForDoctor(doctorUserId: string) {
  await assertActiveDoctor(doctorUserId);

  const result = await prisma.doctorNotification.updateMany({
    where: { doctorUserId, readAt: null },
    data: { readAt: new Date() },
  });

  return { marked: result.count };
}

/** Mark a single notification as read when the doctor opens/views it. */
export async function markNotificationReadForDoctor(doctorUserId: string, notificationId: string) {
  await assertActiveDoctor(doctorUserId);

  const row = await prisma.doctorNotification.findFirst({
    where: { id: notificationId, doctorUserId },
  });
  if (!row) throw new AppError(404, "Notification not found");
  if (row.readAt) return { marked: 0, id: row.id };

  await prisma.doctorNotification.update({
    where: { id: row.id },
    data: { readAt: new Date() },
  });
  return { marked: 1, id: row.id };
}
