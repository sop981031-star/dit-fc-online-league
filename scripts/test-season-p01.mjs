// Only in-memory PGlite. Pass a reviewed v144_season_action definition as argv[2].
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {readFileSync as read} from 'node:fs';
import vm from 'node:vm';
const html=read('index.html','utf8');
const plan=vm.runInNewContext('('+html.slice(html.indexOf('function calculate(names)'),html.indexOf('window.dflPlanFixtures=')).trim()+')');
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
await call('save',null,form);
await assert.rejects(call('save',null,form),/STALE_DRAFT/);
await call('fixtures',0,form);
assert.deepEqual((await call()).next.matches,JSON.parse(JSON.stringify(plan(participants))));
await assert.rejects(call('prepare',1),/NOT_READY/);
// The P01 bypass must be rejected, even for an authenticated admin.
for(const action of ['prepare','start','score','advance','complete']){
 await assert.rejects(db.query('select v144_season_action($1,5,$2)',[action,JSON.stringify({season_name:'S5',participants,matches:plan(participants)})]),/SEASON_GATEWAY_REQUIRED/);
}
await db.exec("reset role;update v144_seasons set status='completed' where season_id=4;set role authenticated");
await call('prepare',1);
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
