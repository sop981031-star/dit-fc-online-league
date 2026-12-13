import {checkCups} from './check-cups.mjs';
import {checkRules} from './check-rules.mjs';
// Only in-memory PGlite. Pass a reviewed v144_season_action definition as argv[2].
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {readFileSync as read} from 'node:fs';
import vm from 'node:vm';
const plan=vm.runInNewContext(read('operations.js','utf8')+';dflSeasonPairs');
const db=new PGlite();
import {setup,gateway} from './season-test-setup.mjs';
await db.exec(setup);
await db.exec(read(process.argv[2],'utf8'));
await db.exec(gateway);
await db.exec(read('review/season-operations.sql','utf8'));
const call=async (a='read',r=null,f={},id=5)=>(await db.query('select dfl_operations($1,$2,$3,$4) as x',[a,id,r,JSON.stringify(f)])).rows[0].x;
await db.exec('set role anon');
await assert.rejects(call(),/permission denied/);
await db.exec('set role authenticated');
await assert.rejects(call(),/ADMIN_REQUIRED/);
await db.exec('reset role; insert into league_admins select auth.uid();set role authenticated');
const participants=Array.from('ABCDEFGH'),form={name:'S5',participants};
await assert.rejects(call('save',null,{...form,participants:participants.slice(1)}),/INVALID_ROSTER/);
const names=n=>Array.from({length:n},(_,i)=>'선수'+(i+1));
for(const bad of [names(33),[...names(7),' '],[...names(7),' 선수1 '],[...names(7),null],[...names(7),123]]){
 await assert.rejects(call('save',null,{...form,participants:bad}),/INVALID_ROSTER/);
}
for(const [n,count] of [[8,28],[9,36],[12,66],[32,496]]){
 await db.exec('begin');
 const roster=names(n),draft={name:'시즌 5',participants:roster};
 await call('save',null,draft);
 await call('fixtures',0,draft);
 const games=(await call()).next.matches;
 assert.equal(games.length,count);
 assert.deepEqual(games,JSON.parse(JSON.stringify(plan(roster))));
 const keys=new Set();
 for(const {a,b,sa,sb,...rest} of games){
   assert.ok(a!==b&&roster.includes(a)&&roster.includes(b));
   assert.equal(sa,null);assert.equal(sb,null);assert.deepEqual(rest,{});
   keys.add(JSON.stringify([a,b].sort()));
 }
 assert.equal(keys.size,count);
 for(const p of roster)assert.equal(games.filter(m=>m.a===p||m.b===p).length,n-1);
 await db.exec('rollback');
 console.log('PASS preview and stored pairs',n,count,n-1);
}
await call('save',null,form);
await assert.rejects(call('save',null,form),/STALE_DRAFT/);
await call('fixtures',0,form);
assert.deepEqual((await call()).next.matches,JSON.parse(JSON.stringify(plan(participants))));
await assert.rejects(call('prepare',1),/NOT_READY/);
// The P01 bypass must be rejected, even for an authenticated admin.
for(const action of ['prepare','start','score','advance','complete']){
 await assert.rejects(db.query('select v144_season_action($1,5,$2)',[action,JSON.stringify({season_name:'S5',participants,matches:plan(participants)})]),/SEASON_GATEWAY_REQUIRED/);
}
await db.exec("reset role;update v144_seasons set status='completed',completed_at=now() where season_id=4;set role authenticated");
await assert.rejects(call('prepare',1),/ARCHIVE_REQUIRED/);
// Populate a synthetic completed S4 for the archive gate. Native test uses actual S4 complete.
await db.exec(`reset role;
 insert into v144_matches(season_id,phase,slot,home,away,home_score,away_score)
 select 4,'regular',row_number() over()::text,chr(i),chr(j),1,0
 from generate_series(65,72) i cross join generate_series(65,72) j where i<j;
 insert into v144_matches(season_id,phase,slot,home,away,home_score,away_score)
 select 4,'ucl',i::text,'A','B',1,0 from generate_series(1,7) i;
 insert into v144_archives select 4,jsonb_build_object('season_id',4,'completed_at',now(),
 'participants',to_jsonb(array['A','B','C','D','E','F','G','H']),
 'matches',jsonb_agg(jsonb_build_object('a',home,'b',away,'sa',home_score,'sb',away_score,'phase',phase,'slot',slot) order by id))
 from v144_matches where season_id=4;set role authenticated`);
