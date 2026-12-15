-- Required after settlement.sql. Existing finals are never rewritten.
begin;
create or replace view dfl_stats_private.seal_sources as
 select * from dfl_stats_private.sources
 union all
 select 4,id,match_id,match_date,player_a,player_b,score_a,score_b,match_stats
 from dfl_awards_private.s4_verified_details;

-- Move publication to the guarded status change, within the same transaction.
drop trigger dfl_archive_best_xi on public.v144_archives;
drop trigger dfl_archive_yashin on public.v144_archives;

-- A legacy GK correction must not publish over a sealed pending record.
create function dfl_stats_private.freeze_legacy() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op<>'INSERT' or exists(select from dfl_stats_private.finals where season_id=4)
 then raise exception 'SEALED_RECORD';end if;
 return new;
end $$;
create trigger protect_s4_xi before insert or update or delete on dfl_awards_private.best_xi_finals
 for each row execute function dfl_stats_private.freeze_legacy();
create trigger protect_s4_gk before insert or update or delete on dfl_awards_private.s4_yashin_final
 for each row execute function dfl_stats_private.freeze_legacy();
revoke all on function dfl_stats_private.freeze_legacy() from public,anon,authenticated,service_role;

alter function public.dfl_s4_ballon_top10() set schema dfl_stats_private;
revoke all on function dfl_stats_private.dfl_s4_ballon_top10() from public,anon,authenticated,service_role;
create function public.dfl_s4_ballon_top10() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce((select case when result->'held' ? 'ballon' then '[]'::jsonb
  else result#>'{awards,ballon}' end from dfl_stats_private.finals where season_id=4),
  dfl_stats_private.dfl_s4_ballon_top10())
$$;
revoke all on function public.dfl_s4_ballon_top10() from public;
grant execute on function public.dfl_s4_ballon_top10() to anon,authenticated,service_role;
commit;
