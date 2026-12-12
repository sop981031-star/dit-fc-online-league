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
