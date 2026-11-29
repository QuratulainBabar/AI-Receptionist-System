import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isValidPatientPhone,
  normalizePhone,
  phoneKey,
  phoneLookupKeys,
  phonesMatch,
  spokenPhoneToDigits,
} from "./phone.js";

describe("normalizePhone", () => {
  it("normalizes US 10-digit numbers to +1", () => {
    assert.equal(normalizePhone("(555) 123-4567"), "+15551234567");
    assert.equal(normalizePhone("5551234567"), "+15551234567");
  });

  it("keeps E.164 and spoken plus forms equivalent", () => {
    assert.equal(normalizePhone("+1 555 123 4567"), "+15551234567");
    assert.equal(normalizePhone("plus one five five five one two three four five six seven"), "+15551234567");
  });

  it("normalizes Pakistan local mobiles", () => {
    assert.equal(normalizePhone("03001234567"), "+923001234567");
  });
});

describe("isValidPatientPhone", () => {
  it("accepts normalized 10+ digit phones", () => {
    assert.equal(isValidPatientPhone("5551234567"), true);
    assert.equal(isValidPatientPhone("+15551234567"), true);
  });

  it("rejects empty and too-short numbers", () => {
    assert.equal(isValidPatientPhone(""), false);
    assert.equal(isValidPatientPhone("12345"), false);
    assert.equal(isValidPatientPhone("abc"), false);
  });
});

describe("phonesMatch / phoneKey", () => {
  it("matches format variants of the same mobile", () => {
    assert.equal(phonesMatch("555-123-4567", "+1 (555) 123-4567"), true);
    assert.equal(phoneKey("5551234567"), phoneKey("+15551234567"));
  });

  it("does not match unrelated numbers", () => {
    assert.equal(phonesMatch("5551234567", "5559876543"), false);
  });

  it("exposes lookup keys for US variants", () => {
    const keys = phoneLookupKeys("5551234567");
    assert.ok(keys.includes("15551234567"));
    assert.ok(keys.includes("5551234567"));
  });
});

describe("spokenPhoneToDigits", () => {
  it("handles double/triple spoken digits", () => {
    assert.equal(spokenPhoneToDigits("five five five double one two three"), "5551123");
  });
});
