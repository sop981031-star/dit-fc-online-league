"""Emit one SELECT for S4 parity. No credentials, writes or individual data in output."""
from pathlib import Path
sql = Path('review/season-stats.sql').read_text()
def body(name):
    return sql.split('create function dfl_stats_private.'+name+'(',1)[1].split('$$')[1].replace('p_season','4').replace('dfl_stats_private.sources','src').replace('dfl_stats_private.gk_sides','gk')
def view(name):
    return sql.split('create view dfl_stats_private.'+name+' as',1)[1].split(';',1)[0].replace('dfl_stats_private.','')
print(f"""with src as (select 4 season_id,* from dfl_awards_private.s4_verified_details),
gk as (select 4 season_id,* from dfl_awards_private.s4_yashin_sides),
sides as (select 4 season_id,* from dfl_awards_private.s4_advanced_sides),
appearances as ({view('appearances')}), totals as ({view('totals')}),
new_scores(owner,person,card,games,goals,assists,average) as ({body('totals')}),
old_scores as (select * from public.dfl_s4_player_totals()),
delta as ((select * from old_scores except all select * from new_scores)
union all (select * from new_scores except all select * from old_scores)),
diff as ((select to_jsonb(t)-'season_id' from totals t except all select to_jsonb(o) from dfl_awards_private.s4_advanced_totals o)
union all (select to_jsonb(o) from dfl_awards_private.s4_advanced_totals o except all select to_jsonb(t)-'season_id' from totals t))
select (select count(*) from src) linked,(select count(*) from totals) stat_rows,
(select count(*) from delta) player_differences,(select count(*) from diff) stat_differences,
({body('ballon')})=public.dfl_s4_ballon_top10() ballon,
({body('bestxi')})=dfl_awards_private.s4_candidates() bestxi,
({body('yashin')})=dfl_awards_private.s4_yashin_live() yashin""")
