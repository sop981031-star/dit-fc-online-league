-- The existing Yashin archive is the source for historical matches. Newly verified
-- links carry player source objects only until this trigger stores them privately.
create table dfl_awards_private.s4_advanced_sources (
  match_id text not null,
  owner text not null,
  opponent text not null,
  score_for integer not null,
  score_against integer not null,
  players jsonb not null check(jsonb_typeof(players)='array'),
  primary key (match_id, owner, opponent, score_for, score_against)
);
alter table dfl_awards_private.s4_advanced_sources enable row level security;
revoke all on dfl_awards_private.s4_advanced_sources from public, anon, authenticated;

create function dfl_awards_private.capture_s4_advanced_source() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  a jsonb:=new.match_stats#>'{a,advanced_source}';
  b jsonb:=new.match_stats#>'{b,advanced_source}';
begin
  new.match_stats:=new.match_stats #- '{a,advanced_source}' #- '{b,advanced_source}';
  if tg_table_name='league_nexon_fixture_links_v1296' then
    if new.season_id<>4 then return new; end if;
  end if;
  if jsonb_typeof(a) is distinct from 'array' or jsonb_typeof(b) is distinct from 'array' then
    return new;
  end if;
  if jsonb_array_length(a) between 1 and 30 and jsonb_array_length(b) between 1 and 30 then
    insert into dfl_awards_private.s4_advanced_sources(match_id,owner,opponent,score_for,score_against,players)
    values (new.match_id,new.player_a,new.player_b,new.score_a,new.score_b,a),
           (new.match_id,new.player_b,new.player_a,new.score_b,new.score_a,b)
    on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function dfl_awards_private.capture_s4_advanced_source() from public, anon, authenticated;
create trigger dfl_s4_regular_save_advanced_source
before insert or update of match_stats on public.league_nexon_fixture_links_v1296
for each row execute function dfl_awards_private.capture_s4_advanced_source();
create trigger dfl_s4_cup_save_advanced_source
before insert or update of match_stats on public.dfl_s4_cup_details
for each row execute function dfl_awards_private.capture_s4_advanced_source();

create view dfl_awards_private.s4_advanced_sides as
select v.id fixture_id, v.match_id, v.match_date, t.owner,
       coalesce(captured.players, archived.players) players
from dfl_awards_private.s4_verified_details v
join public.v144_matches m on m.id=v.id and m.season_id=4
  and m.phase in ('regular','ucl','uel','supercup')
cross join lateral (values
  (v.player_a,v.player_b,v.score_a,v.score_b),
  (v.player_b,v.player_a,v.score_b,v.score_a)
) t(owner,opponent,gf,ga)
left join dfl_awards_private.s4_advanced_sources captured
  on (captured.match_id,captured.owner,captured.opponent,captured.score_for,captured.score_against)=
     (v.match_id,t.owner,t.opponent,t.gf,t.ga)
left join dfl_awards_private.s4_yashin_raw_matches raw
  on captured.match_id is null and (raw.fixture_id,raw.match_id)=(v.id,v.match_id)
  and raw.payload->>'matchId'=v.match_id and raw.payload->'matchType'='40'::jsonb
left join public.league_nexon_accounts_v1290 account on account.player_name=t.owner and raw.match_id is not null
left join lateral (
  select jsonb_agg(side->'player')->0 players
  from jsonb_array_elements(case when jsonb_typeof(raw.payload->'matchInfo')='array'
    then raw.payload->'matchInfo' else '[]'::jsonb end) side
  where side->>'ouid'=account.ouid and side#>>'{shoot,goalTotal}'=t.gf::text
    and side#>'{matchDetail,matchEndType}'='0'::jsonb
    and jsonb_typeof(side->'player')='array'
  having count(*)=1
) archived on true
where v.player_a<>v.player_b;

create function dfl_awards_private.advanced_count(p_value jsonb) returns integer
language sql immutable strict parallel safe set search_path='' as $$
  select case when jsonb_typeof(p_value)='number' and p_value::text ~ '^[0-9]{1,9}$'
    then p_value::text::integer end
$$;
create function dfl_awards_private.advanced_rate(p_success bigint,p_attempt bigint) returns numeric
language sql immutable strict parallel safe set search_path='' as $$
  select case when p_success between 0 and p_attempt then p_success::numeric/nullif(p_attempt,0) end
$$;
revoke all on function dfl_awards_private.advanced_count(jsonb),dfl_awards_private.advanced_rate(bigint,bigint)
  from public, anon, authenticated;

