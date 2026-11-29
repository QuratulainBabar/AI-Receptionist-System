import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import {
  addCivilDays,
  civilDateKey,
  weekdayNameForCivilDate,
} from "../utils/clinic-time.js";
import {
  listAppointmentsForDoctor,
  type PublicAppointment,
} from "./appointments.service.js";
import { listPatientsForDoctor } from "./doctor-patients.service.js";
import {
  listNotificationsForDoctor,
  type PublicDoctorNotification,
} from "./notifications.service.js";
import { getCurrentSubscriptionForUser } from "./subscription.service.js";

export type DoctorDashboardAppointment = PublicAppointment & {
  patientAge: number | null;
  patientGender: string;
};

export type DoctorDashboardInsights = {
  awaitingConfirmCount: number;
  followUpNeededCount: number;
  scheduleConflictCount: number;
};

export type DoctorDashboardRecentPatient = {
  id: string;
  name: string;
  age: number | null;
  gender: string;
  lastVisit: string;
  condition: string;
  isActive: boolean;
};

export type DoctorDashboardClinicHealth = {
  /** Share of resolved visits that are confirmed or completed. Null when none resolved. */
  confirmationRatePercent: number | null;
  /** Past confirmed visits never completed, as a share of past due visits. Null when none past due. */
  noShowRatePercent: number | null;
  /** Wait-time is not tracked in the database. Always null. */
  avgWaitMinutes: number | null;
  /** Doctor profile rating when at least one review exists. */
  patientSatisfaction: { rating: number; reviews: number } | null;
};

export type ChartPoint = { label: string; value: number };
export type ConsultationPoint = {
  label: string;
  "In-Person": number;
  Telehealth: number;
  "Follow-up": number;
};
export type GrowthPoint = { category: string; value: number; color: string };
export type StatusPoint = { name: string; value: number; color: string };

export type DoctorDashboardCharts = {
  appointmentTrends: {
    week: ChartPoint[];
    month: ChartPoint[];
    quarter: ChartPoint[];
  };
  patientGrowth: {
    month: GrowthPoint[];
    lastMonth: GrowthPoint[];
    year: GrowthPoint[];
  };
  consultationTrends: {
    week: ConsultationPoint[];
    month: ConsultationPoint[];
  };
  appointmentStatus: StatusPoint[];
};

export type DoctorDashboard = {
  doctorName: string;
  speciality: string;
  clinic: string;
  todayVisitsCount: number;
  awaitingConfirmCount: number;
  unreadAlerts: number;
  patientsCount: number;
  insights: DoctorDashboardInsights;
  charts: DoctorDashboardCharts;
  clinicHealth: DoctorDashboardClinicHealth;
  recentPatients: DoctorDashboardRecentPatient[];
  /** All clinic appointments for the schedule date picker (sorted ascending). */
  appointments: DoctorDashboardAppointment[];
  todayAppointments: DoctorDashboardAppointment[];
  latestNotifications: PublicDoctorNotification[];
  subscription: Awaited<ReturnType<typeof getCurrentSubscriptionForUser>>;
};

const GROWTH_COLORS = {
  New: "#2563EB",
  "Follow-up": "#0D9488",
  Returning: "#10B981",
  Other: "#8B5CF6",
} as const;

const STATUS_COLORS: Record<PublicAppointment["status"], string> = {
  completed: "#10B981",
  confirmed: "#2563EB",
  pending: "#F59E0B",
  cancelled: "#EF4444",
};

const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function isActiveUpcoming(appointment: PublicAppointment, now: number) {
  if (appointment.status === "cancelled" || appointment.status === "completed") return false;
  return new Date(appointment.startsAt).getTime() >= now;
}

/** "Today" in the clinic timezone — not the server/browser local calendar day. */
function isClinicToday(appointment: PublicAppointment, todayKey = civilDateKey(new Date())) {
  if (appointment.status === "cancelled" || appointment.status === "completed") return false;
  return appointment.dateKey === todayKey;
}

