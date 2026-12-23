import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { requestNaverNews } from "./naverSearchApi";

const query = { query: "노들섬", display: 1 };
const rejected = (status: number) => Object.assign(new Error("rejected"), { response: { status } });
type Config = { headers: Record<string, string>; maxRedirects: number };

test("An API HUB key is found on the first call and used directly afterwards", async (t) => {
  const urls: string[] = [];
  t.mock.method(axios, "get", async (url: string, config: Config) => {
    urls.push(url);
    assert.equal(config.maxRedirects, 0);
    if (url.includes("openapi.naver.com")) throw rejected(401);
    assert.deepEqual(config.headers, { "X-NCP-APIGW-API-KEY-ID": "hub-id", "X-NCP-APIGW-API-KEY": "hub-secret" });
    return { status: 200, data: { items: [] } };
  });
  const credentials = { clientId: "hub-id", clientSecret: "hub-secret" };
  assert.equal((await requestNaverNews(credentials, query, { timeout: 1 })).kind, "apihub");
  assert.equal((await requestNaverNews(credentials, query, { timeout: 1 })).kind, "apihub");
  assert.deepEqual(urls, [
    "https://openapi.naver.com/v1/search/news.json",
    "https://naverapihub.apigw.ntruss.com/search/v1/news",
    "https://naverapihub.apigw.ntruss.com/search/v1/news",
  ]);
});

test("A Developers Center key keeps working and never reaches API HUB", async (t) => {
  const urls: string[] = [];
  t.mock.method(axios, "get", async (url: string, config: Config) => {
    urls.push(url);
    assert.deepEqual(config.headers, { "X-Naver-Client-Id": "dev-id", "X-Naver-Client-Secret": "dev-secret" });
    return { status: 200, data: { items: [] } };
  });
  assert.equal((await requestNaverNews({ clientId: "dev-id", clientSecret: "dev-secret" }, query, { timeout: 1 })).kind, "developers");
  assert.deepEqual(urls, ["https://openapi.naver.com/v1/search/news.json"]);
});

test("Quota and server errors are not mistaken for the wrong key type", async (t) => {
  for (const status of [429, 500]) {
    let calls = 0;
    const mock = t.mock.method(axios, "get", async () => { calls++; throw rejected(status); });
    await assert.rejects(requestNaverNews({ clientId: `quota-${status}`, clientSecret: "s" }, query, { timeout: 1 }),
      (err: { response?: { status?: number } }) => err.response?.status === status);
    assert.equal(calls, 1);
    mock.mock.restore();
  }
});

test("A permission refusal is reported over a plain authentication refusal", async (t) => {
  t.mock.method(axios, "get", async (url: string) => { throw rejected(url.includes("openapi") ? 403 : 401); });
  await assert.rejects(requestNaverNews({ clientId: "no-permission", clientSecret: "s" }, query, { timeout: 1 }),
    (err: { response?: { status?: number } }) => err.response?.status === 403);
});
