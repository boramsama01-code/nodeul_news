import axios from "axios";

// Naver issues news-search keys in two places and they are not interchangeable:
// the older Developers Center and NAVER API HUB (Naver Cloud). The response
// body is the same, only the address and header names differ.
export type NaverKeyKind = "developers" | "apihub";

const ENDPOINTS: Record<NaverKeyKind, { url: string; headers: (id: string, secret: string) => Record<string, string> }> = {
  developers: {
    url: "https://openapi.naver.com/v1/search/news.json",
    headers: (id, secret) => ({ "X-Naver-Client-Id": id, "X-Naver-Client-Secret": secret }),
  },
  apihub: {
    url: "https://naverapihub.apigw.ntruss.com/search/v1/news",
    headers: (id, secret) => ({ "X-NCP-APIGW-API-KEY-ID": id, "X-NCP-APIGW-API-KEY": secret }),
  },
};

export interface NaverNewsQuery { query: string; display: number; start?: number; sort?: "date" | "sim" }

// Remembers which kind the current key is, so only the first call may try both.
let known: { clientId: string; kind: NaverKeyKind } | undefined;

const statusOf = (err: unknown) => (err as { response?: { status?: number } })?.response?.status;
const isRejected = (err: unknown) => statusOf(err) === 401 || statusOf(err) === 403;

/**
 * Calls the news search with whichever service accepts the key. A second
 * service is tried only when the first one refuses the key itself; quota,
 * network and server errors are reported as they are. Redirects are never
 * followed because the custom credential headers would be forwarded.
 */
export async function requestNaverNews<T>(
  credentials: { clientId: string; clientSecret: string },
  params: NaverNewsQuery,
  options: { timeout: number; attempt?: <R>(run: () => Promise<R>) => Promise<R> },
): Promise<{ data: T; status: number; kind: NaverKeyKind }> {
  const { clientId, clientSecret } = credentials;
  const attempt = options.attempt ?? (<R>(run: () => Promise<R>) => run());
  const order: NaverKeyKind[] = known?.clientId === clientId && known.kind === "apihub"
    ? ["apihub", "developers"] : ["developers", "apihub"];
  let rejection: unknown;
  for (const kind of order) {
    const { url, headers } = ENDPOINTS[kind];
    try {
      const response = await attempt(() => axios.get<T>(url, {
        params, maxRedirects: 0, headers: headers(clientId, clientSecret), timeout: options.timeout,
      }));
      known = { clientId, kind };
      return { data: response.data, status: response.status, kind };
    } catch (err) {
      if (!isRejected(err)) throw err;
      // 403 means the key was recognised but lacks permission: more specific than 401.
      if (rejection === undefined || statusOf(err) === 403) rejection = err;
    }
  }
  throw rejection;
}
