begin;
create schema if not exists dfl_awards_private;
revoke all on schema dfl_awards_private from public, anon, authenticated;
create table dfl_awards_private.best_xi_finals (
 season_id integer primary key, result jsonb not null, finalized_at timestamptz not null default now()
);
alter table dfl_awards_private.best_xi_finals enable row level security;
revoke all on dfl_awards_private.best_xi_finals from public, anon, authenticated;
create function dfl_awards_private.s4_candidates() returns jsonb
language sql stable security invoker set search_path='' as $xi$
 with links as (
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
 ), appearances as (
 select distinct on (v.id,side.owner,mod((p->>'sp_id')::bigint,1000000))
 v.id,v.match_date,(p->>'sp_id')::bigint card,case when p->>'sp_position' ~ '^[0-9]{1,2}$' then (p->>'sp_position')::int end pos, m.phase,side.owner,mod((p->>'sp_id')::bigint,1000000) person,(p->>'rating')::numeric rating
 from verified v join public.v144_matches m using(id)
 cross join lateral (values('a',v.player_a),('b',v.player_b)) side(k,owner)
 cross join lateral jsonb_array_elements(case when jsonb_typeof(v.match_stats->side.k->'players')='array'
 then v.match_stats->side.k->'players' else '[]'::jsonb end) with ordinality as entry(p,ord)
 where p->>'sp_id' ~ '^[1-9][0-9]{0,12}$' and mod((p->>'sp_id')::numeric,1000000)>0
 and jsonb_typeof(p->'rating')='number' and (p->>'rating')::numeric between 0.01 and 10
 order by v.id,side.owner,mod((p->>'sp_id')::bigint,1000000),ord
 ), covered as (select id from appearances group by id having count(distinct owner)=2),
 played as (select a.* from appearances a join covered using(id)),
 schedule as (
 select owner,count(*) planned from public.v144_matches m cross join lateral (values(m.home),(m.away)) t(owner)
 where m.season_id=4 and m.phase='regular' group by owner),
 eligible as (
 select owner,person,count(*) games,avg(rating) average,avg(rating)+0.05*count(*) score
 from played join schedule using(owner) group by owner,person,planned having 2*count(*)>=planned),
 positions as (
 select owner,person,pos,count(*) n,max(match_date) last_used from played where pos between 0 and 27 group by owner,person,pos),
 roles as (
 select *,rank() over(partition by owner,person order by n desc,last_used desc nulls last) preference from positions),
 cards as (
 select owner,person,card,count(*) n,max(match_date) last_used from played group by owner,person,card),
 classes as (
 select owner,person,array_agg(card order by n desc,last_used desc nulls last,card) cards from cards group by owner,person),
 primary_role as (select owner,person,min(pos) pos from roles where preference=1 group by owner,person having count(*)=1),
 groups(pos,slot,capacity) as (values (0,'GK',1),(7,'LB',1),(8,'LB',1),(1,'CB',2),(4,'CB',2),(5,'CB',2),(6,'CB',2),(2,'RB',1),(3,'RB',1),(9,'MF',3),(10,'MF',3),(11,'MF',3),(13,'MF',3),(14,'MF',3),(15,'MF',3),(18,'MF',3),(16,'LW',1),(19,'LW',1),(27,'LW',1),(21,'ST',1),(24,'ST',1),(25,'ST',1),(26,'ST',1),(12,'RW',1),(17,'RW',1),(23,'RW',1)),
 pool as (select e.*,p.pos,g.slot,g.capacity,c.cards from eligible e join primary_role p using(owner,person) join groups g using(pos) join classes c using(owner,person)),
 ranked as (select *,rank() over(partition by slot order by score desc,average desc,games desc) place,
 count(*) over(partition by slot,score,average,games) peers,
 row_number() over(partition by slot order by score desc,average desc,games desc,owner,person) ordinal from pool),
 selected as (select * from ranked where place<=capacity)
 select jsonb_build_object('season',4,'status','live','players',coalesce((select jsonb_agg(jsonb_build_object(
 'slot',slot,'ordinal',least(ordinal,capacity),'rank',place,'joint',peers>1,'owner',owner,'person',person,'position',pos,'cards',cards,'games',games,'average',average,'bonus',games*0.05,'score',score)
 order by slot,ordinal) from selected),'[]'::jsonb))
$xi$;
revoke all on function dfl_awards_private.s4_candidates() from public, anon, authenticated;
create function public.dfl_best_xi(p_season integer) returns jsonb
language sql stable security definer set search_path='' as $xi$
 select coalesce((select result from dfl_awards_private.best_xi_finals where season_id=p_season),
 (select case when s.status='completed' then jsonb_build_object('season',4,'status','pending','players','[]'::jsonb)
 else dfl_awards_private.s4_candidates() end from public.v144_seasons s where s.season_id=p_season and p_season=4))
$xi$;
revoke all on function public.dfl_best_xi(integer) from public;
grant execute on function public.dfl_best_xi(integer) to anon,authenticated;
create function dfl_awards_private.archive_xi() returns trigger
language plpgsql security definer set search_path='' as $xi$
begin
 if new.season_id=4 then
 insert into dfl_awards_private.best_xi_finals(season_id,result)
 values(4,dfl_awards_private.s4_candidates() || jsonb_build_object('status','final','finalized_at',now()))
 on conflict(season_id) do nothing;
 end if;
 return new;
end
$xi$;
revoke all on function dfl_awards_private.archive_xi() from public,anon,authenticated;
create trigger dfl_archive_best_xi after insert on public.v144_archives
 for each row execute function dfl_awards_private.archive_xi();
commit;
