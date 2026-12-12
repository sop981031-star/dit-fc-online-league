# DFL 2.0 개발 인계
기준 main f120c03. dev/grand-redesign-v2 전용. 운영 반영 전 오너 승인 필요.
각 단계 커밋은 다음 단계에 기록한다. 최신 ID는 git log -1로 조회한다.

## P1 · 구조 및 격리
config.js에서 Preview의 운영 Auth·Edge·저장 요청을 차단하고 공개 테이블 읽기와 조회 RPC만 허용한다. 실사용 계정 로그인과 쓰기 검증은 격리 환경에서만 수행한다. 예약은 main 전용이다. 인계 SHA256 검증 통과.

|영역|기존 연결 및 구현 경계|
|---|---|
|01·04|index.html v140Navigation, v145AppRouting, v147Live, v143 뉴스, 서비스 워커와 계정 메뉴|
|05~08·12|v144SeasonManager의 standings, fixtures, matchCard, 공식 상세 캐시와 v130 친선 details. v144_matches와 league_preseason_matches_v1298 분리|
|02·03·13|v1461_players, v1402ArrangeProfile, v142LoadCareer, squad-lineup.mjs, advanced-stats-ui.mjs. 선수 본인 편집, 45초 캐시와 무효화|
|09~11|best-xi.js, awards-ui.js, yashin.js, cupPanel. 기존 RPC 순위·진출 판정|
|14·15|media_news_posts 및 편집자 전용 API, legacy.js, v144_archives, league_season_archives_v124|
|16|관리자 v144_season_action, v1272 준비, v1273 대진, dfl_s4_manage_result. 상태 변경은 서버 권한과 리비전 확인 필요|

운영 함수 정의 조회 결과 생성·대진 확정·결과·동기화·수상에 시즌 4 종속성이 있다. 공개 시즌 선택을 관리 ID로 사용하지 않는다. 타 시즌 쓰기는 검증된 서버 지원이 필요하다. 자동 보도 대상은 시즌 전환 전 별도 검토.
다음 단계 P2 공통 화면과 경기 경로.

## P2 · 주요 화면
P1 bd5b130. index.html, grand.css에서 공통 헤더, 홈 뉴스와 공식 결과, 순위 상세, 일정 그룹, 리그 수상 연결 및 경기 탭 구현. 기존 방송과 경기 저장 경로 사용. 브라우저 회귀는 P6에서 진행. 다음 P3 선수단과 프로필. 운영 미반영.

## P3 · 프로필
P2 3aff2c5. index.html, advanced-stats-ui.mjs, grand.css. 목록 단일 열, 프로필 시즌 선택과 최근 경기 분리, 친선 상세, 포메이션·전체 명단에서 같은 dialog 사용. 통합 키는 운영 SQL의 mod(card,1000000)와 대조. 모듈 문법 통과. 다음 P4 수상·미디어 검수. 운영 미반영.

## P4 · 미디어 및 수상
P3 1ae5c95. index.html, grand.css, best-xi.js. 실제 XI 조회로 통일, 수상 배너와 엠블럼, 컵 단일 선택, 뉴스 분류 및 명예의 전당 변경. media_news_posts에 본문 열이 없어서 빈 본문은 생략한다. 다음 P5 운영 대상 검증. 운영 미반영.

## P5 · 관리 화면과 LEVEL 3 후보
P4 76c05eb. index.html, grand.css, operations.js, review/season-operations.sql. 관리자 화면 5개 그룹, 10개 메뉴. 현재 시즌과 미등록 준비본을 분리하고 복수 대상은 저장을 거절한다. 기존 v144_season_action을 재활용한다. 운영 DB에는 적용하지 않은 검토용 SQL이며 Preview에서는 관리자 변경을 차단한다.
PGlite 격리 검증에서 기존 v144_season_action 정의와 모의 테이블로 권한 없는 호출, 중복 저장, 다른 시즌 접근 및 보관 잠금 확인. 8명 정규 28경기, 준결승 4, 결승 2, 슈퍼컵 1 및 보관 후 다음 준비 대상 6 확인.
남은 범위는 실제 인증·RLS·시간차 경합, 시즌 5 이후 넥슨 자동 연동과 수상·결과 정정 호환성 및 P6. 자동 보도는 시즌 전환 전 대상 ID 검토 필요. 운영 미반영.

