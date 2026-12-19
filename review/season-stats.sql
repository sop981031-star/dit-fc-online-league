-- P06 isolated review after P05 and the S4 advanced helpers. No historical writes.
begin;
create schema dfl_stats_private;
revoke all on schema dfl_stats_private from public,anon,authenticated,service_role;
create view dfl_stats_private.sources as
select season_id,fixture_id id,match_id,played_at match_date,home player_a,away player_b,
 home_score score_a,away_score score_b,match_stats
from dfl_sync_private.verified where phase in ('regular','ucl','uel','supercup');

create function dfl_stats_private.ballon(p_season integer) returns jsonb
language sql stable set search_path='' as $$
with verified as (select * from dfl_stats_private.sources where season_id=p_season), appearances as (
 select distinct on (v.id,side.owner,mod((p->>'sp_id')::bigint,1000000))
 v.id, m.phase,side.owner,mod((p->>'sp_id')::bigint,1000000) person,(p->>'rating')::numeric rating
 from verified v join public.v144_matches m using(id)
 cross join lateral (values('a',v.player_a),('b',v.player_b)) side(k,owner)
 cross join lateral jsonb_array_elements(case when jsonb_typeof(v.match_stats->side.k->'players')='array'
 then v.match_stats->side.k->'players' else '[]'::jsonb end) with ordinality as entry(p,ord)
 where p->>'sp_id' ~ '^[1-9][0-9]{0,12}$' and mod((p->>'sp_id')::numeric,1000000)>0
 and jsonb_typeof(p->'rating')='number' and (p->>'rating')::numeric between 0.01 and 10
 order by v.id,side.owner,mod((p->>'sp_id')::bigint,1000000),ord
 ), covered as (select id from appearances group by id having count(distinct owner)=2),
 schedule as (
 select m.phase,m.slot,m.home owner,m.home_score gf,m.away_score ga from public.v144_matches m where season_id=p_season
 union all select phase,slot,away,away_score,home_score from public.v144_matches where season_id=p_season
 ), champions as (
 (select owner,'regular' phase,0.50 bonus from schedule where phase='regular' and
 not exists(select 1 from schedule where phase='regular' and (gf is null or ga is null))
 group by owner order by sum(case when gf>ga then 3 when gf=ga then 1 else 0 end) desc,sum(gf-ga) desc,sum(gf) desc,owner limit 1)
 union all select owner,phase,case phase when 'ucl' then 0.40 when 'uel' then 0.20 else 0.10 end from schedule
 where phase in ('ucl','uel','supercup') and slot='final' and gf>ga
 ), totals as (select owner,phase,count(*) scheduled from schedule group by owner,phase),
 phases as (select owner,person,phase,count(*) n,sum(rating) ratings from appearances join covered using(id) group by owner,person,phase),
 players as (
 select p.owner,p.person,sum(p.n)::integer as count,sum(p.ratings)/sum(p.n) average,
 coalesce(sum(c.bonus) filter(where 2*p.n>=t.scheduled),0) as bonus,
 coalesce(array_agg(c.phase order by c.phase) filter(where c.phase is not null and 2*p.n>=t.scheduled),'{}') titles
 from phases p join totals t using(owner,phase) left join champions c using(owner,phase)
 join totals reg on reg.owner=p.owner and reg.phase='regular'
 group by p.owner,p.person,reg.scheduled having 2*sum(p.n)>=reg.scheduled
 ), scores as (select *,average+count*0.05+bonus as score from players),
 ranked as (select *,rank() over(order by score desc,average desc,count desc) as rank from scores),
 finalists as (select * from ranked order by rank,owner,person limit 10)
 select coalesce(jsonb_agg(jsonb_build_object('rank',rank,'owner',owner,'person',person,'count',count,
 'average',round(average,4),'titleBonus',bonus,'titles',titles,'score',round(score,4)) order by rank,owner,person),'[]'::jsonb) from finalists
$$;

