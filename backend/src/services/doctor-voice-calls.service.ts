import type { Prisma, VoiceCallStatus } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import { normalizePhone } from "../utils/phone.js";
import { env } from "../config/env.js";
import { getClinicDoctorUserId } from "./clinic-doctor.service.js";
import { findPatientByPhone } from "./patient-phone.service.js";
import {
  getVoiceCallForAdmin,
  getVoiceCallRecordingSource,
  isPlayableRecordingUrl,
  listVoiceCallsWhere,
  type AdminVoiceCallDetail,
  type AdminVoiceCallRow,
} from "./admin-clinic.service.js";
import { getClinicVoiceSettings } from "./clinic-synthflow.service.js";
import {
  enrichVoiceCallsWithEmergencies,
  type VoiceCallEmergencyFields,
} from "./emergency-escalation.service.js";
import {
  extractCallId,
  extractRecordingUrlFromCallPayload,
  fetchCallRecordingUrl,
  listPhoneCalls,
} from "./synthflow.client.js";

export type DoctorVoiceCallRow = AdminVoiceCallRow & VoiceCallEmergencyFields;
export type DoctorVoiceCallDetail = AdminVoiceCallDetail & VoiceCallEmergencyFields;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value).trim();
  return "";
}

function pickString(obj: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = asString(obj[key]);
    if (value) return value;
  }
  return "";
}

function mapSynthflowStatus(raw: string): VoiceCallStatus {
  const status = raw.toLowerCase();
  if (status.includes("fail") || status.includes("error")) return "FAILED";
  if (status.includes("cancel")) return "CANCELLED";
  if (status.includes("ring")) return "RINGING";
  if (status.includes("progress") || status.includes("ongoing") || status.includes("active")) {
    return "IN_PROGRESS";
  }
  return "COMPLETED";
}

function parseDurationSeconds(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  const text = asString(value);
  if (!text) return null;
  const asNumber = Number.parseInt(text, 10);
  if (Number.isFinite(asNumber)) return Math.max(0, asNumber);
  return null;
}

