create or replace view dfl_awards_private.s4_verified_details as  with links as (
 select m.id,l.match_id,l.player_a,l.player_b,l.score_a,l.score_b,l.match_stats,l.match_date
 from public.v144_matches m join public.league_nexon_fixture_links_v1296 l
 on m.season_id=l.season_id and m.phase='regular' and m.season_id=4
 and ((m.home=l.player_a and m.away=l.player_b) or (m.home=l.player_b and m.away=l.player_a))
 join public.v144_seasons se on se.season_id=m.season_id and l.match_date>=se.started_at
 union all
 select fixture_id,match_id,player_a,player_b,score_a,score_b,c.match_stats,(select max(s.match_date) from public.league_preseason_matches_v1298 s where s.match_id=c.match_id) from public.dfl_s4_cup_details c
 ), unique_links as (
 select l.*,count(*) over(partition by match_id) as uses,count(*) over(partition by id) as options from links l
 ), verified as (
 select l.* from unique_links l join public.v144_matches m using(id)
 where uses=1 and options=1 and m.season_id=4 and
 ((m.home=l.player_a and m.away=l.player_b and m.home_score=l.score_a and m.away_score=l.score_b)
 or (m.home=l.player_b and m.away=l.player_a and m.home_score=l.score_b and m.away_score=l.score_a))
 ) select * from verified;
revoke all on dfl_awards_private.s4_verified_details from public, anon, authenticated;
create or replace function public.dfl_s4_match_detail(p_fixture bigint) returns jsonb language sql stable security definer set search_path='' as $$
select jsonb_build_object('match_id',v.match_id,'match_date',v.match_date,'player_a',v.player_a,'player_b',v.player_b,'score_a',v.score_a,'score_b',v.score_b,'match_stats',(select jsonb_object_agg(k,jsonb_build_object(
'goals',s->'goals','possession',s->'possession','shoot_total',s->'shoot_total','shoot_effective',s->'shoot_effective','pass_total',s->'pass_total','pass_success',s->'pass_success','players',(select jsonb_agg(jsonb_build_object('sp_id',p->'sp_id','sp_position',p->'sp_position','sp_grade',p->'sp_grade','goals',p->'goals','assists',p->'assists','rating',p->'rating') order by n) from jsonb_array_elements(case when jsonb_typeof(s->'players')='array' then s->'players' else '[]'::jsonb end) with ordinality a(p,n)))) from (values('a',v.match_stats->'a'),('b',v.match_stats->'b')) t(k,s))) from dfl_awards_private.s4_verified_details v where v.id=p_fixture
$$;
create or replace function public.dfl_s4_player_totals() returns table(owner text,person bigint,card bigint,games bigint,goals bigint,assists bigint,average numeric) language sql stable security definer set search_path='' as $$
with verified as(select * from dfl_awards_private.s4_verified_details), appearances as (
 select distinct on (v.id,side.owner,mod((p->>'sp_id')::bigint,1000000))
 v.id,v.match_date,(p->>'sp_id')::bigint card,case when p->>'sp_position' ~ '^[0-9]{1,2}$' then (p->>'sp_position')::int end pos, m.phase,side.owner,mod((p->>'sp_id')::bigint,1000000) person,(p->>'goals')::int goals,(p->>'assists')::int assists,(p->>'rating')::numeric rating
 from verified v join public.v144_matches m using(id)
 cross join lateral (values('a',v.player_a),('b',v.player_b)) side(k,owner)
 cross join lateral jsonb_array_elements(case when jsonb_typeof(v.match_stats->side.k->'players')='array'
 then v.match_stats->side.k->'players' else '[]'::jsonb end) with ordinality as entry(p,ord)
 where p->>'sp_id' ~ '^[1-9][0-9]{0,12}$' and mod((p->>'sp_id')::numeric,1000000)>0
 and jsonb_typeof(p->'rating')='number' and (p->>'rating')::numeric between 0.01 and 10
 order by v.id,side.owner,mod((p->>'sp_id')::bigint,1000000),ord
 ), covered as (select id from appearances group by id having count(distinct owner)=2),
 played as (select a.* from appearances a join covered using(id))
select owner,person,(array_agg(card order by match_date desc nulls last,id desc))[1],count(*),sum(goals),sum(assists),avg(rating) from played group by owner,person
$$;
revoke all on function public.dfl_s4_match_detail(bigint),public.dfl_s4_player_totals() from public;
grant execute on function public.dfl_s4_match_detail(bigint),public.dfl_s4_player_totals() to anon,authenticated;
