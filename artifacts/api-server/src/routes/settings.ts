import { Router, type IRouter } from "express";
import { setKakaoApiKey, deleteKakaoApiKey, isKakaoApiKeySet, setNaverKeys } from "../lib/configStore";
import { recordProviderHealth } from "../lib/providerHealth";
import { logger } from "../lib/logger";
import { requestNaverNews } from "../lib/naverSearchApi";
import { readDailyCollection } from "../lib/dailyCollection";
import axios from "axios";

const router: IRouter = Router();
router.post("/settings/naver-key", async (req, res): Promise<void> => {
  const { clientId, clientSecret } = req.body ?? {};
  if (typeof clientId !== "string" || typeof clientSecret !== "string" || !clientId.trim() || !clientSecret.trim() || clientId.length > 512 || clientSecret.length > 512) {
    res.status(400).json({ error: "Client ID와 Client Secret을 모두 입력해 주세요." }); return;
  }
  const id = clientId.trim();
  const secret = clientSecret.trim();
  // Verify the candidate before replacing the active configuration. Never
  // forward custom credential headers to a redirect or log the request.
  let status: number | undefined;
  let verified = false;
  try {
    const response = await requestNaverNews<{ items?: unknown }>(
      { clientId: id, clientSecret: secret }, { query: "노들섬", display: 1 }, { timeout: 8000 });
    status = response.status;
    verified = status === 200 && Array.isArray(response.data?.items);
  } catch (err) {
    status = (err as { response?: { status?: number } })?.response?.status;
  }
  if (!verified) {
    const reason = status === 401 ? "네이버 개발자 센터와 API HUB 모두 인증을 거절했습니다(401). 같은 앱의 Client ID와 Client Secret인지, 그 앱에 뉴스 검색 API가 추가돼 있는지 확인해 주세요."
      : status === 403 ? "네이버가 접근을 거절했습니다(403). 키를 발급받은 곳에서 검색 API 이용 권한을 확인해 주세요."
      : status === 429 ? "네이버 요청 한도에 도달했습니다(429). 잠시 후 다시 시도해 주세요."
      : "네이버 뉴스 검색 API 응답을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.";
    res.status(status === 401 || status === 403 ? 400 : 503).json({ error: `${reason} 기존 설정은 유지했습니다.` });
    return;
  }
  await setNaverKeys(id, secret);
  await recordProviderHealth("naver_api", {
    status: "ok", httpStatus: 200, checkedAt: new Date().toISOString(),
    reason: "키 등록 시 뉴스 검색 API 인증 성공. 기간별 검색 범위는 수집 시 확인합니다.",
  }).catch(() => logger.warn("Could not update Naver API health after key validation"));
  res.json({ ok: true });
});

// GET /api/settings — returns current config status (never exposes keys)
router.get("/settings", async (_req, res): Promise<void> => {
  const kakaoSet = isKakaoApiKeySet();
  const daily = await readDailyCollection().catch(() => undefined);
  res.json({
    naverApi: { configured: !!(process.env.NAVER_CLIENT_ID && process.env.NAVER_CLIENT_SECRET) },
    ai: { configured: !!process.env.ANTHROPIC_API_KEY },
    deployment: {
      cloud: process.env.STATE_BACKEND === "postgres",
      trial: process.env.DEPLOYMENT_MODE === "free-trial",
      databaseExpiresAt: process.env.DATABASE_EXPIRES_AT || null,
      schedulerEnabled: process.env.RUN_SCHEDULER === "true",
      historicalAuditEnabled: !!process.env.AUTO_AUDIT_START_DATE,
      revision: process.env.RENDER_GIT_COMMIT || null,
    },
    dailyCollection: daily ? { finishedAt: daily.finishedAt, status: daily.status, range: daily.range, collected: daily.collected } : null,
    crawlIntervalMinutes: Number(process.env.CRAWL_INTERVAL_MINUTES || 30),
    kakaoApiKey: {
      configured: kakaoSet,
      masked: null,
    },
  });
});

// POST /api/settings/kakao-key — save & validate Kakao REST API key
router.post("/settings/kakao-key", async (req, res): Promise<void> => {
  const { key } = req.body as { key?: string };
  if (!key || typeof key !== "string" || key.trim().length === 0) {
    res.status(400).json({ error: "키를 입력해 주세요." });
    return;
  }

  const trimmedKey = key.trim();

  // Quick validation — call Kakao API with the key
  try {
    await axios.get("https://dapi.kakao.com/v2/search/web", {
      headers: { Authorization: `KakaoAK ${trimmedKey}` },
      params: { query: "노들", size: 1 },
      timeout: 8000,
    });
  } catch (err: unknown) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 401 || status === 403) {
      res.status(400).json({ error: "유효하지 않은 REST API 키입니다. 카카오 개발자 콘솔에서 확인해 주세요." });
      return;
    }
    // Network error etc — still save, might be transient
    logger.warn({ status }, "Kakao key validation request failed (non-auth), saving anyway");
  }

  await setKakaoApiKey(trimmedKey);
  logger.info("Kakao REST API key updated");

  res.json({ ok: true, masked: `${trimmedKey.slice(0, 4)}${"*".repeat(Math.max(0, trimmedKey.length - 4))}` });
});

// DELETE /api/settings/kakao-key — remove saved key
router.delete("/settings/kakao-key", async (_req, res): Promise<void> => {
  await deleteKakaoApiKey();
  logger.info("Kakao REST API key removed");
  res.json({ ok: true });
});

export default router;
