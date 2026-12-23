import { createHash } from "node:crypto";
import { db, crawlJobsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { pool } from "@workspace/db";
import { runBulkCrawlJob, type AuditMonthReporter } from "./bulkCrawlOrchestrator";
import { auditDirectRssFeeds } from "./rssHealthAudit";
import { backfillUnknownPublishers } from "./publisherResolver";
import { withCrawlLock } from "./crawlLock";
import { sleepWithJitter } from "./crawlPacing";
import { logger } from "./logger";
import { validateDateRange } from "./crawlRuntime";
import { readState, writeState } from "./persistentState";
import { isShuttingDown, markJobActive } from "./lifecycle";
import { readProviderHealth } from "./providerHealth";

interface MonthRange {
  key: string;
  label: string;
  start: string;
  end: string;
}

export interface HistoricalAuditProgress {
  version: 3;
  startDate: string;
  endDate: string;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  rssDone: boolean;
  crawledMonths: string[];
  publisherMonths: string[];
  failedCrawlMonths: Record<string, string>;
  failedPublisherMonths: Record<string, string>;
  crawlAttempts: Record<string, number>;
  // KST day of the newest month crawl. At most one month is searched per day.
  lastCrawlDay?: string;
  // Only incomplete months need retry accounting. Older v3 checkpoints only
  // counted completed months and had no candidate history for partial ones.
  countedOccurrences?: Record<string, Record<string, number>>;
  untrackedMonths?: string[];
  collected: number;
  duplicates: number;
  publisherScanned: number;
  publisherResolved: number;
  publisherUnresolved: number;
  publisherErrors: number;
}

function todayKst(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

// A portal that hides part of a month leaves it "partial" for good, so without
// a limit every server start searched all months again until Naver and Daum
// asked for a CAPTCHA, which also stopped the collection of new articles.
export const MAX_MONTH_ATTEMPTS = 10;

export function nextAuditMonth<T extends { key: string }>(
  months: T[],
  progress: Pick<HistoricalAuditProgress, "crawledMonths" | "crawlAttempts" | "lastCrawlDay">,
  state: { today: string; portalResting: boolean },
): T | undefined {
  if (state.portalResting || progress.lastCrawlDay === state.today) return undefined;
  return openAuditMonths(months, progress)[0];
}

// Fewest attempts first; equal counts retain chronological order.
export function openAuditMonths<T extends { key: string }>(
  months: T[], progress: Pick<HistoricalAuditProgress, "crawledMonths" | "crawlAttempts">,
): T[] {
  return months
    .filter((month) => !progress.crawledMonths.includes(month.key) && (progress.crawlAttempts[month.key] ?? 0) < MAX_MONTH_ATTEMPTS)
    .sort((a, b) => (progress.crawlAttempts[a.key] ?? 0) - (progress.crawlAttempts[b.key] ?? 0));
}

export function portalResting(health: Record<string, { blockedUntil?: string } | undefined>, now = Date.now()): boolean {
  return ["naver_web", "daum_web"].some((name) => Date.parse(health[name]?.blockedUntil ?? "") > now);
}

function monthRanges(startDate: string, endDate: string): MonthRange[] {
  const [startYear, startMonth] = startDate.split("-").map(Number) as [number, number, number];
  const [endYear, endMonth] = endDate.split("-").map(Number) as [number, number, number];
  const ranges: MonthRange[] = [];
  let year = startYear;
  let month = startMonth;
  const pad = (value: number) => String(value).padStart(2, "0");

  while (year < endYear || (year === endYear && month <= endMonth)) {
    const key = `${year}-${pad(month)}`;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const naturalStart = `${key}-01`;
    const naturalEnd = `${key}-${pad(lastDay)}`;
    ranges.push({
      key,
      label: `${year}년 ${month}월`,
      start: key === startDate.slice(0, 7) ? startDate : naturalStart,
      end: key === endDate.slice(0, 7) ? endDate : naturalEnd,
    });
    month++;
    if (month > 12) { month = 1; year++; }
  }
  return ranges;
}

function newProgress(startDate: string, endDate: string): HistoricalAuditProgress {
  const now = new Date().toISOString();
  return {
    version: 3,
    startDate,
    endDate,
    startedAt: now,
    updatedAt: now,
    rssDone: false,
    crawledMonths: [],
    publisherMonths: [],
    failedCrawlMonths: {},
    failedPublisherMonths: {},
    crawlAttempts: {},
    countedOccurrences: {},
    collected: 0,
    duplicates: 0,
    publisherScanned: 0,
    publisherResolved: 0,
    publisherUnresolved: 0,
    publisherErrors: 0,
  };
}

export function validProgress(
  value: HistoricalAuditProgress | undefined,
  startDate: string,
  endDate: string,
): value is HistoricalAuditProgress {
  return value?.version === 3 && value.startDate === startDate && value.endDate === endDate;
}

async function saveProgress(key: string, progress: HistoricalAuditProgress): Promise<void> {
  progress.updatedAt = new Date().toISOString();
  await writeState(key, progress);
}

// Keep the original route and exact URL distinct. Compare occurrences within
// each attempt so a retry does not count earlier inserts as fresh duplicates.
// This affects only audit reporting, never the article insertion decision.
export function auditMonthReporter(progress: HistoricalAuditProgress, month: string): AuditMonthReporter {
  if (!progress.countedOccurrences) {
    progress.untrackedMonths = Object.keys(progress.failedCrawlMonths);
    progress.countedOccurrences = {};
  }
  const months = progress.countedOccurrences;
  const counted = months[month] ??= {};
  const attempt = new Map<string, number>();
  return {
    record(article, result) {
      const key = createHash("sha256").update(JSON.stringify([article.source, article.url])).digest("base64url");
      const occurrence = (attempt.get(key) ?? 0) + 1;
      attempt.set(key, occurrence);
      if (occurrence <= (counted[key] ?? 0)) return;
      counted[key] = occurrence;
      if (result === "collected") progress.collected++;
      if (result === "duplicates") progress.duplicates++;
    },
    finish(status, details) {
      if (status === "done") {
        progress.crawledMonths.push(month);
        delete progress.failedCrawlMonths[month];
        delete months[month];
      } else {
        progress.failedCrawlMonths[month] = details;
      }
    },
  };
}

function auditCounts(progress: HistoricalAuditProgress) {
  return {
    collected: progress.collected,
    duplicates: progress.duplicates,
    total: progress.collected + progress.duplicates,
  };
}

async function logCoverage(stage: string, startDate: string, endDate: string): Promise<void> {
  const result = await pool.query<{
    month: string;
    total: number;
    naver_web: number;
    naver_api: number;
    daum_web: number;
    google_rss: number;
    direct_rss: number;
    unknown: number;
  }>(
    `SELECT to_char(date_trunc('month', published_at AT TIME ZONE 'Asia/Seoul'),'YYYY-MM') AS month,
       count(*)::int AS total,
       count(*) FILTER (WHERE source='naver_web')::int AS naver_web,
       count(*) FILTER (WHERE source='naver_api')::int AS naver_api,
       count(*) FILTER (WHERE source='daum_web')::int AS daum_web,
       count(*) FILTER (WHERE source='google_news_rss')::int AS google_rss,
       count(*) FILTER (WHERE source='rss_direct')::int AS direct_rss,
       count(*) FILTER (WHERE media_name IN ('기타','알수없음','알 수 없음','네이버뉴스','다음뉴스','구글뉴스')
         OR media_name LIKE '%(기타)' OR media_name LIKE '%(알수없음)' OR media_name LIKE '%(알 수 없음)')::int AS unknown
     FROM articles
     WHERE deleted_at IS NULL AND published_at >= $1::date AND published_at < ($2::date + interval '1 day')
     GROUP BY 1 ORDER BY 1`,
    [startDate, endDate],
  );
  for (const row of result.rows) logger.info({ stage, ...row }, "Historical coverage month");

  const january = await pool.query(
    `SELECT count(*)::int AS total,
       count(*) FILTER (WHERE source='naver_web')::int AS naver_web,
       count(*) FILTER (WHERE source='naver_api')::int AS naver_api,
       count(*) FILTER (WHERE source='daum_web')::int AS daum_web,
       count(*) FILTER (WHERE source='google_news_rss')::int AS google_rss,
       count(*) FILTER (WHERE source='rss_direct')::int AS direct_rss,
       count(*) FILTER (WHERE media_name LIKE '%(기타)' OR media_name IN ('기타','알수없음','알 수 없음','네이버뉴스','다음뉴스','구글뉴스'))::int AS unknown
     FROM articles WHERE deleted_at IS NULL
       AND published_at >= '2026-01-01'::date AND published_at < '2026-01-15'::date`,
  );
  logger.info(
    { stage, period: "2026-01-01..2026-01-14", ...january.rows[0] },
    "Historical coverage focus period",
  );
}

async function ensureJob(jobId: string, progress: HistoricalAuditProgress): Promise<void> {
  const [existing] = await db.select().from(crawlJobsTable).where(eq(crawlJobsTable.id, jobId));
  const initial = {
    status: "running",
    progress: 0,
    ...auditCounts(progress),
    currentSource: "2026년 월별·7일 단위 재점검 준비 중…",
    error: "",
  };
  if (existing) await db.update(crawlJobsTable).set(initial).where(eq(crawlJobsTable.id, jobId));
  else await db.insert(crawlJobsTable).values({ id: jobId, ...initial });
}

// Configured end date > end date fixed at the first start > today.
export function auditEndDate(input: { configured?: string; anchored?: string; today: string }): string {
  return input.configured || input.anchored || input.today;
}

// Progress is already saved; the row must not stay "running" after the
// process stops (the job id is released before shutdown collects it).
async function markInterrupted(jobId: string): Promise<void> {
  await db.update(crawlJobsTable).set({
    status: "interrupted",
    currentSource: "",
    error: "서버 재시작으로 중단됨: 다음 시작 때 저장된 진행 상황부터 이어서 점검합니다.",
  }).where(eq(crawlJobsTable.id, jobId)).catch(() => {});
}

export async function startConfiguredHistoricalAudit(): Promise<void> {
  const startDate = process.env.AUTO_AUDIT_START_DATE;
  if (!startDate) return;
  const force = process.env.AUTO_AUDIT_FORCE === "true";
  // The end date is fixed when the audit first starts and reused after every
  // restart; otherwise a new day discards all saved progress (R11).
  const anchorKey = `historical-audit-anchor:${process.env.AUTO_AUDIT_JOB_ID || startDate}`;
  const anchor = force ? undefined : await readState<{ endDate: string }>(anchorKey);
  const endDate = auditEndDate({ configured: process.env.AUTO_AUDIT_END_DATE, anchored: anchor?.endDate, today: todayKst() });
  validateDateRange(startDate, endDate);
  if (anchor?.endDate !== endDate) await writeState(anchorKey, { endDate, fixedAt: new Date().toISOString() });
  const jobId = process.env.AUTO_AUDIT_JOB_ID || `historical-audit-${startDate}-${endDate}-v3`;
  const stateKey = `historical-audit-progress:${jobId}`;
  const stored = force ? undefined : await readState<HistoricalAuditProgress>(stateKey);
  const progress = validProgress(stored, startDate, endDate) ? stored : newProgress(startDate, endDate);

  if (progress.finishedAt && !force) {
    logger.info({ jobId, finishedAt: progress.finishedAt }, "Configured historical audit already completed");
    return;
  }

  const releaseJob = markJobActive(jobId);
  try {
  await ensureJob(jobId, progress);
  logger.info({ jobId, startDate, endDate, resumed: !!stored }, "Configured historical audit started");
  await logCoverage("before", startDate, endDate);
  const months = monthRanges(startDate, endDate);

  if (process.env.AUTO_RSS_HEALTH_AUDIT !== "false" && !progress.rssDone) {
    await db.update(crawlJobsTable).set({ currentSource: "직접 RSS를 소량 배치로 상태 점검 중…", progress: 2 })
      .where(eq(crawlJobsTable.id, jobId));
    await auditDirectRssFeeds();
    progress.rssDone = true;
    await saveProgress(stateKey, progress);
  }

  const resting = portalResting(await readProviderHealth().catch(() => ({})));
  const month = nextAuditMonth(months, progress, { today: todayKst(), portalResting: resting });
  if (month) {
    if (isShuttingDown()) { await markInterrupted(jobId); return; }
    progress.crawlAttempts[month.key] = (progress.crawlAttempts[month.key] ?? 0) + 1;
    progress.lastCrawlDay = todayKst();
    // Saved before the search so a restart in the middle cannot repeat it today.
    await saveProgress(stateKey, progress);
    await db.update(crawlJobsTable).set({
      status: "running",
      progress: 5 + Math.floor(70 * (months.length - openAuditMonths(months, progress).length) / Math.max(months.length, 1)),
      ...auditCounts(progress),
      currentSource: `${month.label} 재점검 (하루 한 달씩, 7일 단위 순차 수집)…`,
      error: "",
    }).where(eq(crawlJobsTable.id, jobId));

    try {
      await runBulkCrawlJob(jobId, month.start, month.end, { audit: auditMonthReporter(progress, month.key) });
    } catch (error) {
      progress.failedCrawlMonths[month.key] = error instanceof Error ? error.message : String(error);
      logger.error({ jobId, month: month.key, error: progress.failedCrawlMonths[month.key] }, "Historical month crawl failed");
    }

    await saveProgress(stateKey, progress);
    await logCoverage(`after-crawl-${month.key}`, month.start, month.end);
    await sleepWithJitter(9000, 13000);
  } else {
    logger.info({ jobId, resting, lastCrawlDay: progress.lastCrawlDay }, "Historical month crawl skipped");
  }

  for (const month of months) {
    if (isShuttingDown()) { await markInterrupted(jobId); return; }
    if (progress.publisherMonths.includes(month.key)) continue;
    const ordinal = months.findIndex((entry) => entry.key === month.key);
    await db.update(crawlJobsTable).set({
      status: "running",
      progress: 78 + Math.floor((ordinal / Math.max(months.length, 1)) * 20),
      ...auditCounts(progress),
      currentSource: `${month.label} 원문 주소·og:site_name·JSON-LD publisher 보정 중…`,
    }).where(eq(crawlJobsTable.id, jobId));

    try {
      const backfill = await withCrawlLock(
        () => backfillUnknownPublishers(month.start, month.end, { batchSize: 16, maxRows: 1500 }),
        jobId,
      );
      progress.publisherScanned += backfill.scanned;
      progress.publisherResolved += backfill.resolved;
      progress.publisherUnresolved += backfill.unresolved;
      progress.publisherErrors += backfill.errors;
      progress.publisherMonths.push(month.key);
      delete progress.failedPublisherMonths[month.key];
    } catch (error) {
      progress.failedPublisherMonths[month.key] = error instanceof Error ? error.message : String(error);
      logger.error({ jobId, month: month.key, error: progress.failedPublisherMonths[month.key] }, "Historical publisher backfill failed");
    }
    await saveProgress(stateKey, progress);
    await sleepWithJitter(5000, 9000);
  }

  await logCoverage("after", startDate, endDate);
  const openMonths = openAuditMonths(months, progress).map((month) => month.key);
  const limitedMonths = months.filter((month) => !progress.crawledMonths.includes(month.key) && !openMonths.includes(month.key)).map((month) => month.key);
  const incompletePublishers = months.filter((month) => !progress.publisherMonths.includes(month.key)).map((month) => month.key);
  const complete = openMonths.length === 0 && incompletePublishers.length === 0;
  if (complete) {
    progress.finishedAt = new Date().toISOString();
    await saveProgress(stateKey, progress);
  }

  const summary = [
    `월별 수집 완료 ${progress.crawledMonths.length}/${months.length}`,
    `언론사명 보정 완료 ${progress.publisherMonths.length}/${months.length}`,
    `신규 ${progress.collected}, 중복 ${progress.duplicates}`,
    progress.untrackedMonths?.length ? `이전 버전에서 일부만 수집한 달의 당시 건수는 집계에서 제외됩니다 (${progress.untrackedMonths.join(", ")}).` : "",
    `언론사명 확인 ${progress.publisherScanned}, 식별 ${progress.publisherResolved}, 미식별 ${progress.publisherUnresolved}, 오류 ${progress.publisherErrors}`,
    openMonths.length ? `하루 한 달씩 이어서 확인할 월: ${openMonths.join(", ")}` : "",
    openMonths.length && resting ? "포털이 사람 확인을 요구해 요청을 쉬는 중입니다. 쉬는 시간이 끝난 뒤 이어갑니다." : "",
    limitedMonths.length ? `${MAX_MONTH_ATTEMPTS}번 확인해 더 반복하지 않는 월(일부 수집처 미확인): ${limitedMonths.join(", ")}` : "",
    incompletePublishers.length ? `언론사 보정 재시도 필요 월: ${incompletePublishers.join(", ")}` : "",
  ].filter(Boolean).join("\n");

  await db.update(crawlJobsTable).set({
    // Open months continue one per day; the run itself is partial, not an error.
    status: complete ? "done" : "partial",
    progress: 100,
    ...auditCounts(progress),
    currentSource: "",
    error: summary,
  }).where(eq(crawlJobsTable.id, jobId));

  logger.info({ jobId, complete, summary }, "Configured historical audit finished");
  } finally { releaseJob(); }
}
