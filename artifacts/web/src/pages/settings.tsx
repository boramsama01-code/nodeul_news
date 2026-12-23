import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DailyCollectionAlert } from "@/components/daily-collection-alert";

interface Configuration {
  naverApi: { configured: boolean };
  ai: { configured: boolean };
  crawlIntervalMinutes: number;
  deployment?: { cloud: boolean; trial: boolean; databaseExpiresAt: string | null; schedulerEnabled: boolean; historicalAuditEnabled?: boolean; revision?: string | null };
  dailyCollection?: { finishedAt: string; status: string; range: { start: string; end: string }; collected: number } | null;
}
export default function SettingsPage() {
  const client = useQueryClient();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  async function saveKeys() {
    setSaving(true); setMessage("");
    try {
      const response = await fetch("/api/settings/naver-key", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({clientId,clientSecret})});
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        setMessage(typeof result?.error === "string" ? result.error : "키 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.");
        return;
      }
      setClientId(""); setClientSecret("");
      setMessage("네이버 뉴스 검색 API 인증에 성공해 키를 저장했습니다.");
      await Promise.all([
        client.invalidateQueries({queryKey:["settings"]}),
        client.invalidateQueries({queryKey:["provider-health"]}),
      ]);
    } catch { setMessage("서버와 연결되지 않아 저장 결과를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요."); }
    finally { setSaving(false); }
  }
  const { data, isError } = useQuery<Configuration>({
    queryKey: ["settings"],
    queryFn: async () => {
      const response = await fetch("/api/settings");
      if (!response.ok) throw new Error("설정을 불러오지 못했습니다.");
      return response.json();
    },
  });
  const manualCloud = data?.deployment?.cloud === true && !data.deployment.schedulerEnabled;
  const daily = data?.dailyCollection;
  const manualDescription = `매일 아침 한 번, GitHub 예약 실행이 서버를 깨워 최근 기사를 자동으로 수집합니다. ${data?.deployment?.historicalAuditEnabled
    ? "아직 덜 확인된 과거 기사는 하루 한 달씩 이어서 재점검합니다. "
    : ""}날짜를 지정해 직접 수집할 수도 있습니다.`;
  const dailyStatus = daily
    ? `마지막 자동 수집: ${new Date(daily.finishedAt).toLocaleString("ko-KR", {timeZone:"Asia/Seoul"})} · ${daily.range.start} ~ ${daily.range.end} · 신규 ${daily.collected}건${daily.status === "done" ? "" : daily.status === "partial" ? " (일부 수집처 미확인)" : " (오류)"}`
    : "마지막 자동 수집: 아직 없음";
  return <div className="space-y-6 max-w-2xl mx-auto">
    <h2 className="text-2xl font-bold">운영 설정</h2>
    {data?.deployment?.revision && <p className="text-sm text-muted-foreground">현재 운영 버전: {data.deployment.revision.slice(0, 7)}</p>}
    {isError && <p role="alert">서버 설정을 불러오지 못했습니다.</p>}
    <DailyCollectionAlert cloud={manualCloud} finishedAt={daily?.finishedAt} />
    {data?.deployment?.trial && <Card className="border-amber-300 bg-amber-50"><CardHeader><CardTitle>무료 시험 운영 중</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-sm text-amber-950">
        <p>15분 동안 외부 요청이 없으면 서버가 절전 상태로 전환됩니다. 다시 접속하면 서버가 깨어나며 첫 화면이 열리기까지 약 1분 걸릴 수 있습니다.</p>
        <p>{manualCloud ? manualDescription : "자동 수집이 켜져 있으면 저장된 기록을 기준으로 재시작 후 누락 기간을 다시 검색합니다."} RSS 보관기간과 검색 한도 때문에 모든 과거 기사를 복원할 수는 없습니다.</p>
        <p>무료 웹서비스 실행시간은 같은 워크스페이스의 다른 무료 사이트와 월 750시간을 공유합니다. 절전 중에는 차감되지 않습니다.</p>
        <p>무료 데이터베이스 만료: {data.deployment.databaseExpiresAt ? new Date(data.deployment.databaseExpiresAt).toLocaleString("ko-KR", {timeZone:"Asia/Seoul"}) : "생성 후 30일"}. 만료 전에 기사 목록을 엑셀로 내보내고 운영 방식을 결정해 주세요.</p>
      </CardContent></Card>}
    <Card><CardHeader><CardTitle>네이버 API 키 등록</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm">네이버 Client ID와 Client Secret을 입력해 주세요. 네이버 개발자 센터 키와 네이버 클라우드 API HUB 키를 모두 쓸 수 있습니다. {data?.deployment?.cloud ? "키는 암호화하여 저장하며 서버가 재시작되어도 유지됩니다." : "키는 이 프로그램의 설정 파일에 저장됩니다."}</p>
        <label className="block text-sm">Client ID<Input type="password" autoComplete="off" value={clientId} onChange={e=>setClientId(e.target.value)} /></label>
        <label className="block text-sm">Client Secret<Input type="password" autoComplete="off" value={clientSecret} onChange={e=>setClientSecret(e.target.value)} /></label>
        <Button disabled={saving || !clientId.trim() || !clientSecret.trim()} onClick={saveKeys}>{saving ? "인증 확인 중" : "인증 후 키 저장"}</Button>
        {message && <p role="status" className="text-sm">{message}</p>}
      </CardContent>
    </Card>
    <Card><CardHeader><CardTitle>수집 연결</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p>네이버 API: {data ? (data.naverApi.configured ? "키 설정됨 (실제 호출 결과는 수집 이력 확인)" : "키 미설정") : "확인 중"}</p>
        <p>다음 뉴스: 웹 검색 방식으로 수집하며 카카오 API 키는 필요하지 않습니다.</p>
        <p>구글뉴스·언론사 RSS: 별도 API 키가 필요하지 않습니다.</p>
        <p>감성 분석: {data?.ai.configured ? "AI 사용, 실패 시 규칙 기반 분석" : "무료 규칙 기반 분석"}</p>
        {manualCloud ? <><p>{manualDescription}</p><p>{dailyStatus}</p></> : <p>자동 수집 간격: {data?.crawlIntervalMinutes ?? "—"}분. 한 번의 수집을 마친 뒤 기다리는 시간입니다. {data?.deployment?.cloud ? "서버 실행 중에 작동합니다." : "수집 프로그램이 실행 중일 때 적용됩니다."}</p>}
      </CardContent>
    </Card>
    <Card><CardHeader><CardTitle>설정 변경 방법</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>네이버 키는 위에서 등록할 수 있습니다. {manualCloud ? "수집할 날짜는 데이터 수집 화면에서 선택해 주세요." : `수집 간격은 ${data?.deployment?.cloud ? "Render 설정의 CRAWL_INTERVAL_MINUTES 값을 바꾼 뒤 재배포하면 적용됩니다." : "설치 폴더의 .env 파일에서 CRAWL_INTERVAL_MINUTES 값을 바꾼 뒤 프로그램을 다시 실행해 주세요."}`}</p>
        <p>실제 실행 여부와 수집처 오류는 데이터 수집 화면의 ‘최근 수집 이력’에서 확인할 수 있습니다.</p>
      </CardContent>
    </Card>
  </div>;
}
