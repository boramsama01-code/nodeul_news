import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import axios from "axios";
import { crawlWarnings } from "./crawlRuntime";
import { crawlNaverNews, type NaverApiCoverage } from "./crawlerSources";
import { readProviderHealth } from "./providerHealth";

test("Naver distinguishes missing keys, rejected authentication, and restored access", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "naver-auth-"));
  const keys = ["DATA_DIR", "STATE_BACKEND", "NAVER_CLIENT_ID", "NAVER_CLIENT_SECRET"];
  const saved = keys.map(key => [key, process.env[key]] as const);
  t.after(async () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  process.env.DATA_DIR = dir;
  delete process.env.STATE_BACKEND;
  process.env.NAVER_CLIENT_ID = "test-client";
  delete process.env.NAVER_CLIENT_SECRET;
  let status = 401;
  let calls = 0;
  t.mock.method(axios, "get", async () => {
    calls++;
    if (status !== 200) throw Object.assign(new Error("private-fixture"), { response: { status } });
    return { data: { items: [] } };
  });
  const reports: NaverApiCoverage[] = [];
  const run = () => crawlNaverNews("2026-11-01", "2026-11-30", { onCoverage: report => reports.push(report) });
  assert.deepEqual(await run(), []);
  assert.equal(calls, 0);
  assert.match((await readProviderHealth()).naver_api.reason, /미설정/);
  process.env.NAVER_CLIENT_SECRET = "private-fixture";
  for (const code of [401, 403]) {
    status = code;
    calls = 0;
    const warnings: string[] = [];
    assert.deepEqual(await crawlWarnings.run(warnings, run), []);
    assert.equal(calls, 2, "each key service once; the remaining keywords would reuse the rejected credentials");
    const health = (await readProviderHealth()).naver_api;
    assert.equal(health.status, "error");
    assert.equal(health.httpStatus, code);
    assert.match(health.reason, code === 401 ? /401 인증 거절/ : /403 접근 거절/);
    assert.equal(reports.at(-1)?.queries[0].complete, false);
    assert.match(warnings.join(" "), new RegExp(String(code)));
    assert.doesNotMatch(JSON.stringify({ reports, health, warnings }), /private-fixture/);
  }
  status = 200;
  await run();
  const restored = (await readProviderHealth()).naver_api;
  assert.equal(restored.status, "ok");
  assert.equal(restored.httpStatus, 200);
});