create view dfl_awards_private.s4_advanced_appearances as
with raw as (
  select s.fixture_id,s.match_id,s.match_date,s.owner,e.n,
    case when jsonb_typeof(e.p->'spId')='number' and e.p->>'spId' ~ '^[1-9][0-9]{0,12}$'
         then (e.p->>'spId')::bigint end card,
    dfl_awards_private.advanced_count(e.p->'spPosition') pos,e.p->'status' status
  from dfl_awards_private.s4_advanced_sides s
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
  a.fixture_id,a.match_id,a.match_date,a.owner,a.person,a.card,a.pos,a.rating,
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

create view dfl_awards_private.s4_advanced_totals as
with totals as (
  select owner,person,count(*) games,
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
  from dfl_awards_private.s4_advanced_appearances
  group by owner,person
)
select owner,person,games,card,position,gk_games,average_rating,goals,assists,shots,shots_on_target,
  passes_attempted,passes_completed,tackles_attempted,tackles_won,blocks_attempted,blocks_completed,yellow_cards,saves,
  case when valid_target then dfl_awards_private.advanced_rate(shots_on_target,shots) end shot_accuracy,
  case when valid_conversion then dfl_awards_private.advanced_rate(goals,shots) end goal_conversion,
  case when valid_pass then dfl_awards_private.advanced_rate(passes_completed,passes_attempted) end pass_accuracy,
  case when valid_tackle then dfl_awards_private.advanced_rate(tackles_won,tackles_attempted) end tackle_accuracy,
  case when valid_block then dfl_awards_private.advanced_rate(blocks_completed,blocks_attempted) end block_accuracy
from totals;
revoke all on dfl_awards_private.s4_advanced_sides,dfl_awards_private.s4_advanced_appearances,
  dfl_awards_private.s4_advanced_totals from public, anon, authenticated;

-- Season 4 thresholds approved for rate rankings only.
create table dfl_awards_private.s4_advanced_rate_minimums (
  metric text primary key check(metric in ('shot_accuracy','goal_conversion','pass_accuracy','tackle_accuracy','block_accuracy')),
  minimum integer not null check(minimum>0)
);
alter table dfl_awards_private.s4_advanced_rate_minimums enable row level security;
revoke all on dfl_awards_private.s4_advanced_rate_minimums from public, anon, authenticated;
insert into dfl_awards_private.s4_advanced_rate_minimums(metric,minimum) values
  ('shot_accuracy',5),('goal_conversion',5),('pass_accuracy',25),('tackle_accuracy',5),('block_accuracy',3);

-- Public sports statistics only. No raw JSON, account IDs, match IDs or timestamps.
create function public.dfl_s4_advanced_stats(p_owner text default null,p_metric text default null,p_offset integer default 0)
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
    rate_minimum:=(policy->>p_metric)::integer;
  end if;
  select jsonb_build_object('linked',count(*),'covered',count(*) filter(where exists(
    select 1 from dfl_awards_private.s4_advanced_appearances a where a.fixture_id=v.id
  ))) into coverage
  from dfl_awards_private.s4_verified_details v
  join public.v144_matches m on m.id=v.id and m.season_id=4 and m.phase in ('regular','ucl','uel','supercup')
  where p_owner is null or p_owner in(v.player_a,v.player_b);
  if p_owner is not null then
    stats:=public.dfl_s4_yashin();
    with yashin as (
      select p from jsonb_array_elements((stats->'players')||(stats->'unqualified')) p
      where p->>'owner'=p_owner
    )
    select coalesce(jsonb_agg(to_jsonb(t)||jsonb_build_object('yashin',y.p-'owner'-'cards'-'person')
      order by t.games desc,t.person),'[]') into rows
    from dfl_awards_private.s4_advanced_totals t
    left join yashin y on y.p->>'person'=t.person::text
    where t.owner=p_owner;
    return jsonb_build_object('season',4,'coverage',coverage,'rows',rows);
  end if;
  if attempts is not null and rate_minimum is null then
    return jsonb_build_object('season',4,'coverage',coverage,'status','pending_minimum','rows','[]'::jsonb);
  end if;
  with candidates as (
    select t.owner,t.person,t.card,t.games,(data->>p_metric)::numeric value,(data->>attempts)::bigint attempts
    from dfl_awards_private.s4_advanced_totals t cross join lateral to_jsonb(t) as record_json(data)
    where data->>p_metric is not null and (rate_minimum is null or (data->>attempts)::bigint>=rate_minimum)
  ), ranked as (
    select *,rank() over(order by value desc) place from candidates
  ), page as (
    select * from ranked order by place,owner,person limit 51 offset page_start
  )
  select coalesce(jsonb_agg(to_jsonb(page) order by place,owner,person),'[]') into rows from page;
  return jsonb_build_object('season',4,'coverage',coverage,'status','ready','minimum_attempts',rate_minimum,'rate_minimums',policy,
    'next_offset',case when jsonb_array_length(rows)>50 then page_start+50 end,
    'rows',rows-50);
end $$;
revoke all on function public.dfl_s4_advanced_stats(text,text,integer) from public, anon, authenticated;
grant execute on function public.dfl_s4_advanced_stats(text,text,integer) to anon, authenticated, service_role;
