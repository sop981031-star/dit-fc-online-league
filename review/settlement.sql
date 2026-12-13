-- Install after P06 sources and statistics. Preserve the existing S4 settlement path.
begin;
create function dfl_stats_private.seal() returns trigger
language plpgsql security definer set search_path='' as $$
declare sid integer:=new.season_id; report jsonb; gk jsonb; hold text[]:='{}'; key text;
 rules jsonb; ranked text[]; finals jsonb; refs jsonb; winners jsonb;
begin
 if old.status='completed' or new.status<>'completed' or sid<=4 then return new; end if;
 if not exists(select from public.v144_archives where season_id=sid) then raise exception 'MISSING_ARCHIVE';end if;
 ranked:=dfl_season_private.regular_order(sid,new.participants);
 select r.rules into strict rules from public.dfl_season_rules r where season_id=sid;
 perform dfl_season_private.bracket(sid,rules,ranked,false);
 report:=public.dfl_season_awards(sid);
 gk:=dfl_stats_private.yashin(sid);
 for key in select jsonb_object_keys(report->'awards') loop
   if (key='yashin' and jsonb_array_length(gk->'review')>0)
      or (key<>'yashin' and (report->>'unlinked')::integer>0) then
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
 from public.v144_matches m left join dfl_stats_private.sources v on v.id=m.id and v.season_id=sid where m.season_id=sid;
 report:=report||jsonb_build_object('settlement',case when cardinality(hold)>0 then 'pending' else 'final' end,
  'held',hold,'standings',ranked,'champions',finals,'completed_at',new.completed_at,
  'unlinked_ids',coalesce((select jsonb_agg(x#>'{fixture,id}') from jsonb_array_elements(refs) x where x->>'match_id' is null),'[]'));
 insert into dfl_stats_private.final_rows select * from dfl_stats_private.totals where season_id=sid;
 insert into dfl_stats_private.finals(season_id,result,keepers,minimums,fixtures,policy,actor)
 select sid,report,gk,coalesce(jsonb_object_agg(metric,minimum),'{}'),refs,rules,auth.uid()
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
