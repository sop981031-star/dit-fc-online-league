-- Apply with season4-guard.sql in one release transaction.
begin;
create view dfl_stats_private.seal_sources as select * from dfl_stats_private.sources;
revoke all on dfl_stats_private.seal_sources from public,anon,authenticated,service_role;

-- One participant per side. A completed score is independent of player attribution.
create function dfl_stats_private.score_table(sid integer) returns jsonb
language sql stable set search_path='' as $$
 with goals as (
 select owner,sum(g) goals from public.v144_matches m
 cross join lateral (values(m.home,m.home_score),(m.away,m.away_score)) t(owner,g)
 where m.season_id=sid and m.phase in ('regular','ucl','uel','supercup')
 and m.home_score is not null and m.away_score is not null group by owner),
 places as (select *,rank() over(order by goals desc) rank from goals)
 select coalesce(jsonb_agg(to_jsonb(p) order by rank,owner),'[]') from places p
$$;
revoke all on function dfl_stats_private.score_table(integer) from public,anon,authenticated,service_role;

create function dfl_stats_private.seal() returns trigger
language plpgsql security definer set search_path='' as $$
declare sid integer:=new.season_id; report jsonb; gk jsonb; hold text[]:='{}'; key text;
 rules jsonb; ranked text[]; finals jsonb; refs jsonb; winners jsonb;
 missing jsonb; invalid jsonb; positions jsonb;
