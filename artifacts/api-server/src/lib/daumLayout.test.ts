import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import axios from "axios";
import { crawlWarnings } from "./crawlRuntime";
import { crawlDaumNews, extractDaumCards } from "./crawlerSources";
import { COLLECTION_KEYWORDS } from "./newsRelevance";

// Shape of the search result list observed on 2026-12-23, with invented text.
const card = (url: string, title: string, press: string, date: string, daumNews = false) => `
<li data-docid="x"><div class="c-tit-doc"><div class="area_tit"><div class="inner_header">
  <a class="item-writer" href="https://v.daum.net/channel/1/home"><strong class="tit_item" title="${press}"><span class="txt_info">${press}</span></strong></a>
  <span class="txt_docinfo">${date}</span>${daumNews ? `<a class="txt_docinfo" href="${url}">다음뉴스</a><span class="txt_docinfo">3</span>` : ""}
</div></div></div><div class="wrap_news"><div class="wrap_thumb"><a class="thumb_bf" href="${url}"><img alt="${title}"></a></div>
<div class="wrap_cont"><a class="tit_main fn_tit_u" href="${url}"> ${title} </a><a class="desc" href="${url}"> <b>노들섬</b> 행사 요약 </a></div></div></li>`;
const page = (cards: string, total = 1) => `<html><body><ul class="list_tab"><li><a href="/x">통합</a></li></ul>
<ul class="list_news">${cards}</ul><script>var totalPage: ${total}</script></body></html>`;

test("The current Daum layout yields title, summary, press and date", () => {
  const cards = extractDaumCards(page(card("http://v.daum.net/v/20261221165403850", "노들섬 전시", "가나일보", "2026.12.21", true)));
  assert.equal(cards.length, 1);
  assert.deepEqual({ ...cards[0], signature: undefined, dateText: cards[0]!.dateText.slice(0, 10) }, {
    url: "http://v.daum.net/v/20261221165403850", title: "노들섬 전시", content: "노들섬 행사 요약", press: "가나일보", dateText: "2026.12.21", signature: undefined,
  });
});

test("Daum collection reads the current layout, including press-hosted articles", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "daum-layout-"));
  const saved = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  t.after(async () => {
    if (saved === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = saved;
    await rm(dir, { recursive: true, force: true });
  });
  let calls = 0;
  t.mock.method(axios, "get", async (_url: string, config: { params: { q: string } }) => {
    if (config.params.q !== COLLECTION_KEYWORDS[0]) return { status: 200, data: "검색결과가 없습니다" };
    calls++;
    return { status: 200, data: page(
      card("http://v.daum.net/v/20261221165403850", "노들섬 전시", "가나일보", "2026.12.21", true) +
      card("https://cp.news.search.daum.net/p/185858978", "노들섬 공연", "다라신문", "2026.12.20") +
      card("https://cp.news.search.daum.net/p/185000000", "노들섬 지난 소식", "다라신문", "2026.11.30")) };
  });
  const warnings: string[] = [];
  const articles = await crawlWarnings.run(warnings, () => crawlDaumNews("2026-12-01", "2026-12-22"));
  assert.deepEqual(articles.map(a => [a.url, a.mediaName, a.publishedAt.toISOString().slice(0, 10)]), [
    ["http://v.daum.net/v/20261221165403850", "다음뉴스(가나일보)", "2026-12-21"],
    ["https://cp.news.search.daum.net/p/185858978", "다음뉴스(다라신문)", "2026-12-20"],
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(warnings, []);
});
