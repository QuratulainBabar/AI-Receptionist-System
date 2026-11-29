import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseAgeOrDobToAge,
  parseBloodGroup,
  isDeclinedDemographic,
} from "./patient-demographics.js";

describe("parseAgeOrDobToAge", () => {
  it("parses whole-number ages", () => {
    assert.equal(parseAgeOrDobToAge("34"), 34);
    assert.equal(parseAgeOrDobToAge("I am 28 years old"), 28);
  });

  it("calculates age from DOB", () => {
    const now = new Date(2026, 10, 27); // Nov 27, 2026
    assert.equal(parseAgeOrDobToAge("January 15 1990", now), 36);
    assert.equal(parseAgeOrDobToAge("1990-01-15", now), 36);
    assert.equal(parseAgeOrDobToAge("15/01/1990", now), 36);
  });

  it("returns null for unknown/declined/invalid", () => {
    assert.equal(parseAgeOrDobToAge("unknown"), null);
    assert.equal(parseAgeOrDobToAge("I don't know"), null);
    assert.equal(parseAgeOrDobToAge("0"), null);
    assert.equal(parseAgeOrDobToAge("200"), null);
    assert.equal(parseAgeOrDobToAge("abc"), null);
  });
});

describe("parseBloodGroup", () => {
  it("accepts supported groups", () => {
    assert.equal(parseBloodGroup("o+"), "O+");
    assert.equal(parseBloodGroup("A-"), "A-");
    assert.equal(parseBloodGroup("ab positive"), "AB+");
  });

  it("rejects unknown and invalid", () => {
    assert.equal(parseBloodGroup("unknown"), null);
    assert.equal(parseBloodGroup("I don't know"), null);
    assert.equal(parseBloodGroup("C+"), null);
    assert.equal(isDeclinedDemographic("prefer not to say"), true);
  });
});
