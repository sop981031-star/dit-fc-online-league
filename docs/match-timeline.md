# 시즌 4 득점 타임라인 조회

보도국은 기존 경기 상세 RPC `dfl_s4_match_detail(p_fixture)`의 `goal_timeline`을 조회한다. `p_fixture`는 시즌 4 공식 대진 ID다.

- `status: verified`인 경기의 `events`를 `sequence` 순서대로 읽는다. `side`의 a와 b는 상세 응답의 `player_a`와 `player_b` 순서다.
- `sp_id`는 득점자의 넥슨 선수 ID다. 도움 기록이 확인되면 `assist_sp_id`가 포함된다.
- `time_label`은 경기 화면 표기다. `period`, `elapsed_seconds`, `stoppage_minutes`로 전·후반, 추가시간, 연장, 승부차기를 확인한다. 전반 추가시간은 후반 시작보다 앞서므로 배열 순서를 사용한다.
- `score_a`와 `score_b`는 해당 득점 직후 스코어다. 승부차기의 `shootout_a`와 `shootout_b`는 승부차기 득점만 센다.
- `status`가 `verified`인 0:0 경기는 빈 배열을 반환한다. `source_missing`, `own_goal_unattributed`, `invalid_goal`, `score_mismatch`, `shootout_unverified`, `order_ambiguous` 상태에서는 경기 흐름을 확정할 수 없다.