await checkRules(db,call,form);
await checkCups(db,call);
// Exercise the real prepare/start functions on all sizes, reverting each isolated scenario.
for(const [n,count] of [[8,28],[9,36],[12,66],[32,496]]){
 await db.exec('begin');
 const draft={name:'S5',participants:names(n)};
 await call('unlock',1);
 await call('save',2,draft);
 await call('fixtures',3,draft);
 await call('prepare',4);
 await call('start',0,{stage:'upcoming'});
 const games=async()=>{await db.exec("reset role");const records=(await db.query("select id,updated_at::text,home,away,home_score,away_score from v144_matches where season_id=5 and phase='regular' order by id")).rows;await db.exec("set role authenticated");return records;};
 const pending=(rows,p)=>rows.filter(m=>(m.home===p||m.away===p)&&(m.home_score===null||m.away_score===null)).length;
 let rows=await games();
 assert.equal(rows.length,count);
 assert.deepEqual(rows.map(m=>[m.home,m.away]),JSON.parse(JSON.stringify(plan(draft.participants).map(m=>[m.a,m.b]))));
 for(const p of draft.participants)assert.equal(pending(rows,p),n-1);
 const game=rows.at(-1);
 await call('score',1,{stage:'active',fixture:game.id,updated_at:game.updated_at,home_score:0,away_score:0});
 rows=await games();
 for(const p of draft.participants)assert.equal(pending(rows,p),n-1-Number([game.home,game.away].includes(p)));
 await db.exec('rollback');
 console.log('PASS official unordered play and remaining',n,count);
}
for(const malformed of ["matches - 1","jsonb_set(matches,'{1}',matches->0)"]){
 await db.exec("reset role;update dfl_season_private.draft set matches="+malformed+";set role authenticated");
 await assert.rejects(call('prepare',1),/INVALID_FIXTURES/);
 await db.exec("reset role;update dfl_season_private.draft set matches=dfl_season_private.pairs(participants);set role authenticated");
}
await call('prepare',1);
await assert.rejects(call('unlock',1),/STALE_DRAFT/);
await db.exec("reset role;alter table v144_archives disable trigger archive_guard;update v144_archives set snapshot=snapshot-'matches' where season_id=4;set role authenticated");
await assert.rejects(call('start',0,{stage:'upcoming'}),/ARCHIVE_MISMATCH/);
await db.exec(`reset role;update v144_archives set snapshot=snapshot||jsonb_build_object('matches',
 (select jsonb_agg(jsonb_build_object('a',home,'b',away,'sa',home_score,'sb',away_score,'phase',phase,'slot',slot) order by id)
 from v144_matches where season_id=4)) where season_id=4;alter table v144_archives enable trigger archive_guard;set role authenticated`);
await call('start',0,{stage:'upcoming'});
await assert.rejects(call('advance',0,{stage:'active'}),/STALE_SEASON/);
await assert.rejects(call('score',1,{stage:'active'}),/INVALID_SCORE/);
for(const n of [28,4,2,1]){
 const {status:stage,revision:r}=(await call()).current;
 await db.exec('reset role');
 const games=(await db.query('select id as fixture,updated_at::text from v144_matches where season_id=5 and home_score is null')).rows;
 await db.exec('set role authenticated');
 assert.equal(games.length,n);
 for(const game of games){
  const score=()=>call('score',r,{stage,...game,home_score:1,away_score:0});
  await score();await assert.rejects(score(),/STALE_FIXTURE/);
 }
 await call(n===1?'complete':'advance',r,{stage});
}
assert.equal((await call()).next.season_id,6);
await assert.rejects(call('complete',2,{stage:'playoffs'}),/STALE_SEASON/);
await db.exec('reset role');
assert.equal((await db.query('select snapshot from v144_archives where season_id=5')).rows[0].snapshot.matches.length,35);
await db.close();
console.log('PASS isolated S4 + draft, S5 28+4+2+1, archive and S6');