function parseCallTimestamp(value: unknown): Date | null {
  const text = asString(value);
  if (!text) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function resolveClinicAgentId() {
  const settings = await getClinicVoiceSettings();
  return settings.synthflowAgentId?.trim() || env.SYNTHFLOW_AGENT_ID.trim() || "";
}

async function doctorOwnsCall(doctorId: string, callId: string) {
  const call = await prisma.voiceCall.findUnique({
    where: { id: callId },
    select: {
      id: true,
      doctorUserId: true,
      modelId: true,
      appointment: { select: { doctorUserId: true } },
    },
  });
  if (!call) throw new AppError(404, "Voice call not found");

  if (call.doctorUserId === doctorId || call.appointment?.doctorUserId === doctorId) {
    return call;
  }

  // Unassigned clinic AI calls still belong to the clinic doctor portal.
  if (!call.doctorUserId) {
    const agentId = await resolveClinicAgentId();
    if (!agentId || !call.modelId || call.modelId === agentId) {
      return call;
    }
  }

  throw new AppError(403, "This call is not available in your clinic");
}

export async function listVoiceCallsForDoctor(
  doctorId: string,
  input: { q?: string; limit?: number } = {},
) {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const q = input.q?.trim();
  const agentId = await resolveClinicAgentId();

  const ownershipFilter: Prisma.VoiceCallWhereInput = {
    OR: [
      { doctorUserId: doctorId },
      { appointment: { doctorUserId: doctorId } },
      ...(agentId
        ? [{ doctorUserId: null, modelId: agentId }]
        : [{ doctorUserId: null }]),
    ],
  };

  const searchFilter: Prisma.VoiceCallWhereInput | undefined = q
    ? {
        OR: [
          { fromNumber: { contains: q, mode: "insensitive" } },
          { toNumber: { contains: q, mode: "insensitive" } },
          { callerName: { contains: q, mode: "insensitive" } },
          { summary: { contains: q, mode: "insensitive" } },
          { patient: { fullName: { contains: q, mode: "insensitive" } } },
          { patient: { reference: { contains: q, mode: "insensitive" } } },
          { appointment: { reference: { contains: q, mode: "insensitive" } } },
        ],
      }
    : undefined;

  const rows = await listVoiceCallsWhere(
    searchFilter ? { AND: [ownershipFilter, searchFilter] } : ownershipFilter,
    { limit, excludePlaceholders: true },
  );
  const clinicDoctorId = (await getClinicDoctorUserId()) || doctorId;
  return enrichVoiceCallsWithEmergencies(clinicDoctorId, rows);
}

export async function getVoiceCallForDoctor(
  doctorId: string,
  callId: string,
): Promise<DoctorVoiceCallDetail> {
  await doctorOwnsCall(doctorId, callId);
  const detail = await getVoiceCallForAdmin(callId);
  const clinicDoctorId = (await getClinicDoctorUserId()) || doctorId;
  const [enriched] = await enrichVoiceCallsWithEmergencies(clinicDoctorId, [detail]);
  return enriched;
}

export async function getVoiceCallRecordingSourceForDoctor(doctorId: string, callId: string) {
  await doctorOwnsCall(doctorId, callId);
  return getVoiceCallRecordingSource(callId);
}

/**
 * Pull historical Synthflow calls into voice_calls (upsert by synthflowCallId).
 * Never creates appointments or invents missing transcript/recording content.
 */
export async function syncVoiceCallsFromSynthflowForDoctor(doctorId: string) {
  const clinicDoctorId = (await getClinicDoctorUserId()) || doctorId;
  const agentId = await resolveClinicAgentId();
  if (!agentId) {
    throw new AppError(400, "Synthflow agent is not configured for this clinic yet");
  }

  let imported = 0;
  let updated = 0;
  let skipped = 0;
  const seen = new Set<string>();

  for (let page = 0; page < 5; page += 1) {
    const calls = await listPhoneCalls({
      modelId: agentId,
      limit: 50,
      offset: page * 50,
    });
    if (!calls.length) break;

    for (const raw of calls) {
      const call = asRecord(raw);
      const synthflowCallId =
        extractCallId(raw) ||
        pickString(call, ["call_id", "callId", "id"]) ||
        "";
      if (!synthflowCallId || seen.has(synthflowCallId)) {
        skipped += 1;
        continue;
      }
      seen.add(synthflowCallId);

      const fromNumber = normalizePhone(
        pickString(call, ["phone_number_from", "from_number", "fromNumber", "caller"]),
      );
      const toNumber = normalizePhone(
        pickString(call, ["phone_number_to", "to_number", "toNumber"]) ||
          env.SYNTHFLOW_PHONE_NUMBER,
      );
      const transcript = pickString(call, ["transcript"]);
      const summary =
        pickString(call, ["summary", "call_summary"]) ||
        (transcript ? transcript.slice(0, 500) : "");
      const endCallReason = pickString(call, ["end_call_reason", "endCallReason"]);
      const status = mapSynthflowStatus(pickString(call, ["status", "call_status"]) || "completed");
      const durationSeconds = parseDurationSeconds(call.duration ?? call.duration_seconds);
      const startedAt =
        parseCallTimestamp(call.start_time ?? call.started_at ?? call.created_at) || undefined;
      const endedAt =
        parseCallTimestamp(call.end_time ?? call.ended_at) ||
        (status === "COMPLETED" || status === "FAILED" || status === "CANCELLED"
          ? new Date()
          : undefined);

      let recordingUrl =
        pickString(call, ["recording_url", "recordingUrl", "recording"]) ||
        extractRecordingUrlFromCallPayload(raw) ||
        "";
      if (recordingUrl && !isPlayableRecordingUrl(recordingUrl)) {
        recordingUrl = "";
      }
      if (!recordingUrl) {
        recordingUrl = (await fetchCallRecordingUrl(synthflowCallId)) || "";
        if (!isPlayableRecordingUrl(recordingUrl)) recordingUrl = "";
      }

      const patient = fromNumber ? await findPatientByPhone(fromNumber) : null;
      const lead = asRecord(call.lead);
      const callerName =
        pickString(call, ["caller_name", "patient_name", "name"]) ||
        pickString(lead, ["name", "full_name", "patient_name"]) ||
        patient?.fullName ||
        "";

      const existing = await prisma.voiceCall.findUnique({
        where: { synthflowCallId },
        select: {
          id: true,
          doctorUserId: true,
          patientId: true,
          appointmentId: true,
          transcript: true,
          summary: true,
          recordingUrl: true,
          durationSeconds: true,
          endCallReason: true,
          callerName: true,
        },
      });

      const data: Prisma.VoiceCallUncheckedCreateInput = {
        synthflowCallId,
        direction: "INBOUND",
        status,
        fromNumber: fromNumber || "",
        toNumber: toNumber || "",
        callerName: callerName || existing?.callerName || "",
        patientId: existing?.patientId ?? patient?.id ?? null,
        // Preserve booking-linked doctor/appointment; otherwise attribute to clinic doctor.
        doctorUserId: existing?.doctorUserId ?? clinicDoctorId,
        appointmentId: existing?.appointmentId ?? null,
        modelId: agentId,
        transcript: transcript || existing?.transcript || "",
        summary: summary || existing?.summary || "",
        recordingUrl:
          (recordingUrl || existing?.recordingUrl || null) &&
          isPlayableRecordingUrl(recordingUrl || existing?.recordingUrl)
            ? recordingUrl || existing?.recordingUrl || null
            : null,
        durationSeconds: durationSeconds ?? existing?.durationSeconds ?? null,
        endCallReason: endCallReason || existing?.endCallReason || "",
        metadata: {
          source: "synthflow_historical_sync",
          syncedAt: new Date().toISOString(),
        } as Prisma.InputJsonValue,
        rawPayload: call as Prisma.InputJsonValue,
        ...(startedAt ? { startedAt } : {}),
        ...(endedAt ? { endedAt } : {}),
      };

      if (existing) {
        await prisma.voiceCall.update({
          where: { id: existing.id },
          data: {
            ...data,
            // Never invent transcript/recording — only fill blanks.
            transcript: existing.transcript?.trim()
              ? existing.transcript
              : data.transcript,
            summary: existing.summary?.trim() ? existing.summary : data.summary,
            recordingUrl: isPlayableRecordingUrl(existing.recordingUrl)
              ? existing.recordingUrl
              : data.recordingUrl,
          },
        });
        updated += 1;
      } else {
        await prisma.voiceCall.create({ data });
        imported += 1;
      }
    }

    if (calls.length < 50) break;
  }

  return {
    imported,
    updated,
    skipped,
    totalSeen: seen.size,
    message: `Synced ${seen.size} Synthflow call${seen.size === 1 ? "" : "s"} (${imported} new, ${updated} updated).`,
  };
}
