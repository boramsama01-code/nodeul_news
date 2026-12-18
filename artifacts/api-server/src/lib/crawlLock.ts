import { createCrawlLockClient, pool } from "@workspace/db";
import { isShuttingDown, pause } from "./lifecycle";
import { logger } from "./logger";

// 739421 can be stranded on the old PgBouncer backend after a deploy.
export const CRAWL_LOCK_KEY = 739422;
const MANUAL_SLOT = 739423;

export function isHistoricalJob(id: string): boolean {
  return id.startsWith("historical-audit-") || id === process.env.AUTO_AUDIT_JOB_ID;
}

// All entry points share one PostgreSQL lock, including separate worker processes.
// Admit one manual job while an audit is processing a month. It gets the
// next gap between months. Extra clicks must not queue up more crawls.
export async function withCrawlLock<T>(run: () => Promise<T>, jobId?: string): Promise<T> {
  const client = createCrawlLockClient();
  const audit = !!jobId && isHistoricalJob(jobId);
  const take = async (key: number) =>
    (await client.query("SELECT pg_try_advisory_lock($1) AS acquired", [key])).rows[0].acquired;
  let disconnected = false;
  client.on("error", () => {
    disconnected = true;
    logger.error({jobId}, "Crawl lock connection lost");
  });
  try {
    await client.connect();
    if (jobId && !audit && !await take(MANUAL_SLOT)) {
      throw new Error("이미 요청한 수집이 대기 중이거나 실행 중입니다. 최근 수집 이력을 확인해 주세요.");
    }
    const until = Date.now() + 30 * 60_000;
    let waiting: string | undefined;
    while (!isShuttingDown() && !disconnected) {
      if (await take(CRAWL_LOCK_KEY)) {
        if (waiting) {
          await pool.query("UPDATE crawl_jobs SET status='running',current_source=$2,updated_at=now() WHERE id=$1 AND status='pending'",
            [jobId, waiting]);
        }
        if (isShuttingDown() || disconnected) break;
        return await run();
      }
      if (!jobId || Date.now() >= until) throw new Error("다른 수집 작업이 실행 중입니다. 완료 후 다시 시도해 주세요.");
      if (waiting === undefined) {
        const previous = await pool.query("SELECT current_source FROM crawl_jobs WHERE id=$1", [jobId]);
        waiting = previous.rows[0]?.current_source || "수집 준비 중…";
        await pool.query("UPDATE crawl_jobs SET status='pending',current_source=$2,updated_at=now() WHERE id=$1 AND status='running'",
          [jobId, "앞선 수집이 끝나면 이어서 시작합니다. " + waiting]);
      }
      await pause(audit ? 15_000 : 3_000);
    }
    throw new Error("수집 대기 중 연결이 종료되었습니다. 다시 시도해 주세요.");
  } finally {
    // Closing this dedicated connection releases both locks, even on failure.
    await client.end().catch(() => logger.warn({jobId}, "Crawl lock connection already closed"));
  }
}