create function dfl_stats_private.bestxi(p_season integer) returns jsonb
language sql stable set search_path='' as $$
with verified as (select * from dfl_stats_private.sources where season_id=p_season), appearances as (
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
 where m.season_id=p_season and m.phase='regular' group by owner),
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
 groups(pos,slot,capacity) as (values (0,'GK',1),(7,'LB',1),(8,'LB',1),(1,'CB',2),(4,'CB',2),(5,'CB',2),(6,'CB',2),(2,'RB',1),(3,'RB',1),(9,'MF',3),(10,'MF',3),(11,'MF',3),(13,'MF',3),(14,'MF',3),(15,'MF',3),(18,'MF',3),(16,'LW',1),(19,'LW',1),(27,'LW',1),(20,'ST',1),(21,'ST',1),(22,'ST',1),(24,'ST',1),(25,'ST',1),(26,'ST',1),(12,'RW',1),(17,'RW',1),(23,'RW',1)),
 pool as (select e.*,p.pos,g.slot,g.capacity,c.cards from eligible e join primary_role p using(owner,person) join groups g using(pos) join classes c using(owner,person)),
 ranked as (select *,rank() over(partition by slot order by score desc,average desc,games desc) place,
 count(*) over(partition by slot,score,average,games) peers,
 row_number() over(partition by slot order by score desc,average desc,games desc,owner,person) ordinal from pool),
 selected as (select * from ranked where place<=capacity)
 select jsonb_build_object('season',p_season,'status','live','players',coalesce((select jsonb_agg(jsonb_build_object(
 'slot',slot,'ordinal',least(ordinal,capacity),'rank',place,'joint',peers>1,'owner',owner,'person',person,'position',pos,'cards',cards,'games',games,'average',average,'bonus',games*0.05,'score',score)
 order by slot,ordinal) from selected),'[]'::jsonb))
$$;

