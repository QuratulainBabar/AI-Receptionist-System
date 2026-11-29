import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import crypto from "node:crypto";
import { prisma } from "../lib/prisma.js";
import {
  findOrCreatePatientForVoice,
  registerPatientFromPhone,
} from "./voice-patient.service.js";

const RUN = `vd-${Date.now().toString(36)}`;
const createdIds: string[] = [];

async function cleanup() {
  if (!createdIds.length) return;
  await prisma.patientPhoneIdentity.deleteMany({ where: { userId: { in: createdIds } } });
  await prisma.patientMedicalHistory.deleteMany({ where: { userId: { in: createdIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdIds } } });
  createdIds.length = 0;
}

describe("voice patient demographics persistence", () => {
  after(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it("saves age and blood group for a new AI patient", async () => {
    const phone = `5557${String(Date.now()).slice(-6)}`;
    const patient = await registerPatientFromPhone({
      fullName: `${RUN} New`,
      phone,
      ageOrDob: "42",
      bloodGroup: "O+",
    });
    createdIds.push(patient.id);
    const history = await prisma.patientMedicalHistory.findUnique({ where: { userId: patient.id } });
    assert.equal(history?.age, 42);
    assert.equal(history?.bloodGroup, "O+");
  });

  it("calculates age from DOB and reuses existing phone patient", async () => {
    const phone = `5558${String(Date.now()).slice(-6)}`;
    const first = await registerPatientFromPhone({
      fullName: `${RUN} Existing`,
      phone,
      ageOrDob: "30",
      bloodGroup: "A+",
    });
    createdIds.push(first.id);

    const again = await findOrCreatePatientForVoice({
      phone: `+1${phone}`,
      fullName: `${RUN} Existing`,
      allowCreate: true,
      ageOrDob: "January 15 1990",
      bloodGroup: "unknown",
    });
    assert.ok(again);
    assert.equal(again!.id, first.id);

    const history = await prisma.patientMedicalHistory.findUnique({ where: { userId: first.id } });
    // DOB → age updated; Unknown blood group must preserve A+
    assert.ok(history?.age != null && history.age >= 1);
    assert.equal(history?.bloodGroup, "A+");
  });

  it("does not invent invalid age or blood group", async () => {
    const phone = `5559${String(Date.now()).slice(-6)}`;
    const patient = await registerPatientFromPhone({
      fullName: `${RUN} Invalid`,
      phone,
      ageOrDob: "999",
      bloodGroup: "C+",
    });
    createdIds.push(patient.id);
    const history = await prisma.patientMedicalHistory.findUnique({ where: { userId: patient.id } });
    assert.equal(history?.age ?? null, null);
    assert.equal(history?.bloodGroup || "", "");
  });

  it("preserves prior values when existing patient declines details", async () => {
    const phone = `5560${crypto.randomBytes(2).readUInt16BE(0)}`.slice(0, 10).padEnd(10, "1");
    const patient = await registerPatientFromPhone({
      fullName: `${RUN} Keep`,
      phone,
      ageOrDob: "55",
      bloodGroup: "B-",
    });
    createdIds.push(patient.id);

    await findOrCreatePatientForVoice({
      phone,
      fullName: `${RUN} Keep`,
      allowCreate: true,
      ageOrDob: "I don't know",
      bloodGroup: "prefer not to say",
    });

    const history = await prisma.patientMedicalHistory.findUnique({ where: { userId: patient.id } });
    assert.equal(history?.age, 55);
    assert.equal(history?.bloodGroup, "B-");
  });
});
