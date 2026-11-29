import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prisma } from "../lib/prisma.js";
import { handleReportEmergencyAction } from "./emergency-escalation.service.js";

describe("handleReportEmergencyAction", () => {
  it("logs an emergency record and returns caller advice without booking", async () => {
    const result = await handleReportEmergencyAction({
      reason: "Severe chest pain right now",
      patient_name: "Test Caller",
      phone: "",
      doctor_id: "",
    });

    assert.equal(result.success, true);
    assert.equal(result.emergency_logged, true);
    assert.ok(result.emergency_id);
    assert.equal(result.emergency_number, "911");
    assert.match(result.message, /call 911/i);
    assert.match(result.message, /Do not wait for an appointment/i);

    const row = await prisma.emergencyEscalation.findUnique({
      where: { id: result.emergency_id! },
    });
    assert.ok(row);
    assert.equal(row!.reason, "Severe chest pain right now");
    assert.ok(
      row!.status === "NOTIFIED" || row!.status === "NOTIFICATION_FAILED",
      `unexpected status ${row!.status}`,
    );

    // Cleanup test artifact
    await prisma.doctorNotification
      .deleteMany({ where: { eventType: "emergency", relatedId: result.emergency_id! } })
      .catch(() => undefined);
    await prisma.emergencyEscalation.delete({ where: { id: result.emergency_id! } }).catch(() => undefined);
  });
});
