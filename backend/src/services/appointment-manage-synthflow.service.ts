/**
 * Synthflow custom-action adapters for Chunk 2 appointment-manage APIs.
 * Reuses OTP + manage services; returns speakable `message` fields for the phone agent.
 */
import { AppError } from "../utils/AppError.js";
import {
  requestAppointmentManageOtp,
  resendAppointmentManageOtp,
  verifyAppointmentManageOtp,
} from "./appointment-manage-otp.service.js";
import {
  cancelManageAppointment,
  listManageAppointments,
  listManageAvailableSlots,
  rescheduleManageAppointment,
} from "./appointment-manage.service.js";
import { emptyish } from "./synthflow-fields.service.js";

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function asString(value: unknown, fallback = "") {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function pickString(obj: JsonRecord, keys: string[]) {
  for (const key of keys) {
    const value = obj[key];
    const str = asString(value).trim();
    if (str && !emptyish(str)) return str;
  }
  return "";
}

function deepFindString(payload: unknown, keys: string[]): string {
  if (!payload || typeof payload !== "object") return "";
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const found = deepFindString(item, keys);
      if (found) return found;
    }
    return "";
  }
  const record = payload as JsonRecord;
  for (const key of keys) {
    const str = asString(record[key]).trim();
    if (str && !emptyish(str)) return str;
  }
  for (const value of Object.values(record)) {
    const found = deepFindString(value, keys);
    if (found) return found;
  }
  return "";
}

function rootAndCustom(body: unknown) {
  const root = asRecord(body);
  const custom = asRecord(root.custom_variables ?? root.customVariables ?? root.variables);
  return { root, custom };
}

function pickEmail(body: unknown) {
  const { root, custom } = rootAndCustom(body);
  return (
    pickString(root, ["email", "patient_email", "registered_email"]) ||
    pickString(custom, ["email", "patient_email", "registered_email"]) ||
    deepFindString(body, ["email", "patient_email", "registered_email"])
  )
    .trim()
    .toLowerCase();
}

function pickSessionToken(body: unknown) {
  const { root, custom } = rootAndCustom(body);
  return (
    pickString(root, ["session_token", "sessionToken", "manage_session_token"]) ||
    pickString(custom, ["session_token", "sessionToken", "manage_session_token"]) ||
    deepFindString(body, ["session_token", "sessionToken", "manage_session_token"])
  ).trim();
}

function pickOtp(body: unknown) {
  const { root, custom } = rootAndCustom(body);
  const raw =
    pickString(root, ["otp", "code", "verification_code"]) ||
    pickString(custom, ["otp", "code", "verification_code"]) ||
    deepFindString(body, ["otp", "code", "verification_code"]);
  return raw.replace(/\D/g, "");
}

function pickAppointmentId(body: unknown) {
  const { root, custom } = rootAndCustom(body);
  return (
    pickString(root, ["appointment_id", "appointmentId"]) ||
    pickString(custom, ["appointment_id", "appointmentId"]) ||
    deepFindString(body, ["appointment_id", "appointmentId"])
  ).trim();
}

function pickSlotId(body: unknown) {
  const { root, custom } = rootAndCustom(body);
  return (
    pickString(root, ["slot_id", "slotId"]) ||
    pickString(custom, ["slot_id", "slotId"]) ||
    deepFindString(body, ["slot_id", "slotId"])
  ).trim();
}

function parseConfirmed(body: unknown): boolean {
  const { root, custom } = rootAndCustom(body);
  const raw =
    root.confirmed ??
    custom.confirmed ??
    pickString(root, ["confirmed", "confirmation"]) ??
    pickString(custom, ["confirmed", "confirmation"]);
  if (raw === true) return true;
  const text = String(raw || "")
    .trim()
    .toLowerCase();
  return (
    text === "true" ||
    text === "yes" ||
    text === "y" ||
    text === "confirmed" ||
    text === "confirm" ||
    text === "1"
  );
}

