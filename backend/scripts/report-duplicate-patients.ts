/**
 * Report PATIENT users that share a normalized phone (format variants included).
 * Does NOT merge. Name-only matches are ignored by design.
 *
 * Usage: npx tsx scripts/report-duplicate-patients.ts
 */
import { prisma } from "../src/lib/prisma.js";
import { isValidPatientPhone, normalizePhone, phoneKey, phonesMatch } from "../src/utils/phone.js";

type Row = {
  id: string;
  fullName: string;
  reference: string;
  email: string;
  phone: string;
  historyPhone: string;
  createdAt: Date;
  appointmentCount: number;
};

async function main() {
  const patients = await prisma.user.findMany({
    where: { role: "PATIENT" },
    select: {
      id: true,
      fullName: true,
      reference: true,
      email: true,
      phone: true,
      createdAt: true,
      medicalHistory: { select: { phone: true } },
      _count: { select: { patientAppointments: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const rows: Row[] = patients.map((p) => ({
    id: p.id,
    fullName: p.fullName,
    reference: p.reference,
    email: p.email,
    phone: p.phone,
    historyPhone: p.medicalHistory?.phone ?? "",
    createdAt: p.createdAt,
    appointmentCount: p._count.patientAppointments,
  }));

  const groups = new Map<string, Row[]>();

  for (const row of rows) {
    const raw = row.historyPhone || row.phone;
    const normalized = normalizePhone(raw);
    if (!isValidPatientPhone(normalized)) continue;
    const key = phoneKey(normalized).slice(-10);
    const list = groups.get(key) ?? [];
    // Only attach if phonesMatch at least one member (or empty group).
    if (!list.length || list.some((other) => phonesMatch(other.historyPhone || other.phone, raw))) {
      list.push(row);
      groups.set(key, list);
    }
  }

  const duplicates = [...groups.entries()]
    .map(([key, members]) => {
      const unique = new Map<string, Row>();
      for (const m of members) unique.set(m.id, m);
      return { phoneKeyLast10: key, patients: [...unique.values()] };
    })
    .filter((g) => g.patients.length > 1)
    .sort((a, b) => b.patients.length - a.patients.length);

  const identityCount = await prisma.patientPhoneIdentity.count();
  const patientsWithoutIdentity = await prisma.user.count({
    where: {
      role: "PATIENT",
      patientPhoneIdentity: null,
      OR: [{ phone: { not: "" } }, { medicalHistory: { phone: { not: "" } } }],
    },
  });

  console.log(
    JSON.stringify(
      {
        summary: {
          totalPatients: patients.length,
          duplicatePhoneGroups: duplicates.length,
          duplicatePatientRows: duplicates.reduce((n, g) => n + g.patients.length, 0),
          phoneIdentities: identityCount,
          patientsWithPhoneMissingIdentity: patientsWithoutIdentity,
          note: "Do not merge by name alone. Prefer linking appointments to the oldest patient per phone, then deactivate leftovers after clinical review.",
        },
        duplicates: duplicates.map((g) => ({
          phoneKeyLast10: g.phoneKeyLast10,
          preferredPatientId: g.patients[0]?.id,
          patients: g.patients.map((p) => ({
            id: p.id,
            reference: p.reference,
            fullName: p.fullName,
            email: p.email,
            phone: normalizePhone(p.historyPhone || p.phone),
            createdAt: p.createdAt.toISOString(),
            appointmentCount: p.appointmentCount,
          })),
        })),
      },
      null,
      2,
    ),
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
