-- The packed clock stores the period above bit 23 and elapsed seconds below it.
-- https://openapi.nexon.com/support/notice/2432601/
create function dfl_awards_private.s4_match_timeline(
  source_a jsonb, source_b jsonb, final_a integer, final_b integer
) returns jsonb
language sql immutable set search_path='' as $$
  with sides as (
    select side, source->'shootDetail' shots,
      case when source#>>'{shoot,ownGoal}' ~ '^[0-9]{1,3}$' then (source#>>'{shoot,ownGoal}')::int end own_goals,
      case when source#>>'{shoot,shootOutScore}' ~ '^[0-9]{1,3}$' then (source#>>'{shoot,shootOutScore}')::int end shootout_reported
    from (values ('a',source_a),('b',source_b)) s(side,source)
  ), shots as (
    select side,n,
      case when jsonb_typeof(e->'goalTime')='number' and e->>'goalTime' ~ '^[0-9]{1,8}$' then (e->>'goalTime')::int end packed,
      case when e->>'spId' ~ '^[1-9][0-9]{0,12}$' then (e->>'spId')::bigint end scorer,
      e->'result' outcome,
      case when e->'assist'='true'::jsonb and e->>'assistSpId' ~ '^[1-9][0-9]{0,12}$' then (e->>'assistSpId')::bigint end assistant
    from sides cross join lateral jsonb_array_elements(
      case when jsonb_typeof(shots)='array' then shots else '[]'::jsonb end
    ) with ordinality x(e,n)
  ), decoded as (
    select *,packed/16777216 period,packed%16777216 period_second
    from shots
  ), goals as (
    select *,
      (array[0,2700,5400,6300,7200])[period+1]+period_second elapsed,
      (array[45,90,105,120])[period+1] period_end
    from decoded where outcome='3'::jsonb
  ), totals as (
    select s.side,s.own_goals,s.shootout_reported,
      count(*) filter(where d.period<4 and d.outcome='3'::jsonb) goals,
      count(*) filter(where d.period=4 and d.outcome='3'::jsonb) shootout_goals,
      count(*) filter(where d.period=4) shootout_attempts
    from sides s left join decoded d using(side)
    group by s.side,s.own_goals,s.shootout_reported
  ), status as (
    select case
      when exists(select 1 from sides where jsonb_typeof(shots) is distinct from 'array') then 'source_missing'
      -- Nexon supplies the total own goals per side, without a verified per-goal time or player.
      when a.own_goals>0 or b.own_goals>0 then 'own_goal_unattributed'
      when exists(select 1 from decoded where outcome is null or jsonb_typeof(outcome)<>'number')
        or exists(select 1 from goals where period is null or period>4 or scorer is null) then 'invalid_goal'
      when a.goals is distinct from final_a or b.goals is distinct from final_b then 'score_mismatch'
      when (a.shootout_attempts+b.shootout_attempts>0 or coalesce(a.shootout_reported,0)+coalesce(b.shootout_reported,0)>0)
        and (final_a<>final_b or a.shootout_reported is null or b.shootout_reported is null
          or not ((a.shootout_reported,b.shootout_reported)=(a.shootout_goals,b.shootout_goals)
            or (a.shootout_reported,b.shootout_reported)=(a.shootout_attempts,b.shootout_attempts)))
        then 'shootout_unverified'
      when exists(select 1 from goals group by packed having count(distinct side)>1) then 'order_ambiguous'
      else 'verified' end state,
      a.own_goals own_goals_a,b.own_goals own_goals_b,
      a.shootout_reported shootout_reported_a,b.shootout_reported shootout_reported_b
    from totals a cross join totals b where a.side='a' and b.side='b'
  ), numbered as (
    select *,
      row_number() over scoring seq,
      count(*) filter(where side='a' and period<4) over scoring score_a,
      count(*) filter(where side='b' and period<4) over scoring score_b,
      count(*) filter(where side='a' and period=4) over scoring shootout_a,
      count(*) filter(where side='b' and period=4) over scoring shootout_b
    from goals window scoring as (order by packed,side,n rows unbounded preceding)
  )
  select jsonb_build_object('status',state,
    'own_goals_a',own_goals_a,'own_goals_b',own_goals_b,
    'shootout_reported_a',shootout_reported_a,'shootout_reported_b',shootout_reported_b,
    'events',case when state='verified' then coalesce((
      select jsonb_agg(jsonb_build_object(
        'sequence',seq,'side',side,'sp_id',scorer,'assist_sp_id',assistant,
        'goal_time_raw',packed,'elapsed_seconds',elapsed,
        'period',(array['first_half','second_half','extra_time_first_half','extra_time_second_half','shootout'])[period+1],
        'stoppage_minutes',case when period<4 then greatest(0,(elapsed+59)/60-period_end) end,
        'time_label',case when period=4 then '승부차기'
          when elapsed>period_end*60 then period_end::text||'+'||((elapsed+59)/60-period_end)::text||'′'
          else greatest(1,(elapsed+59)/60)::text||'′' end,
        'score_a',score_a,'score_b',score_b,
        'shootout_a',case when period=4 then shootout_a end,'shootout_b',case when period=4 then shootout_b end
      ) order by seq) from numbered
    ),'[]'::jsonb) else '[]'::jsonb end)
  from status