create function dfl_stats_private.totals(p_season integer) returns table(owner text,person bigint,card bigint,games bigint,goals bigint,assists bigint,average numeric)
language sql stable set search_path='' as $$
with verified as (select * from dfl_stats_private.sources where season_id=p_season), appearances as (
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

create view dfl_stats_private.gk_sides as
select m.season_id,m.id fixture_id,v.match_id,t.owner,t.opponent,t.gf,t.ga,t.stats->'yashin_gks' gks
from public.v144_matches m left join dfl_stats_private.sources v on (m.season_id,m.id)=(v.season_id,v.id)
cross join lateral (values
 (m.home,m.away,m.home_score,m.away_score,v.match_stats->'a'),
 (m.away,m.home,m.away_score,m.home_score,v.match_stats->'b')
) t(owner,opponent,gf,ga,stats)
where m.season_id>4 and m.phase='regular' and m.home_score is not null and m.away_score is not null;
create function dfl_stats_private.yashin(p_season integer) returns jsonb
language sql stable set search_path='' as $$
  with source as (
    select *,case when jsonb_typeof(gks)='array' then jsonb_array_length(gks) end as gk_count,
      gks->0->>'sp_id' card,gks->0->>'defending' saves,gks->0->>'rating' rating
    from dfl_stats_private.gk_sides where season_id=p_season
  ), classified as (
    select *,case
      when match_id is null then 'unlinked'
      when gk_count>1 then 'multiple_gk'
      when gk_count=1 and card ~ '^[1-9][0-9]{0,12}$' and mod(card::bigint,1000000)>0
        and saves ~ '^[0-9]{1,9}$' and jsonb_typeof(gks->0->'defending')='number'
        and jsonb_typeof(gks->0->'rating')='number' and rating::numeric between 0 and 10 then 'eligible'
      else 'missing_gk_data' end as state
    from source
  ), eligible as (
    select owner,mod(card::bigint,1000000) person,card::bigint card,fixture_id,match_id,
      saves::integer saves,ga goals,rating::numeric rating
    from classified where state='eligible'
  ), aggregate as (
    select owner,person,count(*) games,sum(saves) saves,sum(goals) goals,avg(rating) average,
      array_agg(distinct card order by card) cards
    from eligible group by owner,person
  ), rates as (
    select *,saves::numeric/nullif(saves+goals,0) as save_rate
    from aggregate
  ), scored as (
    select *,coalesce(saves*sqrt(save_rate)*(1+0.05*(average-6.5)),0) score
    from rates
  ), ranked as (
    select *,rank() over(order by score desc,save_rate desc nulls last,saves desc) as place from scored where games>=6
  )
  select jsonb_build_object('season',p_season,'status','live','minimum_games',6,
    'coverage',coalesce((select jsonb_object_agg(state,n) from (select state,count(*) n from classified group by state) s),'{}'),
    'review',coalesce((select jsonb_agg(jsonb_build_object('fixture_id',fixture_id,'owner',owner,'reason',state)
      order by fixture_id,owner) from classified where state<>'eligible'),'[]'),
    'players',coalesce((select jsonb_agg(to_jsonb(r) order by place,owner,person) from ranked r),'[]'),
    'unqualified',coalesce((select jsonb_agg(to_jsonb(r)-'score' order by games desc,owner,person)
      from rates r where games<6),'[]'),
    'winners','[]'::jsonb)
$$;
create view dfl_stats_private.sides as
select v.season_id,v.id fixture_id,v.match_id,v.match_date,t.owner,t.stats->'advanced_source' players
from dfl_stats_private.sources v cross join lateral (values
 (v.player_a,v.match_stats->'a'),(v.player_b,v.match_stats->'b')) t(owner,stats);

create view dfl_stats_private.appearances as
with raw as (
  select s.season_id,s.fixture_id,s.match_id,s.match_date,s.owner,e.n,
    case when jsonb_typeof(e.p->'spId')='number' and e.p->>'spId' ~ '^[1-9][0-9]{0,12}$'
         then (e.p->>'spId')::bigint end card,
    dfl_awards_private.advanced_count(e.p->'spPosition') pos,e.p->'status' status
  from dfl_stats_private.sides s
  cross join lateral jsonb_array_elements(case when jsonb_typeof(s.players)='array'
    then s.players else '[]'::jsonb end) with ordinality e(p,n)
), active as (
  select *,mod(card,1000000) person,
    case when jsonb_typeof(status->'spRating')='number'
      and (status->>'spRating')::numeric between 0.01 and 10
      then (status->>'spRating')::numeric end rating
  from raw
  where card is not null and pos between 0 and 28
    and (pos<>28 or exists(
      select 1 from jsonb_each(case when jsonb_typeof(status)='object' then status else '{}'::jsonb end) f
      where jsonb_typeof(f.value)='number' and f.value<>'0'::jsonb
    ))
), covered as (
  select fixture_id from active where person>0 group by fixture_id having count(distinct owner)=2
)
select distinct on(a.fixture_id,a.owner,a.person)
  a.season_id,a.fixture_id,a.match_id,a.match_date,a.owner,a.person,a.card,a.pos,a.rating,
  dfl_awards_private.advanced_count(status->'goal') goals,
  dfl_awards_private.advanced_count(status->'assist') assists,
  dfl_awards_private.advanced_count(status->'shoot') shots,
  dfl_awards_private.advanced_count(status->'effectiveShoot') shots_on_target,
  dfl_awards_private.advanced_count(status->'passTry') passes_attempted,
  dfl_awards_private.advanced_count(status->'passSuccess') passes_completed,
  dfl_awards_private.advanced_count(status->'tackleTry') tackles_attempted,
  dfl_awards_private.advanced_count(status->'tackle') tackles_won,
  dfl_awards_private.advanced_count(status->'blockTry') blocks_attempted,
  dfl_awards_private.advanced_count(status->'block') blocks_completed,
  dfl_awards_private.advanced_count(status->'yellowCards') yellow_cards,
  case when a.pos=0 then dfl_awards_private.advanced_count(status->'defending') end saves
from active a join covered using(fixture_id)
where a.person>0
-- Match the existing award policy: at most one card per fixture/owner/person.
order by a.fixture_id,a.owner,a.person,a.n;

create view dfl_stats_private.totals as
with totals as (
  select season_id,owner,person,count(*) games,
    (array_agg(card order by match_date desc nulls last,fixture_id desc))[1] card,
    mode() within group(order by pos) filter(where pos<28) position,
    count(*) filter(where pos=0) gk_games,
    case when count(rating)=count(*) then avg(rating) end average_rating,
    case when count(goals)=count(*) then sum(goals) end goals,
    case when count(assists)=count(*) then sum(assists) end assists,
    case when count(shots)=count(*) then sum(shots) end shots,
    case when count(shots_on_target)=count(*) then sum(shots_on_target) end shots_on_target,
    case when count(passes_attempted)=count(*) then sum(passes_attempted) end passes_attempted,
    case when count(passes_completed)=count(*) then sum(passes_completed) end passes_completed,
    case when count(tackles_attempted)=count(*) then sum(tackles_attempted) end tackles_attempted,
    case when count(tackles_won)=count(*) then sum(tackles_won) end tackles_won,
    case when count(blocks_attempted)=count(*) then sum(blocks_attempted) end blocks_attempted,
    case when count(blocks_completed)=count(*) then sum(blocks_completed) end blocks_completed,
    case when count(yellow_cards)=count(*) then sum(yellow_cards) end yellow_cards,
    case when count(saves)=count(*) filter(where pos=0) then sum(saves) end saves,
    bool_and(shots_on_target<=shots) valid_target,
    bool_and(goals<=shots) valid_conversion,
    bool_and(passes_completed<=passes_attempted) valid_pass,
    bool_and(tackles_won<=tackles_attempted) valid_tackle,
    bool_and(blocks_completed<=blocks_attempted) valid_block
  from dfl_stats_private.appearances
  group by season_id,owner,person
)
select season_id,owner,person,games,card,position,gk_games,average_rating,goals,assists,shots,shots_on_target,
  passes_attempted,passes_completed,tackles_attempted,tackles_won,blocks_attempted,blocks_completed,yellow_cards,saves,
  case when valid_target then dfl_awards_private.advanced_rate(shots_on_target,shots) end shot_accuracy,
  case when valid_conversion then dfl_awards_private.advanced_rate(goals,shots) end goal_conversion,
  case when valid_pass then dfl_awards_private.advanced_rate(passes_completed,passes_attempted) end pass_accuracy,
  case when valid_tackle then dfl_awards_private.advanced_rate(tackles_won,tackles_attempted) end tackle_accuracy,
  case when valid_block then dfl_awards_private.advanced_rate(blocks_completed,blocks_attempted) end block_accuracy
from totals;

-- P07 private immutable materialization. No OUID or source JSON in the public response.
create table dfl_stats_private.finals(
 season_id integer primary key, result jsonb not null, keepers jsonb not null,
 minimums jsonb not null, fixtures jsonb not null, policy jsonb not null,
 sealed_at timestamptz not null default clock_timestamp(), actor uuid, version text default 'P06-V1' not null);
create table dfl_stats_private.final_rows as select * from dfl_stats_private.totals with no data;
alter table dfl_stats_private.final_rows add primary key(season_id,owner,person);
create view dfl_stats_private.reporting as
 select * from dfl_stats_private.final_rows
 union all select t.* from dfl_stats_private.totals t
 where not exists(select from dfl_stats_private.finals f where f.season_id=t.season_id);

create function dfl_stats_private.career(sid integer, participant text) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object(
 'place',(select n from jsonb_array_elements_text(result->'standings') with ordinality t(player,n) where player=participant),
 'titles',array(select k from jsonb_each_text(result->'champions') t(k,v) where v=participant order by k),
 'pending',result->>'settlement'='pending',
 'awards',array(select k from jsonb_each(result->'awards') t(k,v)
  where not (result->'held' ? k) and exists(
   select from jsonb_array_elements(case k when 'bestxi' then v->'players' when 'yashin' then v->'winners' else v end) a
   where a->>'owner'=participant and (k in ('bestxi','yashin') or
    (a->>'rank'='1' and (k<>'goals' or (a->>'goals')::integer>0)))) order by k))
 from dfl_stats_private.finals where season_id=sid and result->'standings' ? participant
$$;

create function public.dfl_season_stats(p_season integer,p_owner text default null,p_metric text default null,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  attempts text;
  rate_minimum integer;
  policy jsonb;
  stats jsonb;
  coverage jsonb;
  rows jsonb;
  page_start integer:=greatest(0,least(coalesce(p_offset,0),10000));
begin
  if p_season is null or p_season<=4 or not exists(select from public.dfl_season_rules where season_id=p_season) then raise exception 'INVALID_SEASON';end if;
  if (p_owner is null)=(p_metric is null) then raise exception 'Specify owner or metric'; end if;
  if p_owner is not null and (length(p_owner) not between 1 and 100 or page_start<>0) then
    raise exception 'Invalid owner request';
  end if;
  if p_metric is not null and p_metric not in (
    'shots','shots_on_target','shot_accuracy','goal_conversion','passes_attempted','passes_completed','pass_accuracy',
    'tackles_attempted','tackles_won','tackle_accuracy','blocks_attempted','blocks_completed','block_accuracy'
  ) then raise exception 'Unknown statistic'; end if;
  attempts:=case p_metric when 'shot_accuracy' then 'shots' when 'goal_conversion' then 'shots'
    when 'pass_accuracy' then 'passes_attempted' when 'tackle_accuracy' then 'tackles_attempted'
    when 'block_accuracy' then 'blocks_attempted' end;
  if p_metric is not null then
    select coalesce(jsonb_object_agg(m.metric,m.minimum),'{}') into policy
    from dfl_awards_private.s4_advanced_rate_minimums m;
    policy:=coalesce((select minimums from dfl_stats_private.finals where season_id=p_season),policy);
    rate_minimum:=(policy->>p_metric)::integer;
  end if;
  select jsonb_build_object('linked',count(*),'covered',count(*) filter(where exists(
    select 1 from dfl_stats_private.appearances a where a.fixture_id=v.id
  ))) into coverage
  from dfl_stats_private.sources v
  join public.v144_matches m on m.id=v.id and m.season_id=p_season and m.phase in ('regular','ucl','uel','supercup')
  where p_owner is null or p_owner in(v.player_a,v.player_b);
  if p_owner is not null then
    stats:=coalesce((select keepers from dfl_stats_private.finals where season_id=p_season),dfl_stats_private.yashin(p_season));
    with yashin as (
      select p from jsonb_array_elements((stats->'players')||(stats->'unqualified')) p
      where p->>'owner'=p_owner
    )
    select coalesce(jsonb_agg(to_jsonb(t)||jsonb_build_object('yashin',y.p-'owner'-'cards'-'person'-'score'-'place')
      order by t.games desc,t.person),'[]') into rows
    from dfl_stats_private.reporting t
    left join yashin y on y.p->>'person'=t.person::text
    where t.season_id=p_season and t.owner=p_owner;
    return jsonb_build_object('season',p_season,'coverage',coverage,'rows',rows,'career',dfl_stats_private.career(p_season,p_owner));
  end if;
  if attempts is not null and rate_minimum is null then
    return jsonb_build_object('season',p_season,'coverage',coverage,'status','pending_minimum','rows','[]'::jsonb);
  end if;
  with candidates as (
    select t.owner,t.person,t.card,t.games,(data->>p_metric)::numeric value,(data->>attempts)::bigint attempts
    from dfl_stats_private.reporting t cross join lateral to_jsonb(t) as record_json(data)
    where t.season_id=p_season and data->>p_metric is not null and (rate_minimum is null or (data->>attempts)::bigint>=rate_minimum)
  ), ranked as (
    select *,rank() over(order by value desc) place from candidates
  ), page as (
    select * from ranked order by place,owner,person limit 51 offset page_start
  )
  select coalesce(jsonb_agg(to_jsonb(page) order by place,owner,person),'[]') into rows from page;
  return jsonb_build_object('season',p_season,'coverage',coverage,'status','ready','minimum_attempts',rate_minimum,'rate_minimums',policy,
    'next_offset',case when jsonb_array_length(rows)>50 then page_start+50 end,
    'rows',rows-50);
end $$;


-- Enabled keys alone are settlement candidates. No final awards until P07.
create function public.dfl_season_awards(p_season integer) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare ruleset jsonb; results jsonb:='{}'; payload jsonb; finished boolean; missing integer;
begin
 select result into payload from dfl_stats_private.finals where season_id=p_season;
 if found then return payload;end if;
 select r.rules,s.status='completed' into ruleset,finished
 from public.dfl_season_rules r join public.v144_seasons s using(season_id)
 where r.season_id=p_season and p_season>4;
 if not found then raise exception 'INVALID_SEASON';end if;
 select count(*) into missing from public.v144_matches m
 where season_id=p_season and home_score is not null and away_score is not null
 and not exists(select from dfl_stats_private.sources v where v.season_id=p_season and v.id=m.id);
 if ruleset->'goals'='true' then
   with scores as (select owner,sum(goals) goals from dfl_stats_private.totals(p_season)
     where goals is not null group by owner),
   ranked as (select *,rank() over(order by goals desc) rank from scores)
   select coalesce(jsonb_agg(to_jsonb(r) order by rank,owner),'[]') into payload from ranked r;
   results:=results||jsonb_build_object('goals',payload);
 end if;
 if ruleset->'ballon'='true' then results:=results||jsonb_build_object('ballon',dfl_stats_private.ballon(p_season));end if;
 if ruleset->'bestxi'='true' then
   payload:=dfl_stats_private.bestxi(p_season);
   if finished then payload:=payload||'{"status":"pending"}'::jsonb;end if;
   results:=results||jsonb_build_object('bestxi',payload);
 end if;
 if ruleset->'yashin'='true' then
   payload:=dfl_stats_private.yashin(p_season);
   if finished then payload:=payload||'{"status":"pending_review"}'::jsonb;end if;
   results:=results||jsonb_build_object('yashin',payload);
 end if;
 return jsonb_build_object('season',p_season,'unlinked',missing,'awards',results,
   'settlement',case when finished then 'pending' else 'live' end);
end $$;
revoke all on all tables in schema dfl_stats_private from public,anon,authenticated,service_role;
revoke all on all functions in schema dfl_stats_private from public,anon,authenticated,service_role;
revoke all on function public.dfl_season_awards(integer),public.dfl_season_stats(integer,text,text,integer) from public;
grant execute on function public.dfl_season_awards(integer),public.dfl_season_stats(integer,text,text,integer) to anon,authenticated,service_role;
commit;
