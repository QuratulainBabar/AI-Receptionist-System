import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";

export type ClinicType = "physical" | "virtual" | "both";

export type ClinicHourDay = {
  day: string;
  closed: boolean;
  openTime: string;
  closeTime: string;
};

export type ClinicKnowledgeBasePayload = {
  clinicType: ClinicType;
  clinicHours: ClinicHourDay[];
  insuranceProviders: string[];
  address: {
    line1: string;
    line2: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
  };
  latitude: number | null;
  longitude: number | null;
  /** Google Maps directions URL when a pin is saved (no API key required to open). */
  mapsDirectionsUrl: string | null;
  directions: string;
  availableServices: string[];
  updatedAt: string | null;
};

export type ClinicKnowledgeBaseInput = {
  clinicType: ClinicType;
  clinicHours: ClinicHourDay[];
  insuranceProviders: string[];
  address: {
    line1: string;
    line2: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
  };
  latitude: number | null;
  longitude: number | null;
  directions: string;
  availableServices: string[];
};

const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function defaultClinicHours(): ClinicHourDay[] {
  return WEEKDAYS.map((day) => ({
    day,
    closed: day === "Saturday" || day === "Sunday",
    openTime: "09:00",
    closeTime: "17:00",
  }));
}

function trimText(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function normalizeStringList(values: unknown, maxItems: number, maxLen: number) {
  if (!Array.isArray(values)) return [] as string[];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const item = trimText(raw, maxLen);
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeClinicHours(raw: unknown): ClinicHourDay[] {
  const defaults = defaultClinicHours();
  if (!Array.isArray(raw)) return defaults;

  const byDay = new Map<string, ClinicHourDay>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const day = trimText(row.day, 20);
    if (!WEEKDAYS.includes(day as (typeof WEEKDAYS)[number])) continue;

    const closed = Boolean(row.closed);
    let openTime = trimText(row.openTime, 5) || "09:00";
    let closeTime = trimText(row.closeTime, 5) || "17:00";
    if (!TIME_RE.test(openTime)) openTime = "09:00";
    if (!TIME_RE.test(closeTime)) closeTime = "17:00";

    byDay.set(day, { day, closed, openTime, closeTime });
  }

  return defaults.map((fallback) => byDay.get(fallback.day) ?? fallback);
}

function assertValidHours(hours: ClinicHourDay[]) {
  for (const row of hours) {
    if (row.closed) continue;
    if (!TIME_RE.test(row.openTime) || !TIME_RE.test(row.closeTime)) {
      throw new AppError(400, `Invalid open/close time for ${row.day}.`);
    }
    if (row.openTime >= row.closeTime) {
      throw new AppError(400, `${row.day}: opening time must be before closing time.`);
    }
  }
}

function normalizeCoordinate(value: unknown, kind: "latitude" | "longitude"): number | null {
  if (value == null || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    throw new AppError(400, `Invalid ${kind}.`);
  }
  if (kind === "latitude" && (num < -90 || num > 90)) {
    throw new AppError(400, "Latitude must be between -90 and 90.");
  }
  if (kind === "longitude" && (num < -180 || num > 180)) {
    throw new AppError(400, "Longitude must be between -180 and 180.");
  }
  return Math.round(num * 1e7) / 1e7;
}

export function buildMapsDirectionsUrl(latitude: number | null, longitude: number | null) {
  if (latitude == null || longitude == null) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`;
}

function toPayload(row: {
  clinicType: string;
  clinicHours: Prisma.JsonValue | null;
  insuranceProviders: string[];
  addressLine1: string;
  addressLine2: string;
  addressCity: string;
  addressState: string;
  addressPostalCode: string;
  addressCountry: string;
  latitude: number | null;
  longitude: number | null;
  directions: string;
  availableServices: string[];
  updatedAt: Date;
} | null): ClinicKnowledgeBasePayload {
  const clinicType =
    row?.clinicType === "virtual" || row?.clinicType === "both" || row?.clinicType === "physical"
      ? row.clinicType
      : "physical";

  const latitude = row?.latitude ?? null;
  const longitude = row?.longitude ?? null;

  return {
    clinicType,
    clinicHours: normalizeClinicHours(row?.clinicHours ?? null),
    insuranceProviders: row?.insuranceProviders ?? [],
    address: {
      line1: row?.addressLine1 ?? "",
      line2: row?.addressLine2 ?? "",
      city: row?.addressCity ?? "",
      state: row?.addressState ?? "",
      postalCode: row?.addressPostalCode ?? "",
      country: row?.addressCountry ?? "",
    },
    latitude,
    longitude,
    mapsDirectionsUrl: buildMapsDirectionsUrl(latitude, longitude),
    directions: row?.directions ?? "",
    availableServices: row?.availableServices ?? [],
    updatedAt: row?.updatedAt?.toISOString() ?? null,
  };
}

async function assertDoctorUser(doctorUserId: string) {
  const user = await prisma.user.findUnique({
    where: { id: doctorUserId },
    select: { id: true, role: true, isActive: true },
  });
  if (!user || user.role !== "DOCTOR" || !user.isActive) {
    throw new AppError(403, "Clinic knowledge base is only available for active doctor accounts.");
  }
}

export async function getClinicKnowledgeBase(
  doctorUserId: string,
): Promise<ClinicKnowledgeBasePayload> {
  await assertDoctorUser(doctorUserId);
  const row = await prisma.clinicKnowledgeBase.findUnique({
    where: { doctorUserId },
  });
  return toPayload(row);
}

/** Public location snippet for patient-facing doctor pages (no inventing coords). */
export async function getPublicClinicLocation(doctorUserId: string) {
  const row = await prisma.clinicKnowledgeBase.findUnique({
    where: { doctorUserId },
    select: {
      clinicType: true,
      latitude: true,
      longitude: true,
      addressLine1: true,
      addressCity: true,
      addressState: true,
      addressCountry: true,
    },
  });
  if (!row) {
    return {
      clinicType: null as ClinicType | null,
      latitude: null as number | null,
      longitude: null as number | null,
      mapsDirectionsUrl: null as string | null,
      formattedAddress: "",
    };
  }

  const clinicType =
    row.clinicType === "virtual" || row.clinicType === "both" || row.clinicType === "physical"
      ? row.clinicType
      : ("physical" as ClinicType);

  const showPin = clinicType === "physical" || clinicType === "both";
  const latitude = showPin ? row.latitude : null;
  const longitude = showPin ? row.longitude : null;
  const formattedAddress = [row.addressLine1, row.addressCity, row.addressState, row.addressCountry]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ");

  return {
    clinicType,
    latitude,
    longitude,
    mapsDirectionsUrl: buildMapsDirectionsUrl(latitude, longitude),
    formattedAddress,
  };
}

export async function updateClinicKnowledgeBase(
  doctorUserId: string,
  input: ClinicKnowledgeBaseInput,
): Promise<ClinicKnowledgeBasePayload> {
  await assertDoctorUser(doctorUserId);

  const clinicType = input.clinicType;
  if (clinicType !== "physical" && clinicType !== "virtual" && clinicType !== "both") {
    throw new AppError(400, "Clinic type must be physical, virtual, or both.");
  }

  const clinicHours = normalizeClinicHours(input.clinicHours);
  assertValidHours(clinicHours);

  const insuranceProviders = normalizeStringList(input.insuranceProviders, 50, 120);
  const availableServices = normalizeStringList(input.availableServices, 50, 120);

  const address = {
    line1: trimText(input.address?.line1, 200),
    line2: trimText(input.address?.line2, 200),
    city: trimText(input.address?.city, 100),
    state: trimText(input.address?.state, 100),
    postalCode: trimText(input.address?.postalCode, 32),
    country: trimText(input.address?.country, 100),
  };
  const directions = trimText(input.directions, 2000);

  let latitude = normalizeCoordinate(input.latitude, "latitude");
  let longitude = normalizeCoordinate(input.longitude, "longitude");

  // Pin is optional for virtual clinics; also optional for physical/both.
  // Coords must be both set or both cleared.
  if ((latitude == null) !== (longitude == null)) {
    throw new AppError(400, "Latitude and longitude must both be set or both be empty.");
  }

  // Virtual clinics may clear the pin; do not invent coordinates.
  if (clinicType === "virtual" && (latitude == null || longitude == null)) {
    latitude = null;
    longitude = null;
  }

  const data = {
    clinicType,
    clinicHours: clinicHours as unknown as Prisma.InputJsonValue,
    insuranceProviders,
    addressLine1: address.line1,
    addressLine2: address.line2,
    addressCity: address.city,
    addressState: address.state,
    addressPostalCode: address.postalCode,
    addressCountry: address.country,
    latitude,
    longitude,
    directions,
    availableServices,
  };

  const row = await prisma.clinicKnowledgeBase.upsert({
    where: { doctorUserId },
    create: {
      doctorUserId,
      ...data,
    },
    update: data,
  });

  return toPayload(row);
}

const CONTACT_CLINIC =
  "I do not have that information saved for this clinic yet. Please contact the clinic directly for the latest details.";

function clinicTypeLabel(type: ClinicType) {
  switch (type) {
    case "virtual":
      return "Virtual (telehealth / remote visits)";
    case "both":
      return "Both in-person and virtual visits";
    default:
      return "Physical (in-person visits)";
  }
}

function formatHoursLine(row: ClinicHourDay) {
  if (row.closed) return `${row.day}: Closed`;
  return `${row.day}: ${row.openTime} to ${row.closeTime}`;
}

function formatAddressLines(address: ClinicKnowledgeBasePayload["address"]) {
  return [
    address.line1,
    address.line2,
    [address.city, address.state, address.postalCode].filter(Boolean).join(", "),
    address.country,
  ]
    .map((part) => part.trim())
    .filter(Boolean);
}

function hasSavedKnowledgeRow(payload: ClinicKnowledgeBasePayload) {
  return Boolean(payload.updatedAt);
}

/**
 * Prompt block for Synthflow sync — verified DB fields only; never invents blanks.
 */
export function formatClinicKnowledgePromptBlock(payload: ClinicKnowledgeBasePayload) {
  const lines: string[] = [
    "## Clinic Knowledge Base (source of truth — My Clinic → Knowledge Base)",
    "Use ONLY these verified fields when answering clinic hours, insurance, address, directions, or services.",
    "If a field says not saved / none, say the caller should contact the clinic. Never invent missing details.",
    `Clinic type: ${clinicTypeLabel(payload.clinicType)}`,
  ];

  if (!hasSavedKnowledgeRow(payload)) {
    lines.push(
      "Status: No Knowledge Base has been saved yet.",
      "For hours, insurance, address, directions, or services: tell the caller to contact the clinic.",
      "Prefer calling get_clinic_info during the call so answers stay live.",
    );
    return lines.join("\n");
  }

  const openDays = payload.clinicHours.filter((row) => !row.closed);
  lines.push(
    "Clinic hours (front-desk hours — not the same as bookable appointment slots):",
    ...(payload.clinicHours.length
      ? payload.clinicHours.map(formatHoursLine)
      : ["Clinic hours: not saved"]),
    openDays.length === 0 ? "Note: every weekday is marked Closed in the saved hours." : "",
  );

  lines.push(
    payload.insuranceProviders.length
      ? `Accepted insurance: ${payload.insuranceProviders.join(", ")}`
      : "Accepted insurance: not saved",
  );

  if (payload.clinicType === "virtual") {
    lines.push(
      "Physical street address: not required for this virtual clinic.",
      "Do not invent a street address for a virtual clinic.",
    );
    const addressLines = formatAddressLines(payload.address);
    if (addressLines.length) {
      lines.push(`Optional address on file: ${addressLines.join(", ")}`);
    }
  } else {
    const addressLines = formatAddressLines(payload.address);
    lines.push(
      addressLines.length
        ? `Clinic address: ${addressLines.join(", ")}`
        : "Clinic address: not saved",
    );
    if (payload.latitude != null && payload.longitude != null) {
      lines.push(
        `Map pin saved: yes (${payload.latitude}, ${payload.longitude}). Do not read coordinates aloud unless asked. Directions URL is for staff/patients online — do not invent GPS steps.`,
      );
    } else {
      lines.push("Map pin saved: no");
    }
  }

  lines.push(
    payload.directions.trim()
      ? `Directions / landmarks: ${payload.directions.trim()}`
      : "Directions / landmarks: not saved",
    payload.availableServices.length
      ? `Available services: ${payload.availableServices.join(", ")}`
      : "Available services: not saved",
    "",
    "## How to use clinic knowledge",
    "- When the caller asks about hours, insurance, address, directions, or services: call get_clinic_info (topic=hours|insurance|address|directions|services|all) and say the response message EXACTLY.",
    "- Never invent an insurer, hour, address, landmark, or service that is not in the tool response or this block.",
    "- Bookable appointment times still come only from check_doctor_availability — clinic hours here are front-desk hours only.",
  );

  return lines.filter((line) => line !== undefined).join("\n");
}

export type ClinicInfoTopic =
  | "hours"
  | "insurance"
  | "address"
  | "directions"
  | "services"
  | "all";

function normalizeTopic(raw: string): ClinicInfoTopic {
  const value = raw.trim().toLowerCase();
  if (value.includes("hour") || value.includes("open") || value.includes("close")) return "hours";
  if (value.includes("insur")) return "insurance";
  if (value.includes("address") || value.includes("location") || value.includes("where")) {
    return "address";
  }
  if (value.includes("direction") || value.includes("park") || value.includes("landmark")) {
    return "directions";
  }
  if (value.includes("service") || value.includes("offer")) return "services";
  if (!value || value === "all" || value.includes("clinic") || value.includes("info")) return "all";
  return "all";
}

function spokenHours(payload: ClinicKnowledgeBasePayload) {
  if (!hasSavedKnowledgeRow(payload)) return CONTACT_CLINIC;
  const lines = payload.clinicHours.map(formatHoursLine);
  if (!lines.length) return CONTACT_CLINIC;
  return `Our clinic hours are: ${lines.join("; ")}. These are front-desk hours; appointment times come from open booking slots.`;
}

function spokenInsurance(payload: ClinicKnowledgeBasePayload) {
  if (!hasSavedKnowledgeRow(payload) || !payload.insuranceProviders.length) return CONTACT_CLINIC;
  return `We currently have these accepted insurance providers on file: ${payload.insuranceProviders.join(", ")}.`;
}

function spokenAddress(payload: ClinicKnowledgeBasePayload) {
  if (!hasSavedKnowledgeRow(payload)) return CONTACT_CLINIC;
  if (payload.clinicType === "virtual") {
    const addressLines = formatAddressLines(payload.address);
    if (!addressLines.length) {
      return "This clinic offers virtual visits. I do not have a physical street address saved. Please contact the clinic if you need more details.";
    }
    return `This clinic offers virtual visits. An optional address on file is ${addressLines.join(", ")}.`;
  }
  const addressLines = formatAddressLines(payload.address);
  if (!addressLines.length) return CONTACT_CLINIC;
  return `The clinic address on file is ${addressLines.join(", ")}.`;
}

function spokenDirections(payload: ClinicKnowledgeBasePayload) {
  if (!hasSavedKnowledgeRow(payload)) return CONTACT_CLINIC;
  const parts: string[] = [];
  if (payload.clinicType !== "virtual") {
    const addressLines = formatAddressLines(payload.address);
    if (addressLines.length) parts.push(`Address: ${addressLines.join(", ")}.`);
  }
  if (payload.directions.trim()) {
    parts.push(payload.directions.trim());
  }
  if (!parts.length) return CONTACT_CLINIC;
  return parts.join(" ");
}

function spokenServices(payload: ClinicKnowledgeBasePayload) {
  if (!hasSavedKnowledgeRow(payload) || !payload.availableServices.length) return CONTACT_CLINIC;
  return `Available services on file: ${payload.availableServices.join(", ")}.`;
}

function spokenAll(payload: ClinicKnowledgeBasePayload) {
  if (!hasSavedKnowledgeRow(payload)) {
    return `I do not have clinic hours, insurance, address, directions, or services saved yet. ${CONTACT_CLINIC}`;
  }
  const chunks = [
    `This is a ${clinicTypeLabel(payload.clinicType).toLowerCase()} clinic.`,
    spokenHours(payload),
    spokenInsurance(payload),
    spokenAddress(payload),
    spokenDirections(payload),
    spokenServices(payload),
  ].filter((part) => part && part !== CONTACT_CLINIC);

  const missingHints: string[] = [];
  if (!payload.clinicHours.some((row) => !row.closed) && !payload.clinicHours.length) {
    missingHints.push("hours");
  }
  if (!payload.insuranceProviders.length) missingHints.push("insurance");
  if (payload.clinicType !== "virtual" && !formatAddressLines(payload.address).length) {
    missingHints.push("address");
  }
  if (!payload.directions.trim()) missingHints.push("directions");
  if (!payload.availableServices.length) missingHints.push("services");

  let message = chunks.join(" ");
  if (missingHints.length) {
    message += ` For ${missingHints.join(", ")}, please contact the clinic directly.`;
  }
  return message.trim() || CONTACT_CLINIC;
}

export type ClinicInfoActionResult = {
  success: boolean;
  topic: ClinicInfoTopic;
  clinic_type: ClinicType | null;
  has_saved_knowledge: boolean;
  message: string;
  spoken_summary: string;
};

/**
 * Synthflow custom action: live Knowledge Base lookup from the clinic doctor account.
 */
export async function handleGetClinicInfoAction(body: unknown): Promise<ClinicInfoActionResult> {
  const root =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const custom =
    root.custom_variables && typeof root.custom_variables === "object"
      ? (root.custom_variables as Record<string, unknown>)
      : root.customVariables && typeof root.customVariables === "object"
        ? (root.customVariables as Record<string, unknown>)
        : {};

  const topicRaw =
    (typeof root.topic === "string" && root.topic) ||
    (typeof root.info_topic === "string" && root.info_topic) ||
    (typeof custom.topic === "string" && custom.topic) ||
    "all";
  const topic = normalizeTopic(String(topicRaw));

  const { getClinicDoctorUserId } = await import("./clinic-doctor.service.js");
  const doctorUserId =
    (typeof root.doctor_id === "string" && root.doctor_id.trim()) ||
    (typeof custom.doctor_id === "string" && custom.doctor_id.trim()) ||
    (await getClinicDoctorUserId()) ||
    "";

  if (!doctorUserId) {
    const message = CONTACT_CLINIC;
    return {
      success: true,
      topic,
      clinic_type: null,
      has_saved_knowledge: false,
      message,
      spoken_summary: message,
    };
  }

  let payload: ClinicKnowledgeBasePayload;
  try {
    payload = await getClinicKnowledgeBase(doctorUserId);
  } catch {
    const message = CONTACT_CLINIC;
    return {
      success: true,
      topic,
      clinic_type: null,
      has_saved_knowledge: false,
      message,
      spoken_summary: message,
    };
  }

  let message: string;
  switch (topic) {
    case "hours":
      message = spokenHours(payload);
      break;
    case "insurance":
      message = spokenInsurance(payload);
      break;
    case "address":
      message = spokenAddress(payload);
      break;
    case "directions":
      message = spokenDirections(payload);
      break;
    case "services":
      message = spokenServices(payload);
      break;
    default:
      message = spokenAll(payload);
  }

  return {
    success: true,
    topic,
    clinic_type: payload.clinicType,
    has_saved_knowledge: hasSavedKnowledgeRow(payload),
    message,
    spoken_summary: message,
  };
}
