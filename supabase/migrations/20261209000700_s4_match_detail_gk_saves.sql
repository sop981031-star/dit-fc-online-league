create or replace function public.dfl_s4_match_detail(p_fixture bigint)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'match_id',v.match_id,'match_date',v.match_date,'player_a',v.player_a,'player_b',v.player_b,
    'score_a',v.score_a,'score_b',v.score_b,'match_stats',(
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
  where v.id=p_fixture
$$;
