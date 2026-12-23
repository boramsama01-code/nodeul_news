// Runs in GitHub Actions once a day: wakes the sleeping Render server, asks it
// to collect recent articles, and keeps polling so it stays awake until done.
import { appendFile } from "node:fs/promises";

const base = (process.env.BASE_URL || "https://nodeul-news.onrender.com").replace(/\/$/, "");
const pollMs = Number(process.env.POLL_MS || 20_000);
const minute = Number(process.env.MINUTE_MS || 60_000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, options = {}) {
  const response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(90_000) });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

async function wake() {
  const until = Date.now() + 6 * minute;
  let last = "";
  while (Date.now() < until) {
    try {
      const { status, body } = await request("/api/healthz");
      if (status === 200 && body?.status === "ok") return;
      last = `HTTP ${status}`;
    } catch (error) { last = error.message; }
    await sleep(pollMs / 2);
  }
  throw new Error(`서버가 켜지지 않았습니다 (${last}). Render와 Neon 상태를 확인해 주세요.`);
}

async function start() {
  const until = Date.now() + 60 * minute;
  let last = "";
  while (Date.now() < until) {
    try {
      const { status, body } = await request("/api/crawl/daily", { method: "POST" });
      if (status === 200 && body?.jobId) return body;
      last = `HTTP ${status} ${body?.error || ""}`.trim();
      // 409: another requested crawl is running. 429/5xx: temporary.
      if (status !== 409 && status !== 429 && status < 500) break;
    } catch (error) { last = error.message; }
    console.log(`대기 중: ${last}`);
    await sleep(minute);
  }
  throw new Error(`수집을 시작하지 못했습니다 (${last}).`);
}

async function follow(jobId) {
  const until = Date.now() + 100 * minute;
  let lastSeen = Date.now();
  let shown = "";
  while (Date.now() < until) {
    await sleep(pollMs);
    let result;
    try { result = await request(`/api/crawl/status/${jobId}`); } catch { result = undefined; }
    if (result?.status === 200 && result.body) {
      lastSeen = Date.now();
      const job = result.body;
      const line = `${job.progress}% ${job.currentSource || job.status}`;
      if (line !== shown) console.log(shown = line);
      if (job.status !== "running" && job.status !== "pending") return job;
    } else if (Date.now() - lastSeen > 6 * minute) {
      throw new Error("수집 도중 서버와 연결이 끊겼습니다.");
    }
  }
  throw new Error("제한 시간 안에 수집이 끝나지 않았습니다.");
}

async function report(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text + "\n");
}

try {
  let job;
  for (let attempt = 1; attempt <= 2; attempt++) {
    await wake();
    const started = await start();
    console.log(`수집 시작: ${started.startDate} ~ ${started.endDate}`);
    job = await follow(started.jobId);
    // A deploy in the middle of a run stops it; ask once more.
    if (job.status !== "interrupted") break;
    console.log("서버 재시작으로 중단되어 다시 요청합니다.");
  }
  const label = { done: "완료", partial: "완료(일부 수집처 미확인)" }[job.status] || "실패";
  await report(`수집 ${label}: 신규 ${job.collected}건, 중복 ${job.duplicates}건`);
  if (job.error) await report(job.error.split("\n").slice(0, 12).map((line) => `- ${line}`).join("\n"));
  if (job.status !== "done" && job.status !== "partial") process.exitCode = 1;
} catch (error) {
  await report(`수집 실패: ${error.message}`);
  process.exitCode = 1;
}
