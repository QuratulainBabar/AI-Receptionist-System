import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import crypto from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../utils/AppError.js";
import { normalizePhone } from "../utils/phone.js";
import {
  findOrCreatePatientForVoice,
  registerPatientFromPhone,
} from "./voice-patient.service.js";
import { findPatientByPhone } from "./patient-phone.service.js";

const RUN = `dedupe-${Date.now().toString(36)}`;
const PHONE_A = `55501${String(Date.now()).slice(-5)}`; // 10 digits
const PHONE_B = `55502${String(Date.now()).slice(-5)}`;

const createdIds: string[] = [];

async function cleanup() {
  if (!createdIds.length) return;
  await prisma.patientPhoneIdentity.deleteMany({ where: { userId: { in: createdIds } } });
  await prisma.patientMedicalHistory.deleteMany({ where: { userId: { in: createdIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdIds } } });
  createdIds.length = 0;
}

describe("patient phone dedupe", () => {
  before(async () => {
    // Ensure schema is available (migration applied).
    await prisma.$queryRaw`SELECT 1 FROM patient_phone_identities LIMIT 1`;
  });

  after(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it("reuses an existing patient for the same mobile (format variants)", async () => {
    const first = await registerPatientFromPhone({
      fullName: `${RUN} Alpha`,
      phone: PHONE_A,
    });
    createdIds.push(first.id);

    const second = await findOrCreatePatientForVoice({
      phone: `(${PHONE_A.slice(0, 3)}) ${PHONE_A.slice(3, 6)}-${PHONE_A.slice(6)}`,
      fullName: `${RUN} Alpha`,
      allowCreate: true,
    });

    assert.ok(second);
    assert.equal(second!.id, first.id);
    assert.equal(normalizePhone(second!.phone), normalizePhone(PHONE_A));

    const byPlusOne = await findPatientByPhone(`+1${PHONE_A}`);
    assert.ok(byPlusOne);
    assert.equal(byPlusOne!.id, first.id);
  });

  it("creates a new patient only when the phone is new", async () => {
    const patient = await findOrCreatePatientForVoice({
      phone: PHONE_B,
      fullName: `${RUN} Beta`,
      allowCreate: true,
    });
    assert.ok(patient);
    createdIds.push(patient!.id);

    const again = await registerPatientFromPhone({
      fullName: `${RUN} Beta Again`,
      phone: `+1${PHONE_B}`,
    });
    assert.equal(again.id, patient!.id);
  });

  it("rejects invalid phone numbers", async () => {
    await assert.rejects(
      () => registerPatientFromPhone({ fullName: `${RUN} Bad`, phone: "123" }),
      (error: unknown) => error instanceof AppError && error.statusCode === 400,
    );

    const missing = await findOrCreatePatientForVoice({
      phone: "not-a-phone",
      fullName: `${RUN} Bad`,
      allowCreate: true,
    });
    assert.equal(missing, null);
  });

  it("links repeated bookings to the same patient id", async () => {
    const phone = `55503${String(Date.now()).slice(-5)}`;
    const bookings = await Promise.all([
      findOrCreatePatientForVoice({
        phone,
        fullName: `${RUN} Repeat`,
        allowCreate: true,
      }),
      findOrCreatePatientForVoice({
        phone: `+1${phone}`,
        fullName: `${RUN} Repeat`,
        allowCreate: true,
      }),
      registerPatientFromPhone({
        fullName: `${RUN} Repeat`,
        phone: `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}`,
      }),
    ]);

    const ids = bookings.map((row) => row?.id).filter(Boolean) as string[];
    for (const id of ids) createdIds.push(id);

    assert.equal(new Set(ids).size, 1, "all bookings must reuse one patient");

    const identity = await prisma.patientPhoneIdentity.findUnique({
      where: { userId: ids[0] },
    });
    assert.ok(identity);
    assert.equal(identity!.normalizedPhone, normalizePhone(phone));
  });

  it("does not create a second user when identity unique constraint races", async () => {
    const phone = `55504${crypto.randomBytes(2).readUInt16BE(0) % 100000}`.padEnd(10, "0").slice(0, 10);
    const [a, b] = await Promise.all([
      registerPatientFromPhone({ fullName: `${RUN} Race A`, phone }),
      registerPatientFromPhone({ fullName: `${RUN} Race B`, phone: `+1${phone}` }),
    ]);
    createdIds.push(a.id, b.id);
    assert.equal(a.id, b.id);
  });
});
