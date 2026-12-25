CREATE OR REPLACE FUNCTION dfl_awards_private.s4_match_timeline(source_a jsonb, source_b jsonb, final_a integer, final_b integer)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
      when exists(select 1 from decoded where outcome is null or jsonb_typeof(outcome)<>'number')
        or exists(select 1 from goals where period is null or period>4 or scorer is null) then 'invalid_goal'
      when a.goals + coalesce(b.own_goals,0) is distinct from final_a or b.goals + coalesce(a.own_goals,0) is distinct from final_b then 'score_mismatch'
      when (a.shootout_attempts+b.shootout_attempts>0 or coalesce(a.shootout_reported,0)+coalesce(b.shootout_reported,0)>0)
        and (final_a<>final_b or a.shootout_reported is null or b.shootout_reported is null
          or not ((a.shootout_reported,b.shootout_reported)=(a.shootout_goals,b.shootout_goals)
            or (a.shootout_reported,b.shootout_reported)=(a.shootout_attempts,b.shootout_attempts)))
        then 'shootout_unverified'
      when exists(select 1 from goals group by packed having count(distinct side)>1) then 'order_ambiguous'
      when a.own_goals>0 or b.own_goals>0 then 'own_goal_partial'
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
    'events',case when state in ('verified','own_goal_partial') then coalesce((
      select jsonb_agg(jsonb_build_object(
        'sequence',seq,'side',side,'sp_id',scorer,'assist_sp_id',assistant,
        'goal_time_raw',packed,'elapsed_seconds',elapsed,
        'period',(array['first_half','second_half','extra_time_first_half','extra_time_second_half','shootout'])[period+1],
        'stoppage_minutes',case when period<4 then greatest(0,(elapsed+59)/60-period_end) end,
        'time_label',case when period=4 then '승부차기'
          when elapsed>period_end*60 then period_end::text||'+'||((elapsed+59)/60-period_end)::text||'′'
          else greatest(1,(elapsed+59)/60)::text||'′' end,
        'score_a',case when state='verified' then score_a end,'score_b',case when state='verified' then score_b end,
        'shootout_a',case when period=4 then shootout_a end,'shootout_b',case when period=4 then shootout_b end
      ) order by seq) from numbered
    ),'[]'::jsonb) else '[]'::jsonb end)
  from status
$function$
;