function failMessage(error: unknown, fallback: string) {
  if (error instanceof AppError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function isSessionAuthError(error: unknown) {
  return (
    error instanceof AppError &&
    error.statusCode === 401 &&
    /session|verify your email otp/i.test(error.message)
  );
}

/** Speakable error payload; expired/missing sessions restart email OTP (never invent success). */
function manageFailure(
  error: unknown,
  fallback: string,
  extras: Record<string, unknown> = {},
) {
  if (isSessionAuthError(error)) {
    return {
      success: false as const,
      session_expired: true,
      message:
        "Your verification session expired. Please say your registered email so I can send a new code.",
      ...extras,
    };
  }
  return {
    success: false as const,
    session_expired: false,
    message: failMessage(error, fallback),
    ...extras,
  };
}

export async function handleRequestManageOtpAction(body: unknown) {
  const email = pickEmail(body);
  if (!email || !email.includes("@")) {
    return {
      success: false,
      message: "Please say the email address registered for your patient account.",
    };
  }
  try {
    const result = await requestAppointmentManageOtp({ email });
    return {
      success: true,
      email: result.email,
      expires_in_seconds: result.expiresInSeconds,
      message: result.message,
    };
  } catch (error) {
    return {
      success: false,
      message: failMessage(
        error,
        "I could not send the verification code just now. Please try again in a moment.",
      ),
    };
  }
}

export async function handleResendManageOtpAction(body: unknown) {
  const email = pickEmail(body);
  if (!email || !email.includes("@")) {
    return {
      success: false,
      message: "Please say the registered email address so I can resend the code.",
    };
  }
  try {
    const result = await resendAppointmentManageOtp({ email });
    return {
      success: true,
      email: result.email,
      expires_in_seconds: result.expiresInSeconds,
      message: result.message,
    };
  } catch (error) {
    return {
      success: false,
      message: failMessage(error, "I could not resend the verification code just now."),
    };
  }
}

export async function handleVerifyManageOtpAction(body: unknown) {
  const email = pickEmail(body);
  const otp = pickOtp(body);
  if (!email || !email.includes("@")) {
    return {
      success: false,
      verified: false,
      message: "Please say the registered email address again, then the six-digit code.",
    };
  }
  if (otp.length !== 6) {
    return {
      success: false,
      verified: false,
      message: "Please say the six-digit verification code from your email.",
    };
  }
  try {
    const result = await verifyAppointmentManageOtp({ email, otp });
    return {
      success: true,
      verified: true,
      // Agent must pass this into later manage actions — never speak it aloud.
      session_token: result.sessionToken,
      email: result.email,
      full_name: result.fullName,
      expires_in_seconds: result.expiresInSeconds,
      message: result.message,
    };
  } catch (error) {
    return {
      success: false,
      verified: false,
      message: failMessage(
        error,
        "That verification code did not work. Please request a new code and try again.",
      ),
    };
  }
}

export async function handleListManageAppointmentsAction(body: unknown) {
  const sessionToken = pickSessionToken(body);
  if (!sessionToken) {
    return {
      success: false,
      session_expired: true,
      count: 0,
      appointments: [],
      message:
        "I need to verify your email first. Please say your registered email so I can send a code.",
    };
  }
  try {
    const result = await listManageAppointments({ sessionToken });
    const spokenParts = result.appointments.map((row, index) => {
      const n = index + 1;
      return `${n}) with ${row.doctorName} on ${row.date} at ${row.time}, reference ${row.reference}`;
    });
    const spoken_summary =
      result.count === 0
        ? result.message
        : result.count === 1
          ? `You have one upcoming appointment ${spokenParts[0]}. Would you like to reschedule or cancel it?`
          : `You have ${result.count} upcoming appointments: ${spokenParts.join("; ")}. Which appointment would you like to change?`;

    return {
      success: true,
      count: result.count,
      appointments: result.appointments.map((row) => ({
        appointment_id: row.id,
        reference: row.reference,
        doctor_name: row.doctorName,
        date: row.date,
        time: row.time,
        starts_at: row.startsAt,
        status: row.status,
        clinic: row.clinic,
      })),
      spoken_summary,
      message: spoken_summary,
    };
  } catch (error) {
    return manageFailure(
      error,
      "I could not load your appointments. Please verify your email code again.",
      { count: 0, appointments: [] },
    );
  }
}

export async function handleListManageAvailableSlotsAction(body: unknown) {
  const sessionToken = pickSessionToken(body);
  const appointmentId = pickAppointmentId(body) || undefined;
  if (!sessionToken) {
    return {
      success: false,
      session_expired: true,
      count: 0,
      slots: [],
      message:
        "I need to verify your email first. Please say your registered email so I can send a code.",
    };
  }
  try {
    const result = await listManageAvailableSlots({ sessionToken, appointmentId });
    const slotLines = result.slots.slice(0, 12).map((slot) => `${slot.date} at ${slot.time}`);
    let spoken_summary: string;
    if (result.count === 0) {
      spoken_summary = result.message;
    } else if (result.count === 1) {
      spoken_summary = `The open time is ${slotLines[0]}. Would you like that time?`;
    } else {
      const head = slotLines.slice(0, -1).join(", ");
      const last = slotLines[slotLines.length - 1];
      spoken_summary = `Open times include ${head}, and ${last}. Which date and time would you like?`;
    }
    if (result.currentDate && result.currentTime) {
      spoken_summary = `Your current appointment is ${result.currentDate} at ${result.currentTime}. ${spoken_summary}`;
    }

    return {
      success: true,
      appointment_id: result.appointmentId,
      appointment_reference: result.appointmentReference,
      doctor_name: result.doctorName,
      current_date: result.currentDate,
      current_time: result.currentTime,
      count: result.count,
      slots: result.slots.map((slot) => ({
        slot_id: slot.id,
        starts_at: slot.startsAt,
        date: slot.date,
        time: slot.time,
      })),
      spoken_summary,
      message: spoken_summary,
    };
  } catch (error) {
    return manageFailure(
      error,
      "I could not load open times just now. Please say which appointment you want to reschedule.",
      { count: 0, slots: [] },
    );
  }
}

export async function handleRescheduleManageAppointmentAction(body: unknown) {
  const sessionToken = pickSessionToken(body);
  const appointmentId = pickAppointmentId(body);
  const slotId = pickSlotId(body);
  const confirmed = parseConfirmed(body);

  if (!sessionToken) {
    return {
      success: false,
      session_expired: true,
      message:
        "I need to verify your email first. Please say your registered email so I can send a code.",
    };
  }
  if (!appointmentId || !slotId) {
    return {
      success: false,
      message:
        "Please confirm which appointment and which new open time you want, then I will reschedule it.",
    };
  }
  if (!confirmed) {
    return {
      success: false,
      message:
        "Please confirm clearly that you want to reschedule to that new date and time before I make the change.",
    };
  }

  try {
    const result = await rescheduleManageAppointment({
      sessionToken,
      appointmentId,
      slotId,
      confirmed: true,
    });
    return {
      success: true,
      appointment_id: result.appointment.id,
      reference: result.appointment.reference,
      date: result.appointment.date,
      time: result.appointment.time,
      message: `${result.message} A confirmation email with the previous and new details will be sent to your registered email.`,
    };
  } catch (error) {
    return manageFailure(error, "I could not reschedule that appointment. It was not changed.");
  }
}

export async function handleCancelManageAppointmentAction(body: unknown) {
  const sessionToken = pickSessionToken(body);
  const appointmentId = pickAppointmentId(body);
  const confirmed = parseConfirmed(body);

  if (!sessionToken) {
    return {
      success: false,
      session_expired: true,
      message:
        "I need to verify your email first. Please say your registered email so I can send a code.",
    };
  }
  if (!appointmentId) {
    return {
      success: false,
      message: "Please confirm which appointment you want to cancel.",
    };
  }
  if (!confirmed) {
    return {
      success: false,
      message:
        "Please confirm clearly that you want to cancel that appointment before I make the change.",
    };
  }

  try {
    const result = await cancelManageAppointment({
      sessionToken,
      appointmentId,
      confirmed: true,
    });
    return {
      success: true,
      appointment_id: result.appointment.id,
      reference: result.appointment.reference,
      status: result.appointment.status,
      message: `${result.message} A cancellation confirmation email will be sent to your registered email.`,
    };
  } catch (error) {
    return manageFailure(error, "I could not cancel that appointment. It was not changed.");
  }
}
