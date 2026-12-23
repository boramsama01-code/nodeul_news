import { db, crawlJobsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { runCrawlJob } from "./crawlOrchestrator";
import { kstDate, shiftDate, validateDateRange } from "./crawlRuntime";
import { logger } from "./logger";
import { readState, writeState, usesDatabaseState } from "./persistentState";

const STATE_KEY = "daily-collection";
const RECENT_DAYS = 3;
const MAX_DAYS_BACK = 30; // One request may cover 31 days including today.

export interface DailyCollectionState {
  finishedAt: string;
  status: string;
  range: { start: string; end: string };
  collected: number;
  // Last day of the newest run that really searched. A failed day does not
  // advance it, so the next run reaches back and fills the gap.
  coveredUntil?: string;
}

export function dailyRange(now: Date, coveredUntil?: string): { start: string; end: string } {
  const end = kstDate(now);
  const recent = shiftDate(end, -RECENT_DAYS);
  let start = recent;
  if (coveredUntil) {
    try {
      validateDateRange(coveredUntil, coveredUntil);
      const prior = shiftDate(coveredUntil, -1);
      if (prior < recent) start = prior;
    } catch { /* Unreadable checkpoint: use the recent days. */ }
  }
  const floor = shiftDate(end, -MAX_DAYS_BACK);
  return { start: start < floor ? floor : start, end };
}

// One portal is often unavailable, which makes a normal run "partial". It still
// counts as covered when candidates were found; an empty partial run does not.
export function advancesCoverage(job: { status: string; total: number }): boolean {
  return job.status === "done" || (job.status === "partial" && job.total > 0);
}

export async function readDailyCollection(): Promise<DailyCollectionState | undefined> {
  return usesDatabaseState() ? readState<DailyCollectionState>(STATE_KEY) : undefined;
}

export async function runDailyCollection(jobId: string, range: { start: string; end: string }): Promise<void> {
  await runCrawlJob(jobId, range.start, range.end);
  const [job] = await db.select().from(crawlJobsTable).where(eq(crawlJobsTable.id, jobId));
  if (!job || !usesDatabaseState()) return;
  const previous = await readDailyCollection();
  await writeState(STATE_KEY, {
    finishedAt: new Date().toISOString(),
    status: job.status,
    range,
    collected: job.collected,
    coveredUntil: advancesCoverage(job) ? range.end : previous?.coveredUntil,
  } satisfies DailyCollectionState);
  logger.info({ jobId, range, status: job.status, collected: job.collected }, "Daily collection finished");
}
