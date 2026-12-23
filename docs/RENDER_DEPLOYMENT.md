# 노들섬 뉴스스크랩 — Render 웹서비스 + Neon PostgreSQL

## 현재 구성

- 웹사이트 `https://nodeul-news.onrender.com`은 Render의 무료 Node 웹서비스입니다. 15분 동안 접속이 없으면 절전 상태가 될 수 있습니다.
- 데이터베이스는 같은 계정의 별도 Neon 프로젝트 `nodeul-news`(Singapore, PostgreSQL 16)입니다. 기사, 작업 이력, 암호화된 API 설정을 여기에 저장합니다.
- 매일 한 번 GitHub Actions의 `daily-collect` 예약 실행이 잠든 서버를 깨우고 `POST /api/crawl/daily`로 최근 기사 수집을 요청합니다. 수집이 끝날 때까지 상태를 조회하므로 그동안 서버가 잠들지 않습니다.
- 수집 기간은 서버가 정합니다. 기본은 오늘을 포함한 최근 4일이고, 지난 실행이 빠졌으면 마지막으로 확인한 날짜부터(최대 31일) 다시 찾습니다.
- 예약 시각은 한국 시간 03:43이지만 GitHub 사정으로 몇 시간 늦게 시작할 수 있습니다. 바로 실행하려면 GitHub의 Actions → daily-collect → Run workflow를 누릅니다.
- 공개 저장소에 60일 동안 활동이 없으면 GitHub가 예약 실행을 끕니다. 비공개 저장소에는 이 제한이 없습니다. 이틀 넘게 자동 수집이 없으면 수집·설정 화면에 경고가 나옵니다.
- 서버 안의 타이머(`RUN_SCHEDULER`)는 잠든 동안 멈추므로 계속 꺼 둡니다. 직접 요청한 긴 수집 중에는 수집 화면을 열어 둡니다.
- 과거 기사 재점검은 하루에 한 달만, 달마다 최대 10번까지 합니다. 네이버·다음이 사람 확인(CAPTCHA)을 요구해 쉬는 중이면 건너뜁니다. 한꺼번에 반복하면 차단되어 새 기사 수집까지 막힙니다.
- 네이버 키는 개발자 센터 키와 네이버 클라우드 NAVER API HUB 키를 모두 받습니다. 어느 쪽 키인지는 첫 호출 때 자동으로 확인합니다.
- 사이트에는 관리자 로그인이 없습니다. 기존의 동일 URL·수집 경로 집계 규칙은 유지합니다.

## 설정의 기준

- `render.yaml`은 Render 웹서비스의 비밀이 아닌 설정을 관리합니다. 삭제된 Render PostgreSQL 리소스는 더 이상 선언하지 않습니다.
- `DATABASE_URL`은 Neon에서 발급한 연결 문자열을 Render 서비스의 환경 변수로 저장합니다. 값은 코드, 문서, Git 이력, 로그에 넣지 않습니다. Blueprint의 `sync: false`는 새 서비스를 만들 때만 값을 요청하며, 기존 서비스의 수동 설정은 유지합니다.
- `CONFIG_ENCRYPTION_KEY`는 Render의 기존 값을 그대로 유지합니다. 이를 바꾸면 기존 DB에 암호화된 설정을 읽을 수 없습니다.
- `DEPLOYMENT_MODE=neon-free`이며 `DATABASE_EXPIRES_AT`는 빈 값입니다. 설정 화면의 옛 Render DB 만료 안내가 보이지 않아야 합니다.
- 기존 Render 무료 PostgreSQL은 2026-11-21에 만료되었고 유예 기간 뒤 삭제되었습니다. 오래된 `DATABASE_URL`은 더 이상 사용할 수 없습니다.

## 자료 복원과 확인

- 서버 시작 시 `deploy/init.sql`로 기존 자료를 지우지 않고 스키마를 준비합니다.
- `IMPORT_ARCHIVE_ONCE=true`는 비어 있는 DB에 한하여 `nodeulnews_data.sql`을 한 번 가져옵니다. 이미 기사가 있으면 재배포로 중복 복원하지 않습니다.
- 저장소 백업에는 기사 6,041행이 있으며, 그중 2026년 발행 행은 2,140개입니다. 백업에 기록된 최신 발행일은 2026-07-02입니다. 2026-12-18 복원 직후 화면의 관련성 필터가 적용된 2026년 기사 수는 1,759건입니다. Render DB가 살아 있을 때 마지막으로 확인한 같은 화면 집계 4,971건과는 차이가 있습니다. 새 DB 연결만으로 이 누락분이 자동 회복되지는 않습니다.
- 배포 뒤 `/api/healthz`가 200인지, 기사 목록과 2026년 통계가 실제 복원 결과를 보여주는지 확인합니다. 누락 기간 재수집은 검색 서비스의 조회 한도와 RSS 보관 기간에 따라 결과가 제한될 수 있습니다.
- Neon 무료 요금제에는 프로젝트당 PostgreSQL 저장공간과 월간 사용량 한도가 있습니다. 주기적으로 외부 백업을 보관해야 합니다.

## 참고

- [Render 환경 변수](https://render.com/docs/configure-environment-variables)
- [Render 무료 서비스와 DB 만료](https://render.com/docs/free)
- [Neon 요금제와 무료 한도](https://neon.com/docs/introduction/plans)