## P6 · 1차 통합 검수 및 재개 지점
P5 a5c9b59. index.html에서 요약 경기의 관리 작업을 제거하고 grand.css에서 헤더 높이, 진행률, 하위 탭과 프로필 정렬을 수정했다. 이번 검수의 판정은 **운영 반영 보류**다. main f120c03, 운영 DB 및 자동 보도 예약 변경 없음. 추가 구매 0원.

- Chromium 모의 응답, 320/390/768/960/1280px. 홈·리그·팀/선수 순위·수상·일정·공식 상세·컵·친선·뉴스·명예·참가자·프로필·선수단·팝업·운영 준비에서 문서 가로 넘침 없음. 헤더 96/96/76/76/76px. 포메이션과 전체 목록에서 각각 대화상자 1개. 클래스 및 포지션 외부 메타데이터 요청 실패 상태 포함. 원본 이미지와 확대 글꼴 대조는 미완료.
- 모의 LIVE 링크와 종료 시 숨김, 대표 기사 제외 3건, 화살표 1→2 및 스와이프 2→1 확인. 관리자 조건 모의로 5개 그룹 10개 메뉴, 다음 시즌 미개설 표시와 Esc 닫기 확인. 비로그인 관리 진입 숨김. Preview 저장·운영 RPC·연동 함수 POST 각각 403 확인.
- node scripts/test-smart-match-sync.mjs 및 node scripts/test-squad-lineup.mjs 통과. 실제 Cron·API 실행은 하지 않았다.
- 임시 PGlite와 합성 데이터. 저장소의 시즌 4 결과 관리·V1 SQL로 13지표, 최소 시도, 공동 순위, 미산정, 50행 경계, 정정·미완료 복원·재연동, 중복 차단과 친선 원본 보존 확인. 야신 응답은 모의다. P5 시나리오 재통과. 뉴스 트랜잭션에서 누락 이미지, 초안 저장, 다른 작성자 및 구버전 거절, 발행 및 동일 요청 재실행 검증. 실제 Storage 정책이나 Edge 인증 검증은 포함하지 않는다.
- 재개 순서. 검토 SQL의 권한·잠금과 다음 시즌 연동을 독립 테스트 백엔드에서 검증하고 시즌별 수상·통산·XI·과거 기록을 기준 자료와 대조한다. 계정별 서버 권한과 편집·백업, 실영상·자동 보도 중복, 실제 이미지·긴 이름·글꼴 확대와 16개 승인본 대조를 마친다. 이후 오너·기획팀 검수 및 별도 배포 승인 필요. 개발 브랜치를 바로 병합하지 않는다.

## Revision B01 · fa3e520 기준
dev/grand-redesign-revision. 헤더의 구형 5등분·글꼴 축소 선택자를 분리하고 공통 UI 규격 추가. 320/390/768/960/1280px 캡처 검수, 390px 메뉴 15px, 960px 메뉴 16px. 다음 B02. 운영 미반영.

## Revision B02 · B01 f1b4a32
index.html, sports.css, theme-v15.css, grand.css. 시즌 선택·단일 제목·리그 홈 2열·팀 순위·경기 필터·홈 기사·참가자 행 재구성. 모의 390/960 캡처 대조, 5개 폭 가로 넘침 없음. 프로필의 기존 팝업 구조, 경기 상세 전용 화면과 실제 이미지·데이터 대조는 미완료. 다음 B03. 운영 미반영.

## Revision B03 · B02 8c6f0f8
index.html, grand.css, sports.css, theme-v15.css, best-xi.js, awards-ui.js, yashin.js. 개인상 배너 공통화, XI 공동 후보 복귀·PC 열, 경기장 자산 및 명예의 전당 진입 정리. 구형 모바일 마지막 열 숨김 제거. 390/960 모의 캡처, 수상 4종과 컵 3종, 명예 4시즌 전환, 순위표 복귀와 상세 셀·승점 표시 확인. 외부 선수 사진, 시즌 3 우승 확정 자료, 긴 공동 선두 대조 미완료. 다음 B04. 운영 미반영.

