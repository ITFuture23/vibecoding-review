import test from "node:test";
import assert from "node:assert/strict";

import {
  InvalidPeriodError,
  addDays,
  isDateString,
  resolvePeriod,
  todayInZone,
} from "../src/time.js";

const MSK = "Europe/Moscow";
const NOW = new Date("2026-12-07T09:30:00.000Z"); // 12:30 in Moscow

test("today preset covers the local day with an exclusive next midnight", () => {
  const period = resolvePeriod({ preset: "today" }, NOW, MSK);

  assert.equal(period.fromDate, "2026-12-07");
  assert.equal(period.toDate, "2026-12-07");
  assert.equal(period.fromIso, "2026-12-07T00:00:00+03:00");
  assert.equal(period.toIso, "2026-12-08T00:00:00+03:00");
});

test("7d preset includes today and six previous local days", () => {
  const period = resolvePeriod({ preset: "7d" }, NOW, MSK);

  assert.equal(period.fromDate, "2026-12-01");
  assert.equal(period.toDate, "2026-12-07");
  assert.equal(period.fromIso, "2026-12-01T00:00:00+03:00");
  assert.equal(period.toIso, "2026-12-08T00:00:00+03:00");
});

test("30d preset includes today and twenty-nine previous local days", () => {
  const period = resolvePeriod({ preset: "30d" }, NOW, MSK);

  assert.equal(period.fromDate, "2026-11-08");
  assert.equal(period.toDate, "2026-12-07");
});

test("current month preset spans local month boundaries", () => {
  const period = resolvePeriod({ preset: "month" }, NOW, MSK);

  assert.equal(period.fromDate, "2026-12-01");
  assert.equal(period.toDate, "2026-12-07");
  assert.equal(period.fromIso, "2026-12-01T00:00:00+03:00");
  assert.equal(period.toIso, "2026-12-08T00:00:00+03:00");
});

test("previous month preset spans the whole previous local month", () => {
  const period = resolvePeriod({ preset: "prevmonth" }, NOW, MSK);

  assert.equal(period.fromDate, "2026-11-01");
  assert.equal(period.toDate, "2026-11-30");
  assert.equal(period.fromIso, "2026-11-01T00:00:00+03:00");
  assert.equal(period.toIso, "2026-12-01T00:00:00+03:00");
});

test("custom period rejects a start date after the end date", () => {
  assert.throws(
    () => resolvePeriod({ preset: "custom", from: "2026-12-10", to: "2026-12-01" }, NOW, MSK),
    InvalidPeriodError,
  );
});

test("custom period rejects invalid dates", () => {
  assert.throws(
    () => resolvePeriod({ preset: "custom", from: "2026-02-30", to: "2026-03-01" }, NOW, MSK),
    InvalidPeriodError,
  );
  assert.throws(
    () => resolvePeriod({ preset: "custom", from: "07.12.2026", to: "2026-12-08" }, NOW, MSK),
    InvalidPeriodError,
  );
});

test("custom period uses an exclusive next-day upper bound", () => {
  const period = resolvePeriod({ preset: "custom", from: "2026-11-15", to: "2026-11-20" }, NOW, MSK);

  assert.equal(period.fromIso, "2026-11-15T00:00:00+03:00");
  assert.equal(period.toIso, "2026-11-21T00:00:00+03:00");
});

test("local midnight conversion follows DST changes", () => {
  const period = resolvePeriod({ preset: "today" }, new Date("2026-03-29T12:00:00.000Z"), "Europe/Berlin");

  assert.equal(period.fromIso, "2026-03-29T00:00:00+01:00");
  assert.equal(period.toIso, "2026-03-30T00:00:00+02:00");
});

test("today is calculated in the requested timezone, not UTC", () => {
  assert.equal(todayInZone(new Date("2026-12-31T22:30:00.000Z"), MSK), "2027-01-01");
  assert.equal(todayInZone(new Date("2026-12-31T22:30:00.000Z"), "UTC"), "2026-12-31");
});

test("addDays crosses month and leap-year boundaries", () => {
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
});

test("isDateString accepts only real YYYY-MM-DD dates", () => {
  assert.equal(isDateString("2026-12-07"), true);
  assert.equal(isDateString("2028-02-29"), true);
  assert.equal(isDateString("2026-02-29"), false);
  assert.equal(isDateString("2026-13-01"), false);
  assert.equal(isDateString("07.12.2026"), false);
  assert.equal(isDateString(""), false);
});
