-- Verified cup details are pinned to the official fixture so subsequent cache cleanup cannot erase them.
create table public.dfl_s4_cup_details (
 fixture_id bigint primary key references public.v144_matches(id) on delete cascade,
 match_id text unique not null, player_a text not null, player_b text not null,
 score_a integer not null, score_b integer not null, match_stats jsonb not null
);
alter table public.dfl_s4_cup_details enable row level security;
revoke all on public.dfl_s4_cup_details from public, anon, authenticated;

create function public.dfl_s4_link_cup(p_fixture bigint,p_match text) returns void
language plpgsql security definer set search_path='' as $$
declare m public.v144_matches%rowtype; src public.league_preseason_matches_v1298%rowtype;
begin
 if not exists(select 1 from public.league_admins where user_id=auth.uid()) then raise exception 'ADMIN_REQUIRED'; end if;
 perform 1 from public.v144_seasons where season_id=4 and status='playoffs' for share;
 if not found then raise exception '컵대회 진행 중에만 연결할 수 있습니다.'; end if;
 select * into strict m from public.v144_matches where id=p_fixture and season_id=4 and phase in ('ucl','uel','supercup') for update;
 if p_match is null then delete from public.dfl_s4_cup_details where fixture_id=m.id; return; end if;
 select * into src from public.league_preseason_matches_v1298 where match_id=trim(p_match) and match_type=40
 and match_date>=(select started_at from public.v144_seasons where season_id=4)
 and ((player_a=m.home and player_b=m.away and score_a=m.home_score and score_b=m.away_score)
 or (player_b=m.home and player_a=m.away and score_b=m.home_score and score_a=m.away_score));
 if not found or coalesce(jsonb_typeof(src.match_stats#>'{a,players}'),'')<>'array' or coalesce(jsonb_typeof(src.match_stats#>'{b,players}'),'')<>'array' then raise exception '동기화된 매치의 대진·공식 점수·선수 상세를 확인하세요.'; end if;
 if exists(select 1 from public.league_nexon_fixture_links_v1296 where match_id=src.match_id) then raise exception '이미 정규리그에 연결된 경기입니다.'; end if;
 insert into public.dfl_s4_cup_details values(m.id,src.match_id,src.player_a,src.player_b,src.score_a,src.score_b,src.match_stats)
 on conflict(fixture_id) do update set match_id=excluded.match_id,player_a=excluded.player_a,player_b=excluded.player_b,
 score_a=excluded.score_a,score_b=excluded.score_b,match_stats=excluded.match_stats;
end $$;
revoke all on function public.dfl_s4_link_cup(bigint,text) from public,anon;
grant execute on function public.dfl_s4_link_cup(bigint,text) to authenticated;

create function public.dfl_s4_award_records() returns jsonb
language sql stable security definer set search_path='' as $$
 with links as (
 select m.id,l.match_id,l.player_a,l.player_b,l.score_a,l.score_b,l.match_stats
 from public.v144_matches m join public.league_nexon_fixture_links_v1296 l
 on m.season_id=l.season_id and m.phase='regular' and m.season_id=4
 and ((m.home=l.player_a and m.away=l.player_b) or (m.home=l.player_b and m.away=l.player_a))
 join public.v144_seasons se on se.season_id=m.season_id and l.match_date>=se.started_at
 union all
 select fixture_id,match_id,player_a,player_b,score_a,score_b,match_stats from public.dfl_s4_cup_details
 ), unique_links as (
 select l.*,count(*) over(partition by match_id) as uses,count(*) over(partition by id) as options from links l
 ), verified as (
 select l.* from unique_links l join public.v144_matches m using(id)
 where uses=1 and options=1 and m.season_id=4 and
 ((m.home=l.player_a and m.away=l.player_b and m.home_score=l.score_a and m.away_score=l.score_b)
 or (m.home=l.player_b and m.away=l.player_a and m.home_score=l.score_b and m.away_score=l.score_a))
 ), sides as (
 select v.id,side.owner,(select jsonb_agg(jsonb_build_object('spid',p->'sp_id','rating',p->'rating'))
 from jsonb_array_elements(case when jsonb_typeof(v.match_stats->side.k->'players')='array'
 then v.match_stats->side.k->'players' else '[]'::jsonb end) p
 where jsonb_typeof(p->'rating')='number' and (p->>'rating')::numeric between 0.01 and 10
 and jsonb_typeof(p->'sp_id')='number') players
 from verified v cross join lateral (values('a',v.player_a),('b',v.player_b)) side(k,owner)
 ), games as (
 select id,jsonb_object_agg(owner,players) sides from sides group by id having count(players)=2
 )
 select coalesce(jsonb_object_agg(id,sides),'{}'::jsonb) from games
$$;
revoke all on function public.dfl_s4_award_records() from public;
grant execute on function public.dfl_s4_award_records() to anon,authenticated;