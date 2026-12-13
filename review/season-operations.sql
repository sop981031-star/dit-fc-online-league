-- P04 isolated review only. One transaction, no data repair or production installation.
begin;
set local lock_timeout='5s';
select pg_advisory_xact_lock(1273144);
lock table public.v144_seasons in access exclusive mode;
do $$
begin
  if (select count(*) from public.v144_seasons where status <> 'completed') > 1 then
    raise exception 'AMBIGUOUS_SEASON';
  end if;
end $$;
alter table public.v144_seasons alter column status set not null;
create unique index dfl_single_open_season on public.v144_seasons ((1))
  where status <> 'completed';

-- Keep the original tournament logic and OID. No client execution of the inner function.
create schema dfl_season_private;
revoke all on schema dfl_season_private from public,anon,authenticated,service_role;
alter function public.v144_season_action(text,integer,jsonb) set schema dfl_season_private;
revoke all on function dfl_season_private.v144_season_action(text,integer,jsonb)
  from public,anon,authenticated,service_role;

-- Retain the existing S4 score gateway, including its row locks and optimistic check.
-- Refuse unexpected bodies rather than replacing newer code with an old copy.
do $$
declare
  source text := pg_get_functiondef('public.dfl_s4_manage_result(bigint,timestamptz,text,integer,integer,text)'::regprocedure);
  needle text := 'return public.v144_season_action(''score'',4,';
begin
  if cardinality(string_to_array(source,needle)) <> 2 then
    raise exception 'REVIEW_S4_RESULT_GATEWAY';
  end if;
  execute replace(source,needle,'return dfl_season_private.v144_season_action(''score'',4,');
end $$;

