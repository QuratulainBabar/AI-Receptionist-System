import { EmergencyEscalationStatus, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { normalizePhone } from "../utils/phone.js";
import { getClinicDoctorUserId } from "./clinic-doctor.service.js";
import { resolveClinicEmergencySettings } from "./doctor-emergency-settings.service.js";
import { sendEmail } from "./mailer.service.js";
import { logEmergencyAlertForDoctor } from "./notifications.service.js";
import { findPatientByPhone } from "./patient-phone.service.js";
import { sendDirectSms } from "./synthflow.client.js";
import { resolvedPatientName } from "./synthflow-fields.service.js";

export type EmergencyActionResult = {
  success: boolean;
  emergency_logged: boolean;
  clinic_notified: boolean;
  emergency_id: string | null;
  emergency_number: string;
  message: string;
};

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function asString(value: unknown) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function pickString(obj: JsonRecord, keys: string[]) {
  for (const key of keys) {
    const raw = asString(obj[key]);
    if (!raw) continue;
    if (/^<[^>]+>$/.test(raw)) continue;
    return raw;
  }
  return "";
}

function patientAdviceMessage(emergencyNumber: string) {
  return `Your symptoms may require immediate medical attention. Please call ${emergencyNumber} now or have someone nearby call for you. Do not wait for an appointment.`;
}

function buildAlertBody(input: {
  patientName: string;
  phone: string;
  reason: string;
  emergencyNumber: string;
  countryCode: string;
}) {
  const who = resolvedPatientName(input.patientName) || "Unknown caller";
  const phone = input.phone || "unknown";
  return [
    "EMERGENCY ALERT from the AI receptionist",
    "",
    `Caller: ${who}`,
    `Phone: ${phone}`,
    `Reason: ${input.reason}`,
    `Clinic emergency number: ${input.emergencyNumber} (${input.countryCode})`,
    "",
    "The caller was told to contact emergency services themselves.",
    "Do not assume emergency services have already been contacted.",
  ].join("\n");
}

async function notifyRecipient(input: {
  clinicDoctorUserId: string;
  emergencyId: string;
  recipientUserId: string | null;
  recipientName: string;
  recipientEmail: string;
  recipientPhone: string;
  patientName: string;
  phone: string;
  reason: string;
  emergencyNumber: string;
  countryCode: string;
}) {
  const channels: string[] = [];
  const errors: string[] = [];

  try {
    await logEmergencyAlertForDoctor({
      doctorUserId: input.clinicDoctorUserId,
      emergencyId: input.emergencyId,
      patientName: input.patientName,
      reason: input.reason,
      phone: input.phone,
      emergencyNumber: input.emergencyNumber,
    });
    channels.push("in_app");
  } catch (error) {
    errors.push(
      `in_app: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const body = buildAlertBody({
    patientName: input.patientName,
    phone: input.phone,
    reason: input.reason,
    emergencyNumber: input.emergencyNumber,
    countryCode: input.countryCode,
  });

  if (input.recipientEmail.includes("@")) {
    const emailResult = await sendEmail({
      to: input.recipientEmail,
      subject: `Emergency alert — ${resolvedPatientName(input.patientName) || "caller"}`,
      text: body,
    });
    if (emailResult.ok) channels.push("email");
    else errors.push(`email: ${emailResult.error}`);
  } else {
    errors.push("email: recipient has no email address");
  }

  const smsPhone = normalizePhone(input.recipientPhone);
  if (smsPhone) {
    const smsResult = await sendDirectSms({
      toPhone: smsPhone,
      body: `EMERGENCY ALERT: ${resolvedPatientName(input.patientName) || "Caller"} — ${input.reason}. Advise dialing ${input.emergencyNumber}.`,
    });
    if (smsResult.ok) channels.push("sms");
    else errors.push(`sms: ${smsResult.error}`);
  }

  return {
    channels,
    errors,
    notified: channels.includes("email") || channels.includes("sms") || channels.includes("in_app"),
  };
}

/**
 * Handle a Synthflow `report_emergency` custom action.
 * Never creates or modifies appointments / OTP holds.
 */
export async function handleReportEmergencyAction(body: unknown): Promise<EmergencyActionResult> {
  const root = asRecord(body);
  const custom = asRecord(root.custom_variables || root.customVariables);

  const reason =
    pickString(root, ["reason", "emergency_reason", "symptoms", "description"]) ||
    pickString(custom, ["reason", "emergency_reason", "symptoms"]) ||
    "Possible medical emergency described on the call";

  const patientName =
    pickString(root, ["patient_name", "full_name", "name", "caller_name"]) ||
    pickString(custom, ["patient_name", "caller_name", "name"]);

  const spokenPhone = normalizePhone(
    pickString(root, ["phone", "phone_number", "booking_phone"]) ||
      pickString(custom, ["phone", "booking_phone"]),
  );
  const callerPhone = normalizePhone(
    pickString(root, ["caller_phone", "user_phone_number", "from_number"]) ||
      pickString(custom, ["caller_phone", "user_phone_number"]),
  );
  const phone = spokenPhone || callerPhone;
  const callId =
    pickString(root, ["call_id", "callId"]) ||
    pickString(custom, ["call_id", "callId"]);

  const clinicDoctorUserId =
    pickString(root, ["doctor_id", "doctorId", "clinic_doctor_id"]) ||
    (await getClinicDoctorUserId()) ||
    "";

  if (!clinicDoctorUserId) {
    return {
      success: false,
      emergency_logged: false,
      clinic_notified: false,
      emergency_id: null,
      emergency_number: "911",
      message: patientAdviceMessage("911"),
    };
  }

  let settings: Awaited<ReturnType<typeof resolveClinicEmergencySettings>>;
  try {
    settings = await resolveClinicEmergencySettings(clinicDoctorUserId);
  } catch (error) {
    console.warn(
      "[emergency] Could not load clinic emergency settings:",
      error instanceof Error ? error.message : error,
    );
    settings = {
      countryCode: "US",
      countryName: "United States",
      emergencyNumber: "911",
      alertRecipientUserId: clinicDoctorUserId,
      recipient: null,
    };
  }

  const emergencyNumber = settings.emergencyNumber || "911";
  const advice = patientAdviceMessage(emergencyNumber);

  let patientId: string | null = null;
  if (phone) {
    try {
      const patient = await findPatientByPhone(phone);
      patientId = patient?.id ?? null;
    } catch {
      patientId = null;
    }
  }

  const recipientUserId =
    settings.recipient?.userId || settings.alertRecipientUserId || clinicDoctorUserId;
  const recipientName = settings.recipient?.fullName || "";
  const recipientEmail = settings.recipient?.email || "";
  const recipientPhone = settings.recipient?.phone || "";

  let record: { id: string };
  try {
    record = await prisma.emergencyEscalation.create({
      data: {
        clinicDoctorUserId,
        patientId,
        patientName: patientName || "",
        phone: phone || "",
        callerPhone: callerPhone || "",
        synthflowCallId: callId || "",
        reason,
        status: EmergencyEscalationStatus.DETECTED,
        emergencyCountryCode: settings.countryCode || "US",
        emergencyNumber,
        alertRecipientUserId: recipientUserId || null,
        alertRecipientName: recipientName,
        metadata: {
          source: "synthflow_report_emergency",
          raw_keys: Object.keys(root),
        } satisfies Prisma.InputJsonValue,
      },
      select: { id: true },
    });
  } catch (error) {
    console.error(
      "[emergency] Failed to persist emergency escalation:",
      error instanceof Error ? error.message : error,
    );
    return {
      success: false,
      emergency_logged: false,
      clinic_notified: false,
      emergency_id: null,
      emergency_number: emergencyNumber,
      message: advice,
    };
  }

  console.log(
    `[emergency] Logged escalation ${record.id} clinic=${clinicDoctorUserId} reason=${reason.slice(0, 80)}`,
  );

  let notifyResult: Awaited<ReturnType<typeof notifyRecipient>>;
  try {
    notifyResult = await notifyRecipient({
      clinicDoctorUserId,
      emergencyId: record.id,
      recipientUserId,
      recipientName,
      recipientEmail,
      recipientPhone,
      patientName: patientName || "",
      phone: phone || "",
      reason,
      emergencyNumber,
      countryCode: settings.countryCode || "US",
    });
  } catch (error) {
    notifyResult = {
      channels: [],
      errors: [error instanceof Error ? error.message : String(error)],
      notified: false,
    };
  }

  const status = notifyResult.notified
    ? EmergencyEscalationStatus.NOTIFIED
    : EmergencyEscalationStatus.NOTIFICATION_FAILED;

  await prisma.emergencyEscalation
    .update({
      where: { id: record.id },
      data: {
        status,
        notificationChannel: notifyResult.channels.join(","),
        notificationError: notifyResult.errors.join(" | ").slice(0, 1000),
        notifiedAt: notifyResult.notified ? new Date() : null,
      },
    })
    .catch((error) => {
      console.warn(
        "[emergency] Could not update notification status:",
        error instanceof Error ? error.message : error,
      );
    });

  if (!notifyResult.notified) {
    console.warn(
      `[emergency] Notification failed for ${record.id}: ${notifyResult.errors.join(" | ")}`,
    );
  }

  // Always return success=true when logged so the agent speaks the 911 advice.
  // clinic_notified tells the agent whether it may claim the clinic was alerted.
  return {
    success: true,
    emergency_logged: true,
    clinic_notified: notifyResult.notified,
    emergency_id: record.id,
    emergency_number: emergencyNumber,
    message: advice,
  };
}

export function emergencyAlertStatusLabel(status: string) {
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

export type VoiceCallEmergencyFields = {
  isEmergency: boolean;
  emergencyReason: string | null;
  emergencyStatus: string | null;
  emergencyAlertLabel: string | null;
  emergencyNumber: string | null;
};

const EMPTY_VOICE_CALL_EMERGENCY: VoiceCallEmergencyFields = {
  isEmergency: false,
  emergencyReason: null,
  emergencyStatus: null,
  emergencyAlertLabel: null,
  emergencyNumber: null,
};

function toVoiceCallEmergencyFields(escalation: {
  reason: string;
  status: string;
  emergencyNumber: string;
}): VoiceCallEmergencyFields {
  return {
    isEmergency: true,
    emergencyReason: escalation.reason,
    emergencyStatus: escalation.status,
    emergencyAlertLabel: emergencyAlertStatusLabel(escalation.status),
    emergencyNumber: escalation.emergencyNumber || "911",
  };
}

type CallMatchInput = {
  synthflowCallId: string | null;
  fromNumber: string;
  startedAt: string | null;
  createdAt: string;
};

const EMERGENCY_PHONE_MATCH_WINDOW_MS = 3 * 60 * 60 * 1000;

function callAnchorMs(call: CallMatchInput) {
  const iso = call.startedAt || call.createdAt;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function phonesMatch(a: string, b: string) {
  const left = normalizePhone(a);
  const right = normalizePhone(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const leftDigits = left.replace(/\D/g, "");
  const rightDigits = right.replace(/\D/g, "");
  if (!leftDigits || !rightDigits) return false;
  if (leftDigits === rightDigits) return true;
  const minLen = Math.min(leftDigits.length, rightDigits.length);
  if (minLen < 7) return false;
  return (
    leftDigits.endsWith(rightDigits.slice(-minLen)) ||
    rightDigits.endsWith(leftDigits.slice(-minLen))
  );
}

/**
 * Attach real EmergencyEscalation fields to voice-call rows (by call id, then phone+time).
 * Does not invent emergency records.
 */
export async function enrichVoiceCallsWithEmergencies<T extends CallMatchInput>(
  clinicDoctorUserId: string,
  calls: T[],
): Promise<Array<T & VoiceCallEmergencyFields>> {
  if (!calls.length) {
    return [];
  }

  const callIds = [
    ...new Set(
      calls
        .map((call) => call.synthflowCallId?.trim() || "")
        .filter(Boolean),
    ),
  ];
  const phones = [
    ...new Set(
      calls
        .map((call) => normalizePhone(call.fromNumber))
        .filter(Boolean),
    ),
  ];

  const orFilters: Prisma.EmergencyEscalationWhereInput[] = [];
  if (callIds.length) {
    orFilters.push({ synthflowCallId: { in: callIds } });
  }
  if (phones.length) {
    orFilters.push({ phone: { in: phones } }, { callerPhone: { in: phones } });
  }

  const escalations =
    orFilters.length > 0
      ? await prisma.emergencyEscalation.findMany({
          where: {
            clinicDoctorUserId,
            OR: orFilters,
          },
          orderBy: { createdAt: "desc" },
        })
      : [];

  const byCallId = new Map<string, (typeof escalations)[number]>();
  for (const row of escalations) {
    const id = row.synthflowCallId?.trim();
    if (id && !byCallId.has(id)) byCallId.set(id, row);
  }

  return calls.map((call) => {
    const byId = call.synthflowCallId?.trim()
      ? byCallId.get(call.synthflowCallId.trim())
      : undefined;
    if (byId) {
      return { ...call, ...toVoiceCallEmergencyFields(byId) };
    }

    const anchor = callAnchorMs(call);
    const phoneMatch = escalations.find((row) => {
      if (!phonesMatch(call.fromNumber, row.phone) && !phonesMatch(call.fromNumber, row.callerPhone)) {
        return false;
      }
      if (!anchor) return true;
      return Math.abs(row.createdAt.getTime() - anchor) <= EMERGENCY_PHONE_MATCH_WINDOW_MS;
    });

    if (phoneMatch) {
      return { ...call, ...toVoiceCallEmergencyFields(phoneMatch) };
    }

    return { ...call, ...EMPTY_VOICE_CALL_EMERGENCY };
  });
}
