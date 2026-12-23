import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgres://localhost/test";
const { MAX_MONTH_ATTEMPTS, nextAuditMonth, openAuditMonths, portalResting } = await import("./historicalAudit");

const months = ["2026-01", "2026-02", "2026-03"].map(key => ({ key }));
const today = "2026-12-24";

test("One start searches one month, and a second start on the same day none", () => {
  const progress = { crawledMonths: [], crawlAttempts: { "2026-01": 9, "2026-02": 8, "2026-03": 8 } as Record<string, number>, lastCrawlDay: "2026-12-23" };
  assert.equal(nextAuditMonth(months, progress, { today, portalResting: false })?.key, "2026-02");
  assert.equal(nextAuditMonth(months, { ...progress, lastCrawlDay: today }, { today, portalResting: false }), undefined);
});

test("Nothing is searched while a portal is resting after a CAPTCHA", () => {
  const progress = { crawledMonths: [], crawlAttempts: {} };
  assert.equal(nextAuditMonth(months, progress, { today, portalResting: true }), undefined);
  const now = Date.parse("2026-12-23T06:00:00Z");
  assert.equal(portalResting({ daum_web: { blockedUntil: "2026-12-23T11:31:04Z" } }, now), true);
  assert.equal(portalResting({ naver_web: { blockedUntil: "2026-12-23T05:00:00Z" }, daum_web: {} }, now), false);
  assert.equal(portalResting({ naver_api: { blockedUntil: "2026-12-23T11:31:04Z" } }, now), false);
});

test("A month that stays partial is not repeated forever", () => {
  const crawlAttempts = { "2026-01": MAX_MONTH_ATTEMPTS, "2026-02": MAX_MONTH_ATTEMPTS, "2026-03": MAX_MONTH_ATTEMPTS };
  assert.deepEqual(openAuditMonths(months, { crawledMonths: [], crawlAttempts }), []);
  assert.deepEqual(openAuditMonths(months, { crawledMonths: ["2026-01"], crawlAttempts: {} }).map(m => m.key), ["2026-02", "2026-03"]);
});
