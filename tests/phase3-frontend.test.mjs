import assert from "node:assert/strict";
import test from "node:test";
import {
  createDraftStore,
  elapsedPeriodDays,
  malaysiaDate,
  parseHoursToHundredths,
  parseMoneyToSen,
  periodBounds,
  summarizeEntries,
  targetProgress,
} from "../v2/public/earnings-data.mjs";

test("Malaysia date uses the business timezone rather than the browser timezone", () => {
  assert.equal(malaysiaDate(new Date("2026-12-05T16:30:00.000Z")), "2026-12-06");
});

test("daily, Monday-start weekly, and monthly ranges include correct calendar bounds", () => {
  assert.deepEqual(periodBounds("day", "2026-12-06"), {
    from: "2026-12-06",
    to: "2026-12-06",
    days: 1,
  });
  assert.deepEqual(periodBounds("week", "2026-12-06"), {
    from: "2026-11-30",
    to: "2026-12-06",
    days: 7,
  });
  assert.deepEqual(periodBounds("month", "2026-12-06"), {
    from: "2026-12-01",
    to: "2026-12-31",
    days: 31,
  });
  assert.equal(elapsedPeriodDays("week", "2026-12-06", "2026-12-03"), 4);
});

test("money and hours convert decimal form values to exact API minor units", () => {
  assert.equal(parseMoneyToSen("500"), 50000);
  assert.equal(parseMoneyToSen("0.05"), 5);
  assert.equal(parseHoursToHundredths("10.25"), 1025);
  assert.equal(parseHoursToHundredths("24"), 2400);
  assert.throws(() => parseMoneyToSen("-1"), /non-negative/);
  assert.throws(() => parseMoneyToSen("1.234"), /two decimal places/);
  assert.throws(() => parseHoursToHundredths("24.01"), /between 0 and 24/);
});

test("dashboard totals and target progress aggregate sen without floating-point input", () => {
  const totals = summarizeEntries([
    {
      gross_sen: 50000,
      petrol_sen: 5000,
      rental_sen: 10000,
      other_sen: 1700,
      net_sen: 33300,
      hours_hundredths: 1000,
    },
    {
      gross_sen: 20000,
      petrol_sen: 1000,
      rental_sen: 0,
      other_sen: 0,
      net_sen: 19000,
      hours_hundredths: 500,
    },
  ]);
  assert.equal(totals.grossSen, 70000);
  assert.equal(totals.netSen, 52300);
  assert.equal(totals.hoursHundredths, 1500);
  assert.equal(targetProgress(33300, 1).percent, 100);
  assert.equal(targetProgress(33300, 2).percent, 50);
  assert.equal(targetProgress(0, 1).percent, 0);
  assert.equal(targetProgress(0, 0).percent, 0);
});

test("draft storage is scoped to the opaque user ID and preserves a retry request", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const store = createDraftStore(storage, "opaque-driver-id");
  const draft = {
    version: 1,
    form: {
      work_date: "2026-12-06",
      gross: "500.00",
      hours: "10.00",
      petrol: "50.00",
      rental: "100.00",
      other: "17.00",
    },
    editing: null,
    pending: {
      key: "00000000-0000-4000-8000-000000000001",
      method: "POST",
      path: "/api/entries",
      body: {
        work_date: "2026-12-06",
        gross_sen: 50000,
        hours_hundredths: 1000,
        petrol_sen: 5000,
        rental_sen: 10000,
        other_sen: 1700,
      },
    },
  };
  store.save(draft);
  assert.deepEqual(store.load(), draft);
  assert.equal(values.has("grab-earnings-v2.draft.opaque-driver-id"), true);
  assert.equal(createDraftStore(storage, "another-user").load(), null);
  store.save({
    ...draft,
    form: { ...draft.form, work_date: "" },
    pending: null,
  });
  assert.equal(store.load().form.work_date, "");
  store.clear();
  assert.equal(store.load(), null);
});
