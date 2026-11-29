import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildAppointmentStatus,
  buildAppointmentTrends,
  buildClinicHealth,
  buildConsultationTrends,
  buildPatientGrowth,
} from "./doctor-dashboard.service.js";
import type { PublicAppointment } from "./appointments.service.js";

function appt(
  overrides: Partial<PublicAppointment> & Pick<PublicAppointment, "id" | "patientId" | "dateKey" | "startsAt" | "status">,
): PublicAppointment {
  return {
    reference: "APT-1",
    doctorId: "doc-1",
    doctorName: "Dr Test",
    speciality: "General",
    patientName: "Patient",
    date: "Mon, 1 Jan 2026",
    time: "10:00 AM",
    duration: "30 min",
    mode: "In clinic",
    reason: "Checkup",
    source: "manual",
    notes: "",
    clinic: "Clinic",
    fee: "$50",
    createdAt: overrides.startsAt,
    followUpOfId: null,
    followUpOfReference: null,
    isFollowUp: false,
    recordRequest: null,
    invoice: null,
    ...overrides,
  };
}

describe("doctor dashboard charts", () => {
  it("builds weekly appointment trends from real dateKeys", () => {
    const trends = buildAppointmentTrends(
      [
        appt({
          id: "1",
          patientId: "p1",
          dateKey: "2026-11-23",
          startsAt: "2026-11-23T15:00:00.000Z",
          status: "confirmed",
        }),
        appt({
          id: "2",
          patientId: "p2",
          dateKey: "2026-11-23",
          startsAt: "2026-11-23T16:00:00.000Z",
          status: "completed",
        }),
        appt({
          id: "3",
          patientId: "p3",
          dateKey: "2026-11-25",
          startsAt: "2026-11-25T15:00:00.000Z",
          status: "pending",
        }),
        appt({
          id: "4",
          patientId: "p4",
          dateKey: "2026-11-25",
          startsAt: "2026-11-25T16:00:00.000Z",
          status: "cancelled",
        }),
      ],
      "2026-11-28",
    );

    assert.equal(trends.week.find((row) => row.label === "Mon")?.value, 2);
    assert.equal(trends.week.find((row) => row.label === "Wed")?.value, 1);
    assert.equal(trends.week.find((row) => row.label === "Fri")?.value, 0);
  });

  it("classifies patient growth without inventing counts", () => {
    const growth = buildPatientGrowth(
      [
        appt({
          id: "a1",
          patientId: "new-patient",
          dateKey: "2026-11-10",
          startsAt: "2026-11-10T15:00:00.000Z",
          status: "confirmed",
        }),
        appt({
          id: "a2",
          patientId: "returning",
          dateKey: "2026-10-01",
          startsAt: "2026-10-01T15:00:00.000Z",
          status: "completed",
        }),
        appt({
          id: "a3",
          patientId: "returning",
          dateKey: "2026-11-12",
          startsAt: "2026-11-12T15:00:00.000Z",
          status: "confirmed",
        }),
        appt({
          id: "a4",
          patientId: "follow",
          dateKey: "2026-10-15",
          startsAt: "2026-10-15T15:00:00.000Z",
          status: "completed",
        }),
        appt({
          id: "a5",
          patientId: "follow",
          dateKey: "2026-11-18",
          startsAt: "2026-11-18T15:00:00.000Z",
          status: "confirmed",
          isFollowUp: true,
          followUpOfId: "a4",
        }),
      ],
      "2026-11-28",
    );

    const byCategory = Object.fromEntries(growth.month.map((row) => [row.category, row.value]));
    assert.equal(byCategory.New, 1);
    assert.equal(byCategory.Returning, 1);
    assert.equal(byCategory["Follow-up"], 1);
  });

  it("returns empty status slices when there are no appointments", () => {
    assert.deepEqual(buildAppointmentStatus([]), []);
  });

  it("splits consultation modes from appointment rows", () => {
    const trends = buildConsultationTrends(
      [
        appt({
          id: "1",
          patientId: "p1",
          dateKey: "2026-11-24",
          startsAt: "2026-11-24T15:00:00.000Z",
          status: "confirmed",
          mode: "In clinic",
        }),
        appt({
          id: "2",
          patientId: "p2",
          dateKey: "2026-11-24",
          startsAt: "2026-11-24T16:00:00.000Z",
          status: "confirmed",
          mode: "Video call",
        }),
        appt({
          id: "3",
          patientId: "p3",
          dateKey: "2026-11-24",
          startsAt: "2026-11-24T17:00:00.000Z",
          status: "confirmed",
          isFollowUp: true,
          followUpOfId: "x",
        }),
      ],
      "2026-11-28",
    );

    const tue = trends.week.find((row) => row.label === "Tue");
    assert.equal(tue?.["In-Person"], 1);
    assert.equal(tue?.Telehealth, 1);
    assert.equal(tue?.["Follow-up"], 1);
  });
});

describe("doctor dashboard clinic health", () => {
  it("returns null metrics when there is no supporting data", () => {
    const health = buildClinicHealth([], null);
    assert.equal(health.confirmationRatePercent, null);
    assert.equal(health.noShowRatePercent, null);
    assert.equal(health.avgWaitMinutes, null);
    assert.equal(health.patientSatisfaction, null);
  });

  it("computes confirmation and no-show rates from appointments only", () => {
    const now = Date.parse("2026-11-28T12:00:00.000Z");
    const health = buildClinicHealth(
      [
        appt({
          id: "1",
          patientId: "p1",
          dateKey: "2026-11-20",
          startsAt: "2026-11-20T10:00:00.000Z",
          status: "completed",
        }),
        appt({
          id: "2",
          patientId: "p2",
          dateKey: "2026-11-21",
          startsAt: "2026-11-21T10:00:00.000Z",
          status: "confirmed",
        }),
        appt({
          id: "3",
          patientId: "p3",
          dateKey: "2026-11-22",
          startsAt: "2026-11-22T10:00:00.000Z",
          status: "cancelled",
        }),
      ],
      { rating: 4.6, reviews: 12 },
      now,
    );

    assert.equal(health.confirmationRatePercent, 66.7);
    assert.equal(health.noShowRatePercent, 50);
    assert.equal(health.avgWaitMinutes, null);
    assert.deepEqual(health.patientSatisfaction, { rating: 4.6, reviews: 12 });
  });

  it("hides satisfaction when the doctor has no reviews", () => {
    const health = buildClinicHealth([], { rating: 4.8, reviews: 0 });
    assert.equal(health.patientSatisfaction, null);
  });
});
