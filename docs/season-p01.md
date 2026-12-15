# DFL 2.1 시즌 관리 P01 인계

기준 main 9b632cb980faa770bdf71e315c683d6e2ecb10c7 · 원본 309b517 · 개막 승인 보류

## 복구 범위

operations.js의 기존 installOperations(window.dflPlanFixtures) 호출은 그대로 유지한다. 기본 모드에는 준비 메뉴가 없고 S4 active/playoffs 재조회, 권한·사용자 변경 감지, 기존 경기/시즌 진행, 보관 조회를 사용한다. 두 번째 인자에 격리 클라이언트를 주입하는 검수에서만 draft 저장·대진 미리보기/확정·prepare·start·score·advance·complete를 제공한다. 격리 모드의 공통 쓰기 대상은 5 이상이다. 실제 계정이나 운영 클라이언트를 주입하지 않는다. 이 선택은 UI 분기이며 서버 권한을 보장하지 않는다. 디자인·라우팅·운영 설정 변경 없음.

기존 docs/grand-redesign.md P4의 PGlite 결과와 2.1 재개 지점을 대조했다. 기존 prepare 최소 8명과 복구 전 2명 허용의 불일치를 조정했다. 검토 SQL에서 8~32명, 숫자형 0~99점, 양쪽 미입력 검사를 적용했다. review 파일은 설치하지 않았다.

## 의존성 조사

[파일별 행 색인](season-index.md)은 git 추적 소스·SQL·스타일·설정·테스트에서 식별자를 검색한 결과다. scripts/season-inventory.py로 재생성한다. v144 등 버전명은 넓게 포함했다. 동적으로 합성되는 키와 외부 예약 본문은 정적 검색으로 확정할 수 없다. 과거 migration은 변경하지 않고 후속 SQL을 추가한다.

| 영역 | 재사용 근거 | 전환에 필요한 작업 |
|---|---|---|
| 준비 및 대진 | index.html calculate, v1272/1273, league_seasons_v127 및 states의 draft, revision, 원형 회전, 홀수 부전 | 3355·3382·3450·6464의 대상 4 제거. draft는 v144에 넣지 않고 이전 종료 후에만 확정본 이관. 명단 변경 시 잠금 유지 |
| 화면·권한 | operations.js readDflCurrentSeason, index.html 5122–5155·6043–6154·6961 이후 | 조회 시즌과 단일 운영 시즌 분리. season4 해시·단축 경로 호환, 데이터 캐시에 시즌·권한·revision 포함. config·스타일·이미지의 S4 표기는 과거 자산 유지 |
| 결과·순위 | v144_matches, v144_season_action, dfl_s4_manage_result, 05000300 결과 수정·삭제와 링크 이력 | 서버에서 season+fixture+phase+slot+updated_at 확인. 정규 승점·득실차·득점·이름 순, UCL 1–4/2–3, UEL 5–8/6–7, 각 결승과 슈퍼컵 유지. 컵 무승부 거부. 정정 시 링크·통계·대진 잠금 재검사 |
| 자동 연동 | nexon-friendly-sync/index.ts claim/finish, official.mjs 40 유형·시작 시각·양측 계정/점수·페이지 탐색, sync_status/candidates/confirm | S4 RPC·트리거·작업 키 및 이어보기 상태를 시즌별 분리. 종료 경계와 재시도 중 시즌 변경 차단. 1건 자동·복수 선택 유지. nexon-league-fixture-link의 v127 draft 전용 4 하드코딩은 실경기 저장과 분리 |
| 친선·상세 | 공식 링크 및 cup_details, match_detail, timeline, GK 원본 | 원본 저장소 공유 시에도 공식 fixture에 유일하게 연결된 경기만 집계. 같은 match_id 친선 중복·다른 시즌 재사용 거부. 삭제·재연동 시 과거 원본 보존 |
| 득점왕·발롱도르 | index.html 6613 이후 player_totals를 owner별 합산, ballon_top10, 정규·공식 컵 링크 | 시즌별 참가자 ID와 선수 카드·소유자 조합 유지. 동률·구단 변경·누락 원본 검증. 시즌 간 홈 캐시 혼합 방지 |
| 야신상 | yashin.js와 s4_yashin_live/final, 정규 한정, 최소 6경기 | 고정 CHECK 및 원본·검토·확정 함수 분리. 복수 실출전 GK와 누락은 검토 대기, 상대 독립. 0 대입 금지. 사후 검토와 확정본 수정 권한 분리 |
| BEST XI | best-xi.js 14·47, dfl_best_xi(p_season), best_xi_finals | 인자가 있어도 live SQL은 4 고정. 정규+공식 컵, 선발 조건·포지션·공동 후보 유지. 종료 시 pending과 확정 구분 |
| 세부 통계 | index.html 6110의 dflReadAdvancedStats, advanced-stats-ui.mjs, advanced_source 트리거 및 10151514 SQL | 조회·저장 양쪽 시즌화. 선수단과 순위표에 동일 출전·성공/시도·최소 시도·결측 정책 적용. 원본 없는 과거 기록은 미집계 |
| 댓글·다시보기 | review/match-comments.sql fixture_id FK와 legacy_snapshot, dfl_has_replay의 official + match_key | v144 ID 유지, 구 match_num 추정 금지. 댓글 후보 SQL 적용 상태 미확인. replay의 season_id=4 제거 전 시즌·친선 키 충돌과 권한 검증 |
| 일정·프로필·과거 | index.html 2569–2587 사용자·날짜·시간, 5375–5531 프로필·통산, v124 및 v144_archives | 개인 접속 가능 시간은 공유하되 기간은 선택 시즌으로 제한. 1~3 보관 어댑터 유지, 현재와 보관 중복 제거, 개명·계정 삭제 이후에도 시즌별 전적·엠블렘 유지 |
| 자동 보도 | index.html 5622 media_news_posts, 기존 임시저장·발행 분리 | 외부 AUTO NEWSROOM V2 실행 본문·중복 키 미검증. 시즌+fixture+결과 버전별 기사 연결, 정정·재실행·종료 직후 이전 시즌 처리와 미발행 유지 검수. 예약 변경 별도 승인 |