function parseDurationMinutes(duration: string) {
  const match = duration.match(/(\d+)/);
  const minutes = match ? Number(match[1]) : 30;
  return Number.isFinite(minutes) && minutes > 0 ? minutes : 30;
}

/** Count overlapping pending/confirmed visits for this doctor. */
function countScheduleConflicts(appointments: PublicAppointment[]) {
  const windows = appointments
    .filter((appointment) => appointment.status === "pending" || appointment.status === "confirmed")
    .map((appointment) => {
      const start = new Date(appointment.startsAt).getTime();
      return {
        start,
        end: start + parseDurationMinutes(appointment.duration) * 60_000,
      };
    })
    .sort((a, b) => a.start - b.start);

  let conflicts = 0;
  for (let i = 0; i < windows.length; i += 1) {
    for (let j = i + 1; j < windows.length; j += 1) {
      if (windows[j]!.start >= windows[i]!.end) break;
      conflicts += 1;
    }
  }
  return conflicts;
}

/** Completed visits that still have no follow-up appointment booked. */
function countPatientsNeedingFollowUp(appointments: PublicAppointment[]) {
  const parentsWithFollowUp = new Set(
    appointments
      .map((appointment) => appointment.followUpOfId)
      .filter((id): id is string => Boolean(id)),
  );
  const patients = new Set(
    appointments
      .filter(
        (appointment) =>
          appointment.status === "completed" && !parentsWithFollowUp.has(appointment.id),
      )
      .map((appointment) => appointment.patientId),
  );
  return patients.size;
}

function weekdayOffsetFromMonday(weekday: string) {
  switch (weekday) {
    case "Monday":
      return 0;
    case "Tuesday":
      return 1;
    case "Wednesday":
      return 2;
    case "Thursday":
      return 3;
    case "Friday":
      return 4;
    case "Saturday":
      return 5;
    case "Sunday":
      return 6;
    default:
      return 0;
  }
}

function mondayOfWeek(dateKey: string) {
  const offset = weekdayOffsetFromMonday(weekdayNameForCivilDate(dateKey));
  return addCivilDays(dateKey, -offset);
}

