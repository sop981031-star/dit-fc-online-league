-- RF (20) and LF (22) compete for the single ST place, alongside CF, RS, ST, LS.
-- Replace only the existing position list. Never rewrite archived results.
do $patch$
declare
  signature text;
  target regprocedure;
  ddl text;
  prior constant text := $old$(21,'ST',1),(24,'ST',1)$old$;
  revised constant text := $new$(20,'ST',1),(21,'ST',1),(22,'ST',1),(24,'ST',1)$new$;
begin
  foreach signature in array array['dfl_awards_private.s4_candidates()', 'dfl_stats_private.bestxi(integer)'] loop
    target := to_regprocedure(signature);
    -- The common season module is optional in S4-only installations.
    if target is null and signature = 'dfl_stats_private.bestxi(integer)' then continue; end if;
    if target is null then raise exception 'Missing %', signature; end if;
    ddl := pg_get_functiondef(target);
    if strpos(ddl,revised)>0 then continue; end if;
    if array_length(string_to_array(ddl,prior),1)<>2 or ddl ~ '\((20|22),''[A-Z]+''[,]' then
      raise exception 'Unexpected Best XI mapping in %', signature;
    end if;
    execute replace(ddl,prior,revised);
  end loop;
end;
$patch$;