## Revision B04 · B03 2478d81
operations.js, index.html, dfl-release-header.css, grand.css, sports.css. 관리 메뉴와 선택 업무를 분리하고 PC에서 준비 현황을 먼저 조회한다. 모바일 목록 복귀와 미저장 취소, 운영진 해제 시 닫힘, 시즌 1~4 선택, 경기 상세 전환과 목록 복귀, 참가자 프로필 진입 확인. B02에 남았던 경기 상세 단독 표시와 프로필 헤더도 조정했다. 모의 검증 범위이며 관리자 RPC는 검토 SQL 전용으로 유지한다.
재개 지점은 독립 인증·Storage·연동 환경 구성, 실제 사진·공동 후보·과거 확정 자료 대조, 시즌 5 이후 자동화 및 수상 처리다. 운영 미반영. B04 ID는 git log -1로 조회한다.

## 오너 검수 수정 · 기준 424e1bd
index.html, advanced-stats-ui.css, sports.css, theme-v15.css, best-xi.js. 순위 제목·시즌 선택·상위 탭 유지. 커리어는 오너의 사진 4를 우선 적용하고 통산 산식은 유지했다. XI는 서버 순서상 첫 후보를 자리별로 배치하고 공동 후보 전원은 별도 목록과 상세에서 유지한다.
Chromium 모의 데이터로 320/390/412/768/960/1280의 탭 전환 좌표, 11자리 12명 및 공동 후보 상세, 긴 이름 검증. 커리어 포스터 확대와 공식 탭 복귀 확인. 선수 CDN 사진과 운영 계정별 기록은 별도 확인 필요. Preview 전용.

## 배포 전 검수 · 승인 기준 c9cc1bc
디자인 동결. index.html, operations.js에서 공식 경기 진입·시즌 4 결과 저장 전 미설치 dfl_operations 의존 제거. v144_seasons 단일 운영 시즌 확인 후 기존 서버 권한·시점 검증 유지.
scripts/test-release-guards.mjs(모의 저장 차단·통산 중복), smart-match-sync 및 squad-lineup 테스트 통과. 읽기 전용 점검 시 19경기 연동, 119골, 야신 2명·발롱 10명·XI 12명 점수 대조.
배포 보류. 별도 인증 테스트 환경에서 역할별 경기 변경·재집계·뉴스 발행 및 영상 재생 검증 필요. 공통 시즌 관리는 review/season-operations.sql 검토·검증 필요. 시즌 4 고정 조회·연동·보도 예약의 다음 시즌 대응 미완료. 운영 DB·예약·Production 변경 없음.

## DFL 2.0 시즌 4 한정 배포 / 2.1 재개 지점
- operations.js에서 다음 시즌 준비와 공통 RPC 경로 분리. 시즌 4 active/playoffs만 기존 관리 화면으로 연결. 과거 보관 목록은 v144_archives 읽기만 사용. index.html은 권한 변경 시 15초 캐시 재사용 방지.
- 외부 요청 차단 Chromium 모의 검수. 390px active 및 1200px playoffs에서 경기 관리, advance/complete 요청 대상 4, 보관 목록, 시즌 변경 진입 차단 확인. 실제 역할별 인증·쓰기·변경 후 재집계, 뉴스 발행 및 보도 연계, 실영상 재생, 전체 통산·보관 원본 대조 미검증. 운영 반영 없음.
- 2.1 재개(시즌 5 개막 전) — git show 309b517:operations.js 로 공통 운영 UI 원본 확인 후 이번 권한·시점 검사와 병합. review/season-operations.sql 유지, 운영 미적용. 격리 DB에서 운영진 권한, 동시 수정, 대진 확정, 개막·컵·종료 및 보관 불변성 검증 후 전환. index.html, best-xi.js, advanced-stats-ui.mjs, yashin.js, nexon-league-fixture-link 및 자동 연동·보도 예약의 시즌 4 고정값 점검. 예약 변경은 사전 별도 보고.