function parseDateKey(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return { year: year!, month: month!, day: day! };
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function monthStartKey(dateKey: string) {
  const { year, month } = parseDateKey(dateKey);
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

function monthEndKey(dateKey: string) {
  const { year, month } = parseDateKey(dateKey);
  const last = daysInMonth(year, month);
  return `${year}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
}

function shiftMonth(dateKey: string, delta: number) {
  const { year, month } = parseDateKey(dateKey);
  const shifted = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

function quarterStartKey(dateKey: string) {
  const { year, month } = parseDateKey(dateKey);
  const startMonth = Math.floor((month - 1) / 3) * 3 + 1;
  return `${year}-${String(startMonth).padStart(2, "0")}-01`;
}

function yearStartKey(dateKey: string) {
  const { year } = parseDateKey(dateKey);
  return `${year}-01-01`;
}

function yearEndKey(dateKey: string) {
  const { year } = parseDateKey(dateKey);
  return `${year}-12-31`;
}

function inRange(dateKey: string, startKey: string, endKey: string) {
  return dateKey >= startKey && dateKey <= endKey;
}

function activeAppointments(appointments: PublicAppointment[]) {
  return appointments.filter((appointment) => appointment.status !== "cancelled");
}

function enumerateKeys(startKey: string, endKey: string) {
  const keys: string[] = [];
  let cursor = startKey;
  while (cursor <= endKey) {
    keys.push(cursor);
    cursor = addCivilDays(cursor, 1);
    if (keys.length > 400) break;
  }
  return keys;
}

function countByDateKey(
  appointments: PublicAppointment[],
  startKey: string,
  endKey: string,
) {
  const counts = new Map<string, number>();
  for (const appointment of appointments) {
    if (!inRange(appointment.dateKey, startKey, endKey)) continue;
    counts.set(appointment.dateKey, (counts.get(appointment.dateKey) ?? 0) + 1);
  }
  return counts;
}

export function buildAppointmentTrends(
  appointments: PublicAppointment[],
  todayKey = civilDateKey(new Date()),
): DoctorDashboardCharts["appointmentTrends"] {
  const counted = appointments.filter((row) => row.status !== "cancelled");

  const weekStart = mondayOfWeek(todayKey);
  const weekEnd = addCivilDays(weekStart, 6);
  const weekCounts = countByDateKey(counted, weekStart, weekEnd);
  const week = WEEKDAY_SHORT.map((label, index) => ({
    label,
    value: weekCounts.get(addCivilDays(weekStart, index)) ?? 0,
  }));

  const monthStart = monthStartKey(todayKey);
  const monthEnd = monthEndKey(todayKey);
  const monthCounts = countByDateKey(counted, monthStart, monthEnd);
  const month = enumerateKeys(monthStart, monthEnd).map((key) => ({
    label: String(parseDateKey(key).day),
    value: monthCounts.get(key) ?? 0,
  }));

  const qStart = quarterStartKey(todayKey);
  const qEnd = todayKey;
  const quarter: ChartPoint[] = [];
  let cursor = mondayOfWeek(qStart);
  let weekNumber = 1;
  while (cursor <= qEnd) {
    const end = addCivilDays(cursor, 6);
    const rangeEnd = end < qEnd ? end : qEnd;
    const rangeStart = cursor < qStart ? qStart : cursor;
    const value = counted.filter((row) => inRange(row.dateKey, rangeStart, rangeEnd)).length;
    quarter.push({ label: `W${weekNumber}`, value });
    cursor = addCivilDays(cursor, 7);
    weekNumber += 1;
    if (weekNumber > 20) break;
  }

  return { week, month, quarter };
}

export function buildConsultationTrends(
  appointments: PublicAppointment[],
  todayKey = civilDateKey(new Date()),
): DoctorDashboardCharts["consultationTrends"] {
  const counted = appointments.filter((row) => row.status !== "cancelled");

  function bucketForDay(dateKey: string) {
    const dayRows = counted.filter((row) => row.dateKey === dateKey);
    let inPerson = 0;
    let telehealth = 0;
    let followUp = 0;
    for (const row of dayRows) {
      if (row.isFollowUp) {
        followUp += 1;
        continue;
      }
      if (row.mode === "Video call") telehealth += 1;
      else inPerson += 1;
    }
    return { "In-Person": inPerson, Telehealth: telehealth, "Follow-up": followUp };
  }

  const weekStart = mondayOfWeek(todayKey);
  const week = WEEKDAY_SHORT.map((label, index) => ({
    label,
    ...bucketForDay(addCivilDays(weekStart, index)),
  }));

  const monthStart = monthStartKey(todayKey);
  const monthEnd = monthEndKey(todayKey);
  const month: ConsultationPoint[] = [];
  let cursor = mondayOfWeek(monthStart);
  let weekNumber = 1;
  while (cursor <= monthEnd) {
    const end = addCivilDays(cursor, 6);
    const keys = enumerateKeys(
      cursor < monthStart ? monthStart : cursor,
      end > monthEnd ? monthEnd : end,
    );
    const totals = { "In-Person": 0, Telehealth: 0, "Follow-up": 0 };
    for (const key of keys) {
      const day = bucketForDay(key);
      totals["In-Person"] += day["In-Person"];
      totals.Telehealth += day.Telehealth;
      totals["Follow-up"] += day["Follow-up"];
    }
    month.push({ label: `W${weekNumber}`, ...totals });
    cursor = addCivilDays(cursor, 7);
    weekNumber += 1;
    if (weekNumber > 8) break;
  }

  return { week, month };
}

export function buildPatientGrowth(
  appointments: PublicAppointment[],
  todayKey = civilDateKey(new Date()),
): DoctorDashboardCharts["patientGrowth"] {
  const counted = activeAppointments(appointments).slice().sort(
    (a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime(),
  );

  const firstVisitKey = new Map<string, string>();
  for (const appointment of counted) {
    if (!firstVisitKey.has(appointment.patientId)) {
      firstVisitKey.set(appointment.patientId, appointment.dateKey);
    }
  }

  function forRange(startKey: string, endKey: string): GrowthPoint[] {
    const inPeriod = counted.filter((row) => inRange(row.dateKey, startKey, endKey));
    const patientIds = [...new Set(inPeriod.map((row) => row.patientId))];

    let neu = 0;
    let followUp = 0;
    let returning = 0;
    let other = 0;

    for (const patientId of patientIds) {
      const rows = inPeriod.filter((row) => row.patientId === patientId);
      const firstKey = firstVisitKey.get(patientId);
      const isNew = Boolean(firstKey && inRange(firstKey, startKey, endKey));
      const hasFollowUp = rows.some((row) => row.isFollowUp);
      const hadPrior = counted.some(
        (row) => row.patientId === patientId && row.dateKey < startKey,
      );

      if (isNew) neu += 1;
      else if (hasFollowUp) followUp += 1;
      else if (hadPrior) returning += 1;
      else other += 1;
    }

    return [
      { category: "New", value: neu, color: GROWTH_COLORS.New },
      { category: "Follow-up", value: followUp, color: GROWTH_COLORS["Follow-up"] },
      { category: "Returning", value: returning, color: GROWTH_COLORS.Returning },
      { category: "Other", value: other, color: GROWTH_COLORS.Other },
    ];
  }

  const monthStart = monthStartKey(todayKey);
  const monthEnd = monthEndKey(todayKey);
  const lastMonthStart = shiftMonth(todayKey, -1);
  const lastMonthEnd = monthEndKey(lastMonthStart);
  const yearStart = yearStartKey(todayKey);
  const yearEnd = yearEndKey(todayKey);

  return {
    month: forRange(monthStart, monthEnd),
    lastMonth: forRange(lastMonthStart, lastMonthEnd),
    year: forRange(yearStart, yearEnd),
  };
}

export function buildAppointmentStatus(appointments: PublicAppointment[]): StatusPoint[] {
  const counts: Record<PublicAppointment["status"], number> = {
    completed: 0,
    confirmed: 0,
    pending: 0,
    cancelled: 0,
  };
  for (const appointment of appointments) {
    counts[appointment.status] += 1;
  }
  return (["completed", "confirmed", "pending", "cancelled"] as const)
    .map((status) => ({
      name: status.charAt(0).toUpperCase() + status.slice(1),
      value: counts[status],
      color: STATUS_COLORS[status],
    }))
    .filter((row) => row.value > 0);
}

export function buildClinicHealth(
  appointments: PublicAppointment[],
  profile: { rating: number; reviews: number } | null | undefined,
  now = Date.now(),
): DoctorDashboardClinicHealth {
  const resolved = appointments.filter((row) =>
    row.status === "confirmed" || row.status === "completed" || row.status === "cancelled",
  );
  const confirmedOrCompleted = resolved.filter(
    (row) => row.status === "confirmed" || row.status === "completed",
  ).length;
  const confirmationRatePercent =
    resolved.length > 0
      ? Math.round((confirmedOrCompleted / resolved.length) * 1000) / 10
      : null;

  const pastDue = appointments.filter((row) => {
    if (row.status === "cancelled" || row.status === "pending") return false;
    const end =
      new Date(row.startsAt).getTime() + parseDurationMinutes(row.duration) * 60_000;
    return end < now;
  });
  const completedPast = pastDue.filter((row) => row.status === "completed").length;
  const likelyNoShows = pastDue.filter((row) => row.status === "confirmed").length;
  const noShowDenom = completedPast + likelyNoShows;
  const noShowRatePercent =
    noShowDenom > 0 ? Math.round((likelyNoShows / noShowDenom) * 1000) / 10 : null;

  const reviews = profile?.reviews ?? 0;
  const rating = profile?.rating ?? 0;
  const patientSatisfaction =
    reviews > 0 && Number.isFinite(rating)
      ? { rating: Math.round(rating * 10) / 10, reviews }
      : null;

  return {
    confirmationRatePercent,
    noShowRatePercent,
    avgWaitMinutes: null,
    patientSatisfaction,
  };
}

function buildRecentPatients(
  patients: Awaited<ReturnType<typeof listPatientsForDoctor>>,
  appointments: PublicAppointment[],
  limit = 5,
): DoctorDashboardRecentPatient[] {
  const latestAt = new Map<string, number>();
  for (const appointment of appointments) {
    if (appointment.status === "cancelled") continue;
    const at = new Date(appointment.startsAt).getTime();
    const prev = latestAt.get(appointment.patientId) ?? 0;
    if (at > prev) latestAt.set(appointment.patientId, at);
  }

  return patients
    .map((patient) => {
      const gender = patient.gender?.trim() || "";
      return {
        id: patient.id,
        name: patient.name,
        age: patient.age ?? null,
        gender: !gender || gender === "—" ? "" : gender,
        lastVisit: patient.lastVisit,
        condition: patient.condition,
        isActive: patient.isActive,
        _sort: latestAt.get(patient.id) ?? 0,
      };
    })
    .sort((a, b) => b._sort - a._sort || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ _sort: _ignored, ...patient }) => patient);
}

export function buildDoctorDashboardCharts(
  appointments: PublicAppointment[],
  todayKey = civilDateKey(new Date()),
): DoctorDashboardCharts {
  return {
    appointmentTrends: buildAppointmentTrends(appointments, todayKey),
    patientGrowth: buildPatientGrowth(appointments, todayKey),
    consultationTrends: buildConsultationTrends(appointments, todayKey),
    appointmentStatus: buildAppointmentStatus(appointments),
  };
}

export async function getDoctorDashboard(doctorUserId: string): Promise<DoctorDashboard> {
  const doctor = await prisma.user.findUnique({
    where: { id: doctorUserId },
    include: {
      doctorProfile: {
        include: { specialty: true },
      },
    },
  });

  if (!doctor || doctor.role !== "DOCTOR" || !doctor.isActive) {
    throw new AppError(403, "Only active doctors can view the dashboard");
  }

  const now = Date.now();
  const todayKey = civilDateKey(new Date());

  const [appointments, notifications, patients, subscription] = await Promise.all([
    listAppointmentsForDoctor(doctorUserId),
    listNotificationsForDoctor(doctorUserId),
    listPatientsForDoctor(doctorUserId),
    getCurrentSubscriptionForUser(doctorUserId),
  ]);

  const patientMeta = new Map(
    patients.map((patient) => {
      const gender = patient.gender?.trim() || "";
      return [
        patient.id,
        {
          age: patient.age ?? null,
          gender: !gender || gender === "—" ? "" : gender,
        },
      ] as const;
    }),
  );

  const enriched: DoctorDashboardAppointment[] = appointments
    .slice()
    .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
    .map((appointment) => {
      const meta = patientMeta.get(appointment.patientId);
      return {
        ...appointment,
        patientAge: meta?.age ?? null,
        patientGender: meta?.gender || "",
      };
    });

  const todayAppointments = enriched.filter((appointment) =>
    isClinicToday(appointment, todayKey),
  );

  const awaitingConfirmCount = appointments.filter(
    (appointment) => appointment.status === "pending" && isActiveUpcoming(appointment, now),
  ).length;

  const insights: DoctorDashboardInsights = {
    awaitingConfirmCount,
    followUpNeededCount: countPatientsNeedingFollowUp(appointments),
    scheduleConflictCount: countScheduleConflicts(appointments),
  };

  return {
    doctorName: doctor.fullName,
    speciality: doctor.doctorProfile?.specialty.name ?? "General Medicine",
    clinic: doctor.doctorProfile?.clinic ?? "",
    todayVisitsCount: todayAppointments.length,
    awaitingConfirmCount,
    unreadAlerts: notifications.filter((note) => note.unread).length,
    patientsCount: patients.length,
    insights,
    charts: buildDoctorDashboardCharts(appointments, todayKey),
    clinicHealth: buildClinicHealth(appointments, doctor.doctorProfile, now),
    recentPatients: buildRecentPatients(patients, appointments),
    appointments: enriched,
    todayAppointments,
    latestNotifications: notifications.slice(0, 2),
    subscription,
  };
}
