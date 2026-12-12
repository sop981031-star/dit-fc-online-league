# MATCH COMMENTS V1 · 승인 대기

운영 기준 2747deb. dev/match-comments-v1에서 c4144d2는 검토용 SQL 및 격리 DB 검증, 8edcf18은 index.html 및 match-comments.js/css. 운영 DB와 main에 미적용. 2.1과 독립.

## 확인 결과
- 읽기 전용으로 league_season_archives_v124 시즌 3 완료 경기 및 보관 전 작성 시각과 대조. 4번 3건, 22번 1건, 23번 2건. 원본 유지, 신규 경기로 매핑하지 않음. 기존 계정 FK가 삭제를 전파하므로 승인 후 적용 시점에 private 보존 사본을 만들며 불명확한 항목은 귀속 NULL. 적용 전 계정 폐기 시 기존 댓글에 영향 가능.
- scripts/test-match-comments.mjs를 @electric-sql/pglite 0.6.3이 있는 격리 환경에서 저장소 루트 기준으로 실행. 모의 auth.uid와 PostgreSQL anon/authenticated 역할, 실제 검토 SQL의 RLS·트리거 검증 통과. 4개 대회, 친선·미완료·없는 경기 차단, 500자 경계, 위조·타인 수정 차단, 관리자 삭제, 복원 및 재발급 후 보존. 기존 사용자 UUID를 공개 피드에서 제외.
- Chromium 격리 응답으로 320/360/1280px, 4·5탭, 미연동 완료 경기, 친선 미노출, 비로그인 열람 및 모의 작성·수정·삭제 요청 확인. Preview에 ?comments-demo=1#/league/season4/matches 사용 시 브라우저 메모리만 이용. 실제 인증 권한 검수와 분리.
- 기존 일정의 키는 v144_matches.id. 결과 초기화 시 같은 키로 보존하고 기존 댓글 열람 가능. 실제 경기 행 삭제는 FK RESTRICT. 기존 정규·컵 운영은 경기 행을 삭제하지 않는지 적용 직전 확인.

## 재개
오너 승인 전 배포 금지. 실제 Supabase Auth 및 PostgREST 연결은 미검증. 격리 프로젝트가 확보되면 실제 계정별 권한, API 반환과 기존 RLS 상호작용, 보관 사본 건수 확인. 승인 후 백업 및 6건 재확인, review/match-comments.sql 단일 트랜잭션 적용, API 접근·스키마 캐시 및 비로그인 피드 검증 후 앱 반영. 장애 시 직전 앱 복원 후 신규 쓰기 권한 회수, 댓글·보존 사본 유지. 기존 Cron, 연동, 경기 집계 수정 없음.
