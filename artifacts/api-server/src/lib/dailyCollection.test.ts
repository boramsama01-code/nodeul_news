import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgres://localhost/test";
const { advancesCoverage, dailyRange } = await import("./dailyCollection");

test("Daily range uses KST and overlaps the last days", () => {
  // 18:43 UTC is already the next day in Korea.
  assert.deepEqual(dailyRange(new Date("2026-12-23T18:43:00Z")), { start: "2026-12-21", end: "2026-12-24" });
  assert.deepEqual(dailyRange(new Date("2026-12-23T18:43:00Z"), "2026-12-23"), { start: "2026-12-21", end: "2026-12-24" });
});

test("Missed days are searched again, up to the 31-day request limit", () => {
  const now = new Date("2026-12-23T18:43:00Z");
  assert.deepEqual(dailyRange(now, "2026-12-10"), { start: "2026-12-09", end: "2026-12-24" });
  assert.deepEqual(dailyRange(now, "2026-06-01"), { start: "2026-11-24", end: "2026-12-24" });
  assert.deepEqual(dailyRange(now, "not-a-date"), { start: "2026-12-21", end: "2026-12-24" });
});

test("Only runs that really searched move the checkpoint", () => {
  assert.equal(advancesCoverage({ status: "done", total: 0 }), true);
  assert.equal(advancesCoverage({ status: "partial", total: 4 }), true);
  assert.equal(advancesCoverage({ status: "partial", total: 0 }), false);
  assert.equal(advancesCoverage({ status: "error", total: 9 }), false);
});