## 보안 판정과 보관

운영 메타데이터 읽기에서 v144_season_action은 SECURITY DEFINER, 빈 search_path, authenticated 및 service_role 실행권, auth.uid와 league_admins 확인 구조다. v144_seasons에는 시즌 번호 PK와 상태 CHECK가 있고 단일 운영 시즌을 강제하는 유일 인덱스는 확인되지 않았다. 검토 RPC는 PUBLIC·anon 실행 회수, 관리자 재확인, advisory transaction lock 1273144, 행 잠금, revision·stage 검사를 사용한다. read도 잠그므로 장시간 조회 경합을 측정한다.

**개막 차단 사유** — 기존 함수의 prepare/start는 타 시즌을 검사하지 않는다. 격리 DB에서 관리자가 직접 호출해 active 2개를 재현하고 롤백했다. 일반 사용자의 권한 상승을 의미하지 않는다. 직접 score도 동일 revision·updated_at 검사가 없다. S4 호출자를 먼저 매핑하고 하위 함수 직접 실행 제한 또는 동일 검증 강제, 모든 진입점의 동일 잠금 순서와 미완료 시즌 상수식 부분 유일 인덱스를 함께 검토한다. draft는 별도 테이블에 둔다. 기존 데이터 충돌 시 자동 정리 금지. 소유자·기본 권한·RLS·직접 테이블 쓰기·서비스 작업 권한도 재검증한다.

기존 complete는 컵 7경기를 확인하고 동일 트랜잭션에서 이름·참가자·대진 양팀·점수·phase·slot·종료 시각을 v144_archives에 삽입한다. 이 JSON만으로 전체 기록 재현은 불가능하다. 다음 자료를 시즌별 확정본 또는 불변 참조로 보존한다.

- 시즌 ID·기간·참가자 ID/표시명·구단·규정/산식 버전, 최종 순위와 동률 근거, 대진표·컵 우승·슈퍼컵
- fixture ID·매치 ID·시각·점수·정정 이력·연동 근거, 공식 원본과 선수별 출전·통계·타임라인·GK 검토 증빙
- 수상 순위 전체·공동 수상·XI 후보·최소 출전·보류 사유, 프로필 및 통산 계산 근거
- 댓글·영상·기사 ID 및 상태·참조 키, 변경 감사 기록과 백업 검증값. 계정 비밀·개인 접속 슬롯은 공개 스냅샷에서 제외

## 단계별 인수 조건

| 단계 | 구현과 통과 기준 |
|---|---|
| P02 | 서버 권한 및 단일 시즌 제약. 우선 scripts/test-season-p01.mjs의 직접 호출 재현을 거부 검증으로 전환. 별도 PostgreSQL 두 세션 동시 개막 1건만 성공, 익명·비관리자·오래된 요청 거부, S4 기존 호출 회귀 0 |
| P03 | 준비 UI와 저장 연결. S4 중 S5 저장·재개, 7/33명·중복 거부, 8/9/12/32명 28/36/66/496경기, 미리보기와 DB 완전 일치, 확정 후 편집 차단 |
| P04 | 현재 시즌 조회·라우팅·일정·대진 진행 공통화. 미완료 정규 진행 차단, 4+2+1 컵, 동률 및 취소 경계, S4 종료 후에만 S5 개막 |
| P05 | 결과·자동 연동·상세 공통화. 모의 피드로 후보 0/1/복수, 24건 이어보기, 경기 수정·삭제·복원, 친선·다른 시즌 오염 0 |
| P06 | 순위·통계·수상·XI 시즌별 재계산. 동일 참가자 두 시즌 교차 테스트, 원본과 총합·동률·검토 대기 대조, 종료 후 확정값 불변 |
| P07 | 보관·프로필·댓글·영상·뉴스 연결. 백업 복원 후 ID와 집계 일치, 재실행 기사 중복 0, 모의 임시저장만 검수. 기존 예약 유지 |
| P08 | 인증 역할별 전체 리허설과 모바일/PC 회귀. S4→5→6 반복 및 실패 복구, 이전 시즌 체크섬 동일, 운영 변경·배포는 별도 승인 후 진행 |

## 검수 재개

Node 24, 격리 작업공간 의존성 @electric-sql/pglite 0.6.3, linkedom 0.18.15. 저장소 루트에서 node scripts/test-season-ui.mjs 및 node scripts/test-season-p01.mjs <검토한 v144_season_action 단일 정의 SQL 파일 경로> 실행. 서버 정의는 저장소에 없으며 이번에는 읽기 전용으로 가져와 임시 사용했다. 운영 데이터를 복제하지 않았다.

기본 S4 화면·격리 초안·권한 해제, 익명·비관리자 거부, stale 저장·중복 점수 거부, S4 진행 중 prepare 차단, S4 종료 상태 모의 전환, S5 28+4+2+1 경기와 보관 35건·S6 대상 확인 통과. 댓글·release guards·smart sync·squad lineup 기존 테스트 통과. 모의 테이블은 운영 트리거·RLS·동시 세션을 재현하지 않는다. 실제 인증·브라우저·자동 보도·운영 재집계는 미검증이다.