begin
 if old.status='completed' or new.status<>'completed' or sid<4 then return new; end if;
 if not exists(select from public.v144_archives where season_id=sid) then raise exception 'MISSING_ARCHIVE';end if;
 ranked:=dfl_season_private.regular_order(sid,new.participants);
 if sid=4 then rules:=dfl_season_private.defaults();
 else select r.rules into strict rules from public.dfl_season_rules r where season_id=sid;end if;
 perform dfl_season_private.bracket(sid,rules,ranked,false);
 if exists(select from public.v144_matches where season_id=sid and (home_score is null or away_score is null))
 then raise exception 'RESULTS_INCOMPLETE';end if;
 -- Require a rated player on each side, and usable position evidence for XI.
 with sides as (
  select m.id,v.match_id,t.players
  from public.v144_matches m left join dfl_stats_private.seal_sources v on v.id=m.id and v.season_id=sid
  cross join lateral (values(v.match_stats#>'{a,players}'),(v.match_stats#>'{b,players}')) t(players)
  where m.season_id=sid
 ), issues as (
  select s.*,p.rated,p.positioned from sides s
  cross join lateral (
    select count(*) rated,count(*) filter(where x->>'sp_position' ~ '^([0-9]|1[0-9]|2[0-8])$') positioned
    from jsonb_array_elements(case when jsonb_typeof(s.players)='array' then s.players else '[]' end) x
    where case when x->>'sp_id' ~ '^[1-9][0-9]{0,12}$' and jsonb_typeof(x->'rating')='number'
      then mod((x->>'sp_id')::numeric,1000000)>0 and (x->>'rating')::numeric between 0.01 and 10 else false end
  ) p
 )
 select coalesce(jsonb_agg(distinct id order by id) filter(where match_id is null),'[]'),
 coalesce(jsonb_agg(distinct id order by id) filter(where match_id is not null and rated=0),'[]'),
 coalesce(jsonb_agg(distinct id order by id) filter(where match_id is not null and positioned<rated),'[]')
 into missing,invalid,positions from issues;
 if sid=4 then
   gk:=dfl_awards_private.s4_yashin_live();
   report:=jsonb_build_object('season',4,'awards',jsonb_build_object(
     'goals','[]'::jsonb,'ballon',public.dfl_s4_ballon_top10(),
     'yashin',gk||'{"status":"pending_review","winners":[]}'::jsonb,
     'bestxi',dfl_awards_private.s4_candidates()||'{"status":"pending"}'::jsonb));
 else
   report:=public.dfl_season_awards(sid);
   gk:=dfl_stats_private.yashin(sid);
 end if;
 report:=report||jsonb_build_object('unlinked',jsonb_array_length(missing),'unlinked_ids',missing,
   'invalid_players',invalid,'missing_positions',positions);
 if report->'awards' ? 'goals' then
   report:=jsonb_set(report,'{awards,goals}',dfl_stats_private.score_table(sid));
 end if;
 for key in select jsonb_object_keys(report->'awards') loop
   if (key='yashin' and jsonb_array_length(gk->'review')>0)
      or (key in ('ballon','bestxi') and (missing<>'[]' or invalid<>'[]'))
      or (key='bestxi' and positions<>'[]') then
     hold:=array_append(hold,key);
   elsif key='yashin' then
     select coalesce(jsonb_agg(p),'[]') into winners from jsonb_array_elements(gk->'players') p where p->>'place'='1';
     report:=jsonb_set(report,'{awards,yashin}',gk||jsonb_build_object('status','final','winners',winners));
   elsif key='bestxi' then
     report:=jsonb_set(report,'{awards,bestxi,status}','"final"');
   end if;
 end loop;
 select coalesce(jsonb_object_agg(phase,case when home_score>away_score then home else away end),'{}')
 into finals from public.v144_matches where season_id=sid and phase<>'regular' and slot='final';
 select jsonb_agg(jsonb_build_object('fixture',to_jsonb(m),'match_id',v.match_id,
   'source_hash',md5(v.match_stats::text)) order by m.id) into refs
 from public.v144_matches m left join dfl_stats_private.seal_sources v on v.id=m.id and v.season_id=sid where m.season_id=sid;
 report:=report||jsonb_build_object('settlement',case when cardinality(hold)>0 then 'pending' else 'final' end,
  'held',hold,'standings',ranked,'champions',finals,'completed_at',new.completed_at);
 if sid=4 then
   if not ('bestxi'=any(hold)) then
     insert into dfl_awards_private.best_xi_finals(season_id,result)
      values(4,report#>'{awards,bestxi}'||jsonb_build_object('finalized_at',new.completed_at));
   end if;
   if not ('yashin'=any(hold)) then
     insert into dfl_awards_private.s4_yashin_final(season_id,result)
      values(4,report#>'{awards,yashin}'||jsonb_build_object('finalized_at',new.completed_at));
   end if;
 else
   insert into dfl_stats_private.final_rows select * from dfl_stats_private.totals where season_id=sid;
 end if;
 insert into dfl_stats_private.finals(season_id,result,keepers,minimums,fixtures,policy,actor,version)
 select sid,report,gk,coalesce(jsonb_object_agg(metric,minimum),'{}'),refs,rules,auth.uid(),case when sid=4 then 'S4-RC1' else 'P06-RC1' end
 from dfl_awards_private.s4_advanced_rate_minimums;
 return new;
end $$;
create trigger seal_results after update of status on public.v144_seasons
 for each row execute function dfl_stats_private.seal();

create function dfl_stats_private.lock_record() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name in ('finals','final_rows','v144_archives') then raise exception 'SEALED_RECORD';end if;
 if tg_table_name='v144_seasons' then
   if old.status='completed' then raise exception 'SEALED_RECORD';end if;
 elsif tg_op<>'INSERT' and exists(select from public.v144_seasons where season_id=old.season_id and status='completed')
 or tg_op<>'DELETE' and exists(select from public.v144_seasons where season_id=new.season_id and status='completed')
 then raise exception 'SEALED_RECORD';end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
do $$declare rel regclass;
begin
 foreach rel in array array['dfl_stats_private.finals'::regclass,'dfl_stats_private.final_rows'::regclass,
 'public.v144_archives'::regclass,'public.v144_seasons'::regclass] loop
 execute format('create trigger archive_guard before update or delete on %s for each row execute function dfl_stats_private.lock_record()',rel);
 end loop;
 foreach rel in array array['public.v144_matches'::regclass,'public.dfl_season_rules'::regclass,'dfl_sync_private.links'::regclass] loop
 execute format('create trigger archive_guard before insert or update or delete on %s for each row execute function dfl_stats_private.lock_record()',rel);
 end loop;
end $$;
revoke all on function dfl_stats_private.seal(),dfl_stats_private.lock_record() from public,anon,authenticated,service_role;
-- TRUNCATE does not run row-level archive guards.
revoke truncate on public.v144_matches,public.v144_archives,public.v144_seasons,public.dfl_season_rules
 from public,anon,authenticated,service_role;
commit;

-- Shared, final-only read model. No candidate data, raw IDs, or live account joins.
begin;
create function public.dfl_honours() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('season',season_id,'regular',result#>>'{standings,0}',
   'cups',result->'champions','awards',coalesce((
     select jsonb_object_agg(k,recipients) from (
       select k,jsonb_agg(distinct p) recipients
       from jsonb_each(result->'awards') a(k,v)
       cross join lateral jsonb_array_elements(case k when 'bestxi' then v->'players'
         when 'yashin' then v->'winners' else v end) p
       where policy->k='true' and not (result->'held' ? k)
         and (k in ('bestxi','yashin') or (p->>'rank'='1' and (k<>'goals' or (p->>'goals')::integer>0)))
       group by k
     ) winners
   ),'{}')) order by season_id desc),'[]') from dfl_stats_private.finals
$$;
revoke all on function public.dfl_honours() from public;
grant execute on function public.dfl_honours() to anon,authenticated,service_role;
commit;
