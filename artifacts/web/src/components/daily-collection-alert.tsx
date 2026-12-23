const STALE_HOURS = 48;

// GitHub can switch off or skip the daily schedule without telling the app, so
// the screens say so once two days pass without a run.
export function DailyCollectionAlert({ cloud, finishedAt }: { cloud?: boolean; finishedAt?: string | null }) {
  if (!cloud || !finishedAt) return null;
  const hours = (Date.now() - new Date(finishedAt).getTime()) / 3600_000;
  if (!(hours > STALE_HOURS)) return null;
  return <div role="alert" className="p-3.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-950 text-sm">
    <p className="font-medium">자동 수집이 {Math.floor(hours / 24)}일째 실행되지 않았습니다.</p>
    <p className="mt-1">GitHub 저장소의 Actions → daily-collect에서 예약이 꺼져 있으면 Enable workflow를, 켜져 있으면 Run workflow를 눌러 주세요. 다시 실행하면 빠진 기간(최대 31일)도 함께 수집합니다.</p>
  </div>;
}