$$;
revoke all on function dfl_awards_private.s4_match_timeline(jsonb,jsonb,integer,integer) from public,anon,authenticated;

create or replace function public.dfl_s4_match_detail(p_fixture bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'match_id',v.match_id,'match_date',v.match_date,'player_a',v.player_a,'player_b',v.player_b,
    'score_a',v.score_a,'score_b',v.score_b,
    'goal_timeline',dfl_awards_private.s4_match_timeline(
      coalesce(nullif(v.match_stats#>'{a,timeline_source}','null'::jsonb),original.a),
      coalesce(nullif(v.match_stats#>'{b,timeline_source}','null'::jsonb),original.b),
      v.score_a,v.score_b
    ),'match_stats',(
      select jsonb_object_agg(side.key,jsonb_build_object(
        'goals',s->'goals','possession',s->'possession','shoot_total',s->'shoot_total',
        'shoot_effective',s->'shoot_effective','pass_total',s->'pass_total',
        'pass_success',s->'pass_success','players',(
          select jsonb_agg(
            jsonb_build_object('sp_id',p->'sp_id','sp_position',p->'sp_position','sp_grade',p->'sp_grade',
              'goals',p->'goals','assists',p->'assists','rating',p->'rating')
            || case when y.fixture_id is not null and p->'sp_position'='0'::jsonb then
              jsonb_build_object('saves',(
                -- A repeated card ID makes attribution ambiguous. Keep a known zero as zero.
                select jsonb_agg(gk->'defending')->0
                from jsonb_array_elements(coalesce(y.gks,'[]'::jsonb)) gk
                where gk->'sp_id'=p->'sp_id'
                having count(*)=1
                  and bool_and(jsonb_typeof(gk->'defending')='number' and gk->>'defending' ~ '^[0-9]{1,9}$')
              ))
            else '{}'::jsonb end order by n
          )
          from jsonb_array_elements(case when jsonb_typeof(s->'players')='array'
            then s->'players' else '[]'::jsonb end) with ordinality a(p,n)
        )
      ))
      from (values ('a',v.player_a,v.match_stats->'a'),('b',v.player_b,v.match_stats->'b')) side(key,owner,s)
      left join dfl_awards_private.s4_yashin_sides y
        on (y.fixture_id,y.match_id,y.owner)=(v.id,v.match_id,side.owner)
    )
  )
  from dfl_awards_private.s4_verified_details v
  left join dfl_awards_private.s4_yashin_raw_matches raw
    on (raw.fixture_id,raw.match_id)=(v.id,v.match_id)
  left join lateral (
    select jsonb_agg(s) filter(where s->>'ouid'=a.ouid and s#>>'{shoot,goalTotal}'=v.score_a::text)->0 a,
      jsonb_agg(s) filter(where s->>'ouid'=b.ouid and s#>>'{shoot,goalTotal}'=v.score_b::text)->0 b
    from jsonb_array_elements(raw.payload->'matchInfo') s
    join public.league_nexon_accounts_v1290 a on a.player_name=v.player_a
    join public.league_nexon_accounts_v1290 b on b.player_name=v.player_b and a.ouid<>b.ouid
    having count(*)=2
  ) original on true
  where v.id=p_fixture
$$;
