/** Shared Age/DOB + blood-group parsing for AI voice booking (and related validation). */

export const PATIENT_BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
export type PatientBloodGroup = (typeof PATIENT_BLOOD_GROUPS)[number];

const BLOOD_GROUP_SET = new Set<string>(PATIENT_BLOOD_GROUPS);

const UNKNOWN_TOKENS = new Set([
  "",
  "unknown",
  "n/a",
  "na",
  "none",
  "null",
  "no",
  "nope",
  "prefer not to say",
  "i don't know",
  "i dont know",
  "don't know",
  "dont know",
  "do not know",
  "not sure",
  "unsure",
  "skip",
  "declined",
  "no thanks",
  "rather not say",
]);

const SPOKEN_DIGITS: Record<string, string> = {
  zero: "0",
  oh: "0",
  o: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
};

const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

function normalizeUnknownish(value: string | null | undefined) {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^\w\s+/.-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isDeclinedDemographic(value: string | null | undefined) {
  const normalized = normalizeUnknownish(value);
  if (!normalized) return true;
  if (UNKNOWN_TOKENS.has(normalized)) return true;
  if (/^(i\s+)?(do\s+not|don't|dont)\s+know/.test(normalized)) return true;
  if (/^(i\s+)?prefer\s+not/.test(normalized)) return true;
  return false;
}

function spokenWordsToDigitString(value: string) {
  const tokens = value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  let out = "";
  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      out += token;
      continue;
    }
    const mapped = SPOKEN_DIGITS[token];
    if (mapped) out += mapped;
  }
  return out;
}

function ageFromBirthDate(year: number, monthIndex: number, day: number, now = new Date()) {
  if (!Number.isInteger(year) || year < 1900 || year > now.getFullYear()) return null;
  if (monthIndex < 0 || monthIndex > 11) return null;
  if (day < 1 || day > 31) return null;
  const birth = new Date(year, monthIndex, day);
  if (
    Number.isNaN(birth.getTime()) ||
    birth.getFullYear() !== year ||
    birth.getMonth() !== monthIndex ||
    birth.getDate() !== day
  ) {
    return null;
  }
  let age = now.getFullYear() - year;
  const beforeBirthday =
    now.getMonth() < monthIndex || (now.getMonth() === monthIndex && now.getDate() < day);
  if (beforeBirthday) age -= 1;
  if (age < 1 || age > 130) return null;
  return age;
}

function parseNumericAge(raw: string) {
  const digitBlob = spokenWordsToDigitString(raw) || raw.replace(/[^\d]/g, "");
  if (!digitBlob) return null;
  // Prefer a standalone small age (1–3 digits) over a full DOB digit string.
  const ageMatch = raw.match(/\b(\d{1,3})\b/);
  const candidate = ageMatch ? Number(ageMatch[1]) : Number(digitBlob);
  if (!Number.isInteger(candidate) || candidate < 1 || candidate > 130) return null;
  return candidate;
}

function parseDobToAge(raw: string, now = new Date()) {
  const cleaned = raw.trim().toLowerCase().replace(/(\d+)(st|nd|rd|th)/gi, "$1");

  // ISO / numeric: YYYY-MM-DD, YYYY/MM/DD, DD/MM/YYYY, MM/DD/YYYY, DD-MM-YYYY
  const slash = cleaned.match(/\b(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})\b/);
  if (slash) {
    const a = Number(slash[1]);
    const b = Number(slash[2]);
    const c = Number(slash[3]);
    if (slash[1].length === 4) {
      return ageFromBirthDate(a, b - 1, c, now);
    }
    if (slash[3].length === 4) {
      // Ambiguous day/month: if first > 12 treat as DD/MM/YYYY, else MM/DD/YYYY.
      if (a > 12) return ageFromBirthDate(c, b - 1, a, now);
      if (b > 12) return ageFromBirthDate(c, a - 1, b, now);
      return ageFromBirthDate(c, a - 1, b, now);
    }
  }

  // Spoken / written: "January 15 1990", "15 January 1990", "born March 3rd 1988"
  const monthFirst = cleaned.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:,?\s*|\s+)(\d{4})\b/i,
  );
  if (monthFirst) {
    const month = MONTHS[monthFirst[1].toLowerCase()];
    if (month != null) return ageFromBirthDate(Number(monthFirst[3]), month, Number(monthFirst[2]), now);
  }

  const dayFirst = cleaned.match(
    /\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:,?\s*|\s+)(\d{4})\b/i,
  );
  if (dayFirst) {
    const month = MONTHS[dayFirst[2].toLowerCase()];
    if (month != null) return ageFromBirthDate(Number(dayFirst[3]), month, Number(dayFirst[1]), now);
  }

  return null;
}

/**
 * Parse spoken/typed age or date of birth into a whole-number age (1–130).
 * Returns null when unknown/declined/invalid — never invents a value.
 */
export function parseAgeOrDobToAge(value: string | null | undefined, now = new Date()): number | null {
  if (isDeclinedDemographic(value)) return null;
  const raw = (value ?? "").trim();
  if (!raw) return null;

  const fromDob = parseDobToAge(raw, now);
  if (fromDob != null) return fromDob;

  // Explicit "I am 34" / "34 years old"
  const yearsOld = raw.match(/\b(\d{1,3})\s*(?:years?\s*old|yrs?\.?|y\/?o)?\b/i);
  if (yearsOld) {
    const age = Number(yearsOld[1]);
    if (Number.isInteger(age) && age >= 1 && age <= 130) return age;
  }

  return parseNumericAge(raw);
}

/**
 * Normalize blood group to a supported value, or null when unknown/declined/invalid.
 * Never invents a group.
 */
export function parseBloodGroup(value: string | null | undefined): PatientBloodGroup | null {
  if (isDeclinedDemographic(value)) return null;
  const raw = (value ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!raw) return null;

  const compact = raw.replace("POSITIVE", "+").replace("NEGATIVE", "-").replace("POS", "+").replace("NEG", "-");

  const direct = compact.replace(/[^A-Z0-9+-]/g, "");
  if (BLOOD_GROUP_SET.has(direct)) return direct as PatientBloodGroup;

  // Spoken: "a positive", "o negative", "a b positive"
  const spoken = normalizeUnknownish(value)
    .replace(/\bpositive\b/g, "+")
    .replace(/\bnegative\b/g, "-")
    .replace(/\bpos\b/g, "+")
    .replace(/\bneg\b/g, "-")
    .replace(/\s+/g, "")
    .toUpperCase();
  if (BLOOD_GROUP_SET.has(spoken)) return spoken as PatientBloodGroup;

  return null;
}

export function isValidPatientBloodGroup(value: string | null | undefined) {
  return parseBloodGroup(value) != null;
}
