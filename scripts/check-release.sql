-- Post-migration assertions on a disposable DB with completed seasons.
begin read only;
do $$
declare h jsonb:=public.dfl_honours(); f record; rowdata jsonb; k text; p jsonb;
begin
 if jsonb_array_length(h)=0 then raise exception 'NO_TEST_SEASONS';end if;
 for f in select * from dfl_stats_private.finals loop
   select value into strict rowdata from jsonb_array_elements(h) where value->>'season'=f.season_id::text;
   if rowdata->>'regular' is distinct from f.result#>>'{standings,0}' or
      rowdata->'cups' is distinct from f.result->'champions' then raise exception 'TITLE_DRIFT';end if;
   for k in select jsonb_object_keys(rowdata->'awards') loop
     if f.result->'held' ? k or f.policy->k is distinct from 'true'::jsonb then raise exception 'INVALID_PUBLICATION';end if;
     for p in select value from jsonb_array_elements(rowdata#>array['awards',k]) loop
       if (dfl_stats_private.career(f.season_id,p->>'owner')->'awards' ? k) is not true
       then raise exception 'PROFILE_DRIFT';end if;
     end loop;
   end loop;
   if f.policy->'goals'='true' and f.result#>'{awards,goals}' is distinct from dfl_stats_private.score_table(f.season_id)
    then raise exception 'SCORE_DRIFT';end if;
 end loop;
end $$;
rollback;