-- Legacy S4 progression only. New seasons require the revision-checked gateway below.
create function public.v144_season_action(p_action text,p_season_id integer,p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not exists(select from public.league_admins where user_id=auth.uid()) then
    raise exception 'ADMIN_REQUIRED' using errcode='42501';
  end if;
  if p_season_id is distinct from 4 or p_action is null or p_action not in ('start','advance','complete') then
    raise exception 'SEASON_GATEWAY_REQUIRED' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(1273144);
  return dfl_season_private.v144_season_action(p_action,4,'{}');
end $$;
revoke all on function public.v144_season_action(text,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.v144_season_action(text,integer,jsonb) to authenticated;

revoke insert,update,delete,truncate on public.v144_seasons, public.v144_matches, public.v144_archives
  from public,anon,authenticated;
-- Fail closed on inherited or column-level mutation privileges.
do $$
declare rel regclass; client text;
begin
  foreach rel in array array['public.v144_seasons'::regclass,'public.v144_matches'::regclass,'public.v144_archives'::regclass] loop
    foreach client in array array['anon','authenticated'] loop
      if has_any_column_privilege(client,rel,'INSERT,UPDATE') or has_table_privilege(client,rel,'DELETE,TRUNCATE') then
        raise exception 'REVIEW_DIRECT_GRANTS % %',client,rel;
      end if;
    end loop;
  end loop;
end $$;

-- P04-A. The S4 template is read-only and never written into historical rows.
create function dfl_season_private.defaults() returns jsonb language sql immutable set search_path='' as $$
 select '{"ucl":4,"uel":4,"supercup":true,"goals":true,"yashin":true,"ballon":true,"bestxi":true}'::jsonb
$$;
create function dfl_season_private.valid_rules(r jsonb,n integer) returns boolean
language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(r)='object' and n between 8 and 32
  and r-array['ucl','uel','supercup','goals','yashin','ballon','bestxi']='{}'::jsonb
  and jsonb_typeof(r->'ucl')='number' and jsonb_typeof(r->'uel')='number'
  and r->>'ucl' in ('0','2','4','8','16','32') and r->>'uel' in ('0','2','4','8','16','32')
  and (r->>'ucl')::int+(r->>'uel')::int<=n
  and (r->'supercup'='false'::jsonb or (r->>'ucl'<>'0' and r->>'uel'<>'0'))
  and not exists(select from unnest(array['supercup','goals','yashin','ballon','bestxi']) k
    where jsonb_typeof(r->k) is distinct from 'boolean'),false)
$$;
create table public.dfl_season_rules(
 season_id integer primary key references public.v144_seasons(season_id) on delete restrict check(season_id>=5),
 rules jsonb not null
);
alter table public.dfl_season_rules enable row level security;
revoke all on public.dfl_season_rules from public,anon,authenticated,service_role;
grant select on public.dfl_season_rules to anon,authenticated;
create policy registered_rules on public.dfl_season_rules for select to anon,authenticated
 using(exists(select from public.v144_seasons s where s.season_id=dfl_season_rules.season_id));
create function dfl_season_private.lock_rules() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op<>'INSERT' then raise exception 'RULES_LOCKED'; end if;
 if not exists(select from public.v144_seasons where season_id=new.season_id and status='upcoming'
   and dfl_season_private.valid_rules(new.rules,cardinality(participants))) then
   raise exception 'INVALID_RULES';
 end if;
 return new;
end $$;
create trigger locked_rules before insert or update or delete on public.dfl_season_rules
 for each row execute function dfl_season_private.lock_rules();

-- P03. Never expose drafts through legacy public v127 readers.
create table dfl_season_private.draft (
 season_id integer primary key check(season_id between 5 and 999),
 season_name text not null,
 participants jsonb not null,
 rules jsonb not null,
 matches jsonb not null default '[]',
 revision bigint not null default 0
);
revoke all on dfl_season_private.draft from public,anon,authenticated,service_role;
alter table dfl_season_private.draft enable row level security;

create function dfl_season_private.pairs(teams jsonb) returns jsonb
language sql immutable set search_path='' as $$
 with roster as (select value,ordinality i from jsonb_array_elements_text(teams) with ordinality)
 select jsonb_agg(jsonb_build_object('a',a.value,'b',b.value,'sa',null,'sb',null) order by a.i,b.i)
 from roster a join roster b on a.i<b.i
$$;

create function dfl_season_private.require_archive(previous integer) returns void
language plpgsql set search_path='' as $$
declare snap jsonb; original jsonb; n integer;
begin
 select a.snapshot,cardinality(s.participants) into snap,n from public.v144_seasons s
 join public.v144_archives a using(season_id)
 where s.season_id=previous and s.status='completed' and s.completed_at is not null
 and a.snapshot->>'season_id'=previous::text and a.snapshot->>'completed_at' is not null
 and a.snapshot->'participants'=to_jsonb(s.participants) and cardinality(s.participants) between 8 and 32
 for share of s,a;
 if not found then raise exception 'ARCHIVE_REQUIRED'; end if;
 select jsonb_agg(jsonb_build_object('a',home,'b',away,'sa',home_score,'sb',away_score,
   'phase',phase,'slot',slot) order by id) into original
 from public.v144_matches where season_id=previous
 having bool_and(home_score is not null and away_score is not null)
 and count(*) filter(where phase='regular')=n*(n-1)/2
 and count(*) filter(where phase<>'regular')=7;
 if original is null or snap->'matches' is distinct from original then
   raise exception 'ARCHIVE_MISMATCH';
 end if;
end $$;
revoke all on function dfl_season_private.pairs(jsonb),dfl_season_private.require_archive(integer)
 from public,anon,authenticated,service_role;

create or replace function public.dfl_operations(
  action text default 'read', target integer default null, expected bigint default null,
  form jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  live public.v144_seasons%rowtype;
  draft dfl_season_private.draft%rowtype;
  next_id integer;
  policy_value jsonb;
  teams jsonb;
  result jsonb;
  game public.v144_matches%rowtype;
  past jsonb;
  before_count integer;
  n integer;
begin
  if auth.uid() is null or not exists(select 1 from public.league_admins where user_id=auth.uid()) then
    raise exception 'ADMIN_REQUIRED' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(1273144);
  if (select count(*) from public.v144_seasons where status<>'completed')>1 then
    raise exception 'AMBIGUOUS_SEASON';
  end if;
  select * into live from public.v144_seasons where status<>'completed' for update;
  select coalesce(max(season_id),3)+1 into next_id from public.v144_seasons;
  if exists(select from public.league_seasons_v127 s where s.status='draft' and s.season_id>=next_id) then
    raise exception 'REVIEW_LEGACY_DRAFT';
  end if;
  select * into draft from dfl_season_private.draft where season_id=next_id for update;
  if action='read' then
    select coalesce(jsonb_agg(season_id order by season_id desc),'[]') into past from public.v144_archives;
    return jsonb_build_object('current',case when live.season_id is not null then to_jsonb(live) end,
      'roster', (select participants from public.v144_seasons where season_id=next_id-1),
      'previous_rules',case when next_id=5 then dfl_season_private.defaults()
        else (select rules from public.dfl_season_rules where season_id=next_id-1) end,
      'current_rules',(select rules from public.dfl_season_rules where season_id=live.season_id),
      'past',past,'next',jsonb_build_object('season_id',next_id,'season_name',draft.season_name,
      'rules',draft.rules,'revision',draft.revision,'participants',draft.participants,'matches',draft.matches));
  end if;
  if target is null or target not between 5 and 999 then raise exception 'INVALID_TARGET'; end if;
  if action in ('save','rules','fixtures','unlock','prepare') then
    if target<>next_id or expected is distinct from draft.revision then raise exception 'STALE_DRAFT'; end if;
    if action<>'save' and draft.season_id is null then raise exception 'DRAFT_REQUIRED'; end if;
    if action='save' then
      if draft.matches<>'[]' then raise exception 'FIXTURES_LOCKED'; end if;
      if jsonb_typeof(form->'participants') is distinct from 'array' or
         jsonb_typeof(form->'name') is distinct from 'string' or
         length(trim(form->>'name')) not between 1 and 100 or form->>'name' ~ '[[:cntrl:]]'
         then raise exception 'INVALID_FORM'; end if;
      select jsonb_agg(trim(value) order by ordinality) into teams
        from jsonb_array_elements_text(form->'participants') with ordinality;
      if coalesce(jsonb_array_length(teams),0) not between 8 and 32 or
         (select count(distinct value) from jsonb_array_elements_text(teams)
          where length(value) between 1 and 40 and value !~ '[[:cntrl:]]' and value ~ '[^[:space:]]')<>jsonb_array_length(teams)
         or exists(select from jsonb_array_elements(form->'participants') where jsonb_typeof(value)<>'string')
      then raise exception 'INVALID_ROSTER'; end if;
      policy_value:=coalesce(form->'rules',draft.rules,dfl_season_private.defaults());
      if not dfl_season_private.valid_rules(policy_value,jsonb_array_length(teams)) then raise exception 'INVALID_RULES';end if;
      if draft.season_id is null then
        insert into dfl_season_private.draft(season_id,season_name,participants,rules)
          values(target,trim(form->>'name'),teams,policy_value);
      else
        update dfl_season_private.draft as d set season_name=trim(form->>'name'),participants=teams,rules=policy_value,
          revision=revision+1 where season_id=target;
      end if;
    elsif action='rules' then
      if not dfl_season_private.valid_rules(form->'rules',jsonb_array_length(draft.participants)) then
        raise exception 'INVALID_RULES';
      end if;
      update dfl_season_private.draft set rules=form->'rules',revision=revision+1 where season_id=target;
    elsif action='fixtures' then
      if draft.participants is distinct from form->'participants' or draft.matches<>'[]'
        then raise exception 'ROSTER_CHANGED'; end if;
      update dfl_season_private.draft as d set matches=dfl_season_private.pairs(draft.participants),
        revision=revision+1 where season_id=target;
    elsif action='unlock' then
      if draft.matches='[]' then raise exception 'NO_FIXTURES'; end if;
      update dfl_season_private.draft as d set matches='[]',revision=revision+1 where season_id=target;
    else
      if live.season_id is not null or draft.matches='[]' then raise exception 'NOT_READY'; end if;
      perform dfl_season_private.require_archive(target-1);
      if draft.matches is distinct from dfl_season_private.pairs(draft.participants)
        then raise exception 'INVALID_FIXTURES'; end if;
      result:=dfl_season_private.v144_season_action('prepare',target,jsonb_build_object(
        'season_name',draft.season_name,'participants',draft.participants,'matches',draft.matches));
      insert into public.dfl_season_rules values(target,draft.rules);
      delete from dfl_season_private.draft where season_id=target;
      return result;
    end if;
    return jsonb_build_object('season_id',target,'revision',coalesce(draft.revision+1,0));
  end if;
  if target is distinct from live.season_id or expected is distinct from live.revision or
     form->>'stage' is distinct from live.status then raise exception 'STALE_SEASON'; end if;
  select rules into strict policy_value from public.dfl_season_rules where season_id=target;
  if action='start' then perform dfl_season_private.require_archive(target-1); end if;
  if action='advance' then
    if policy_value->>'ucl'<>'4' or policy_value->>'uel'<>'4' or policy_value->>'supercup'<>'true'
      then raise exception 'VARIABLE_CUPS_PENDING';end if;
    if live.status='active' then
      n:=cardinality(live.participants);
      if n is null or n<8 or (select count(*) from public.v144_matches where season_id=target and phase='regular')<>n*(n-1)/2
         or exists(select from public.v144_matches where season_id=target and
           (phase<>'regular' or home_score is null or away_score is null)) then
        raise exception 'REGULAR_MATCHES_UNFINISHED';
      end if;
    end if;
    select count(*) into before_count from public.v144_matches where season_id=target and phase<>'regular';
    result:=dfl_season_private.v144_season_action(action,target,'{}');
    if (select count(*) from public.v144_matches where season_id=target and phase<>'regular')<=before_count then
      raise exception 'NO_CUP_ADVANCEMENT';
    end if;
    -- The original function already increments revision on active -> playoffs.
    if live.status='playoffs' then
      update public.v144_seasons set revision=revision+1 where season_id=target;
    end if;
    return result;
  end if;
  if action in ('start','complete') then
    result:=dfl_season_private.v144_season_action(action,target,'{}');
    if action='complete' then perform dfl_season_private.require_archive(target); end if;
    return result;
  end if;
  if action='score' and target>4 then
    if coalesce(form->>'home_score','') !~ '^[0-9]{1,2}$' or
       coalesce(form->>'away_score','') !~ '^[0-9]{1,2}$' or
       jsonb_typeof(form->'home_score') is distinct from 'number' or
       jsonb_typeof(form->'away_score') is distinct from 'number' then
      raise exception 'INVALID_SCORE';
    end if;
    select * into strict game from public.v144_matches where season_id=target and id=(form->>'fixture')::bigint for update;
    if game.updated_at is distinct from (form->>'updated_at')::timestamptz or game.home_score is not null or game.away_score is not null then
      raise exception 'STALE_FIXTURE';
    end if;
    return dfl_season_private.v144_season_action(action,target,jsonb_build_object('phase',game.phase,'slot',game.slot,
      'home_score',form->'home_score','away_score',form->'away_score'));
  end if;
  raise exception 'UNSUPPORTED_ACTION';
end $$;
revoke all on function public.dfl_operations(text,integer,bigint,jsonb) from public,anon,service_role;
grant execute on function public.dfl_operations(text,integer,bigint,jsonb) to authenticated;
-- Read-only public projection under the caller's existing SELECT grants and RLS.
-- Sorting names here keeps the last tie-break identical to v144_season_action.
create function public.dfl_competition(p_season integer default null)
returns jsonb language sql stable security invoker set search_path='' as $$
 with seasons as (
   select season_id,status,participants,season_name from public.v144_seasons where season_id>=4
 ), selected as (
   select * from seasons where p_season is null or season_id=p_season
   order by (status<>'completed') desc, season_id desc limit 1
 )
 select jsonb_build_object(
   'catalog',(select jsonb_agg(jsonb_build_object('season_id',season_id,'status',status) order by season_id desc) from seasons),
   'season',(select jsonb_build_object('season_id',s.season_id,'status',s.status,'season_name',s.season_name,
     'participants',(select jsonb_agg(player order by player) from unnest(s.participants) player)) from selected s),
   'matches',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'season_id',m.season_id,
     'home',m.home,'away',m.away,'home_score',m.home_score,'away_score',m.away_score,
     'phase',m.phase,'slot',m.slot,'updated_at',m.updated_at) order by m.id)
     from public.v144_matches m join selected s using(season_id)),'[]'::jsonb))
$$;
revoke all on function public.dfl_competition(integer) from public;
grant execute on function public.dfl_competition(integer) to anon,authenticated;
commit;
