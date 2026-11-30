import { AppError } from "../utils/AppError.js";
import {
  cancelAppointmentForPatient,
  listOpenSlotsForDoctorAdmin,
  listUpcomingManageableAppointmentsForPatient,
  rescheduleAppointmentForPatient,
  type PublicAppointment,
} from "./appointments.service.js";
import { requireManageSession } from "./appointment-manage-otp.service.js";

function requireExplicitConfirmation(confirmed: unknown, action: "cancel" | "reschedule") {
  if (confirmed !== true) {
    throw new AppError(
      400,
      `Explicit confirmation is required before ${action === "cancel" ? "cancelling" : "rescheduling"}. Set confirmed to true after the patient agrees.`,
    );
  }
}

function assertOwnsAppointment(appointment: PublicAppointment, patientId: string) {
  if (appointment.patientId !== patientId) {
    throw new AppError(404, "Appointment not found");
  }
}

/** List upcoming appointments for the verified patient session. */
export async function listManageAppointments(input: { sessionToken: string }) {
  const session = await requireManageSession(input.sessionToken);
  const appointments = await listUpcomingManageableAppointmentsForPatient(session.patientId);

  return {
    success: true as const,
    patientId: session.patientId,
    email: session.email,
    fullName: session.fullName,
    count: appointments.length,
    appointments,
    message:
      appointments.length === 0
        ? "No upcoming appointments were found for this patient."
        : appointments.length === 1
          ? "One upcoming appointment was found."
          : `${appointments.length} upcoming appointments were found. Confirm which one to change.`,
  };
}

/** Open slots for the doctor on the selected appointment (or sole upcoming visit). */
export async function listManageAvailableSlots(input: {
  sessionToken: string;
  appointmentId?: string;
}) {
  const session = await requireManageSession(input.sessionToken);
  const appointments = await listUpcomingManageableAppointmentsForPatient(session.patientId);

  let target = appointments.find((row) => row.id === (input.appointmentId || "").trim());
  if (!target && !input.appointmentId?.trim() && appointments.length === 1) {
    target = appointments[0];
  }
  if (!target) {
    throw new AppError(
      400,
      appointments.length === 0
        ? "No upcoming appointment found to reschedule."
        : "Specify which appointment to reschedule (appointmentId).",
    );
  }
  assertOwnsAppointment(target, session.patientId);

  const slots = await listOpenSlotsForDoctorAdmin(target.doctorId);

  return {
    success: true as const,
    patientId: session.patientId,
    appointmentId: target.id,
    appointmentReference: target.reference,
    doctorId: target.doctorId,
    doctorName: target.doctorName,
    currentStartsAt: target.startsAt,
    currentDate: target.date,
    currentTime: target.time,
    slots,
    count: slots.length,
    message:
      slots.length === 0
        ? "No open slots are available for this doctor right now."
        : `${slots.length} open slot${slots.length === 1 ? "" : "s"} available. Use a slot id to reschedule.`,
  };
}

export async function rescheduleManageAppointment(input: {
  sessionToken: string;
  appointmentId: string;
  slotId: string;
  confirmed: boolean;
}) {
  requireExplicitConfirmation(input.confirmed, "reschedule");

  const session = await requireManageSession(input.sessionToken);
  const appointmentId = input.appointmentId.trim();
  const slotId = input.slotId.trim();
  if (!appointmentId || !slotId) {
    throw new AppError(400, "appointmentId and slotId are required.");
  }

  const upcoming = await listUpcomingManageableAppointmentsForPatient(session.patientId);
  const owned = upcoming.find((row) => row.id === appointmentId);
  if (!owned) {
    throw new AppError(404, "Appointment not found or not eligible to reschedule.");
  }

  // Reject occupied / invalid slots via existing claim logic inside rescheduleAppointment.
  const appointment = await rescheduleAppointmentForPatient(
    appointmentId,
    session.patientId,
    slotId,
  );

  return {
    success: true as const,
    appointment,
    message: `Appointment ${appointment.reference} was rescheduled to ${appointment.date} at ${appointment.time}.`,
  };
}

export async function cancelManageAppointment(input: {
  sessionToken: string;
  appointmentId: string;
  confirmed: boolean;
}) {
  requireExplicitConfirmation(input.confirmed, "cancel");

  const session = await requireManageSession(input.sessionToken);
  const appointmentId = input.appointmentId.trim();
  if (!appointmentId) {
    throw new AppError(400, "appointmentId is required.");
  }

  const upcoming = await listUpcomingManageableAppointmentsForPatient(session.patientId);
  const owned = upcoming.find((row) => row.id === appointmentId);
  if (!owned) {
    throw new AppError(404, "Appointment not found or not eligible to cancel.");
  }

  if (owned.status === "cancelled") {
    throw new AppError(400, "This appointment is already cancelled.");
  }

  const appointment = await cancelAppointmentForPatient(appointmentId, session.patientId);

  return {
    success: true as const,
    appointment,
    message: `Appointment ${appointment.reference} has been cancelled.`,
  };
}
