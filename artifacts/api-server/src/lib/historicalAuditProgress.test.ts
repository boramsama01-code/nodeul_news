import assert from "node:assert/strict";
import test from "node:test";
import type { ArticleData } from "./crawlerUtils";
import type { HistoricalAuditProgress } from "./historicalAudit";

process.env.DATABASE_URL ||= "postgres://localhost/test";

test("a partial automated month saves counts, never finishes the parent, and survives a retry", async () => {
  const { auditMonthReporter } = await import("./historicalAudit");
  const { runBulkCrawlJob } = await import("./bulkCrawlOrchestrator");
  const { warnSource } = await import("./crawlRuntime");
  const progress: HistoricalAuditProgress = {
    version: 3, startDate: "2026-01-01", endDate: "2026-02-28",
    startedAt: "2026-03-01T00:00:00Z", updatedAt: "2026-03-01T00:00:00Z",
    rssDone: true, publisherMonths: [], failedPublisherMonths: {}, crawlAttempts: {"2026-01": 1, "2026-02": 1},
    publisherScanned: 0, publisherResolved: 0, publisherUnresolved: 0, publisherErrors: 0,
    collected: 9, duplicates: 5, crawledMonths: ["2026-01"], failedCrawlMonths: {"2026-02": "legacy partial"},
  };
  const one = {
    title: "노들섬 공연", content: "노들섬 축제", url: "https://www.mk.co.kr/news/culture/1",
    publishedAt: new Date("2026-02-14T03:00:00Z"), mediaName: "매일경제",
    isNegative: false, isSelfPR: false, source: "publisher_search",
  };
  const old = {...one, url: one.url + "2"};
  const rows: ArticleData[] = [old];
  const fakeDb = {
    select: () => ({ from: async () => rows }),
    insert: () => ({ values: async (article: ArticleData) => rows.push(article) }),
    update: () => assert.fail("monthly step must not overwrite the parent job"),
  };
  const dependencies = {
    db: fakeDb as never,
    analyzeArticleSentiment: async () => false,
    crawlNaverNews: async () => [],
    crawlNaverWebSearch: async () => [],
    crawlDaumNews: async () => [],
  };
  await runBulkCrawlJob("historical-audit-test", "2026-02-01", "2026-02-28", {
    ...dependencies,
    audit: auditMonthReporter(progress, "2026-02"),
    crawlAllSources: async () => {
      warnSource("RSS", "one blocked feed");
      return [old, old, one];
    },
  });
  assert.deepEqual([progress.collected, progress.duplicates], [10, 7]);
  assert.deepEqual(progress.crawledMonths, ["2026-01"]);
  assert.deepEqual(progress.untrackedMonths, ["2026-02"]);
  assert.match(progress.failedCrawlMonths["2026-02"], /blocked feed/);

  const resumed = JSON.parse(JSON.stringify(progress)) as HistoricalAuditProgress;
  const another = {...old, url: one.url + "3"};
  rows.push(another);
  await runBulkCrawlJob("historical-audit-test", "2026-02-01", "2026-02-28", {
    ...dependencies,
    audit: auditMonthReporter(resumed, "2026-02"),
    crawlAllSources: async () => [one, old, old, another, {...one, url: one.url + "?v=2"}],
  });
  assert.deepEqual([resumed.collected, resumed.duplicates], [11, 8]);
  assert.deepEqual(resumed.crawledMonths, ["2026-01", "2026-02"]);
  assert.deepEqual(resumed.failedCrawlMonths, {});
  assert.deepEqual(resumed.countedOccurrences, {});
});
