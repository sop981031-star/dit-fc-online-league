import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
const dir='supabase/migrations/';
const migration=suffix=>readFileSync(dir+readdirSync(dir).find(f=>f.endsWith(suffix+'.sql')),'utf8');
const advanced=migration('advanced_stats');
export async function installStats(q){
 await q(advanced.slice(advanced.indexOf('create function dfl_awards_private.advanced_count'),advanced.indexOf('create view dfl_awards_private.s4_advanced_appearances')));
 await q(advanced.slice(advanced.indexOf('create table dfl_awards_private.s4_advanced_rate_minimums'),advanced.indexOf('create function public.dfl_s4_advanced_stats')));
 await q(readFileSync('review/season-stats.sql','utf8'));
}
export async function checkStats(q,scalar){
 const awards=s=>scalar('select dfl_season_awards($1) x',[s]);
 const stats=(s,metric=null)=>scalar('select dfl_season_stats($1,$2,$3) x',[s,metric?null:'A',metric]);
 await q('begin');
 try{
 // Keep the P05 sample intact. Add cloned official sources in rollback-only QA seasons.
 for(let mask=0;mask<16;mask++){
  const sid=10+mask,keys=['goals','yashin','ballon','bestxi'];
  const rules={ucl:mask%2?4:0,uel:mask%4>=2?4:0,supercup:mask%8===7};
  keys.forEach((k,i)=>rules[k]=!!(mask&(1<<i)));
  await q("insert into v144_seasons(season_id,status,participants) values($1,'upcoming',array['A','B','C','D','E','F','G','H'])",[sid]);
  await q('insert into dfl_season_rules values($1,$2)',[sid,rules]);
  await q("update v144_seasons set status='completed' where season_id=$1",[sid]);
  const sides=Object.fromEntries(['a','b'].map(k=>[k,{
   players:Array.from({length:11},(_,i)=>({sp_id:100+i,sp_position:i,rating:8,goals:i===1?1:0,assists:0})),
   yashin_gks:[{sp_id:100,defending:3,rating:8}],
   advanced_source:[{spId:100,spPosition:0,status:{spRating:8,shoot:1,effectiveShoot:1,passTry:5,passSuccess:4,tackleTry:1,tackle:1,blockTry:1,block:1,goal:1}}]
  }]));
  async function add(phase,slot){
   const fid=await scalar("insert into v144_matches(season_id,phase,slot,home,away,home_score,away_score) values($1,$2,$3,'A','B',1,1) returning id::int x",[sid,phase,slot]);
   await q(`insert into dfl_sync_private.links(season_id,fixture_id,match_id,version_at,played_at,source,previously_excluded)
     select season_id,id,'sample-'||id,updated_at,now(),$2,false from v144_matches where id=$1`,[fid,{player_a:'A',player_b:'B',score_a:1,score_b:1,match_stats:sides}]);
  }
  for(let i=1;i<=6;i++){
   await add('regular',String(i));
   if(mask===15&&i===5)assert.equal((await awards(sid)).awards.yashin.players.length,0);
   if(mask===0){
    for(const [metric,n] of Object.entries({shot_accuracy:5,goal_conversion:5,pass_accuracy:5,tackle_accuracy:5,block_accuracy:3})){
      const page=await stats(sid,metric);
      assert.deepEqual(page.rows.map(r=>r.place),i<n?[]:[1,1]);
    }
   }
  }
  let games=6;
  for(const phase of ['ucl','uel','supercup'])if(rules[phase]){
   for(const slot of phase==='supercup'?['final']:['sf1','final']){await add(phase,slot);games++;}
  }
  const {awards:out}=await awards(sid);
  assert.deepEqual(Object.keys(out).sort(),keys.filter(k=>rules[k]).sort());
  assert.equal((await stats(sid)).rows[0].games,games);
  if(out.goals)assert.deepEqual(out.goals.map(p=>[p.rank,p.goals]),[[1,games],[1,games]]);
  if(out.yashin)assert.deepEqual(out.yashin.players.map(p=>[p.place,p.games]),[[1,6],[1,6]]);
  if(out.ballon)assert.equal(out.ballon.length,10);
  if(out.bestxi)assert.ok(out.bestxi.players.every(p=>p.games===games)&&out.bestxi.players.length);
 }
 const before=await stats(10);
 await q(`update dfl_sync_private.links set source=jsonb_set(source,'{match_stats,a,yashin_gks}','[{},{}]')
   where season_id=25 and fixture_id=(select id from v144_matches where season_id=25 and phase='regular' and slot='1');
   update dfl_sync_private.links set source=source #- '{match_stats,a,yashin_gks}' #- '{match_stats,a,advanced_source,0,status,shoot}'
   where season_id=25 and fixture_id=(select id from v144_matches where season_id=25 and phase='regular' and slot='2');
   insert into v144_matches(season_id,phase,slot,home,away,home_score,away_score) values(25,'regular','7','A','B',9,0)`);
 const missing=await awards(25);
 assert.equal(missing.unlinked,1);
 assert.deepEqual(missing.awards.yashin.coverage,{eligible:10,multiple_gk:1,missing_gk_data:1,unlinked:2});
 assert.deepEqual(missing.awards.yashin.players.map(p=>p.owner),['B']);
 assert.equal(missing.awards.yashin.unqualified[0].games,4);
 assert.equal((await stats(25)).rows[0].shots,null);
 assert.deepEqual(await stats(10),before);
 console.log('PASS 16 policies, tied ranks, cup inclusion, GK threshold, all five rate minimums, stats when disabled');
 }finally{await q('rollback');}
}
