import {installStats} from './check-stats.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const ui=vm.runInNewContext(readFileSync('competition.js','utf8')+';DFLCompetition');
const sizes=[0,2,4,8,16,32],cases=[];
for(const ucl of sizes)for(const uel of sizes)if(ucl+uel<=32){
 cases.push([ucl,uel,false]);
 if(ucl&&uel)cases.push([ucl,uel,true]);
}
export async function checkCups(db,call){
 const read=async sql=>{
   await db.exec('reset role');
   const data=(await db.query(sql)).rows;
   await db.exec('set role authenticated');
   return data;
 };
 const model=async()=>ui.model((await read('select dfl_competition(5) as x'))[0].x,5);
 const deny=async(fn,error)=>{
   await db.exec('savepoint negative');
   await assert.rejects(fn(),error);
   await db.exec('rollback to negative');
 };
 // PGlite projects synthetic verified sources from these actual P04 draws.
 // The separate native suite exercises real P05 link validation and invalidation.
 await db.exec(`reset role; create schema dfl_awards_private;create schema dfl_sync_private;
 create table dfl_sync_private.links(season_id integer);create view dfl_sync_private.verified as
 select m.*,id fixture_id,id::text match_id,updated_at played_at,case when current_setting('qa.mode',true)='review' then '{}'::jsonb else jsonb_build_object(
   'a','{"players":[{"sp_id":1,"sp_position":0,"goals":2,"rating":8}],"yashin_gks":[{"sp_id":1,"rating":8,"defending":2}],"advanced_source":[{"spId":1,"spPosition":0,"status":{"shoot":3}}]}'::jsonb,
   'b','{"players":[{"sp_id":1,"sp_position":0,"goals":1,"rating":8}],"yashin_gks":[{"sp_id":1,"rating":8,"defending":2}],"advanced_source":[{"spId":1,"spPosition":0,"status":{"shoot":2}}]}'::jsonb
 ) end match_stats from v144_matches m where season_id=5 and home_score is not null
 and current_setting('qa.mode',true) is distinct from 'missing';`);
 await installStats(sql=>db.exec(sql));
 await db.exec(readFileSync('review/settlement.sql','utf8'));
 const original=await read('select * from v144_archives where season_id=4');
 for(const [ucl,uel,supercup] of cases){
   await db.exec('begin');
   const participants=Array.from({length:Math.max(8,ucl+uel)},(_,i)=>'P'+String(i+1).padStart(2,'0'));
   const rules={ucl,uel,supercup,goals:true,yashin:true,ballon:true,bestxi:true};
   const form={name:'Season 5',participants,rules};
   const total=Math.max(ucl-1,0)+Math.max(uel-1,0)+Number(supercup);
   await call('unlock',1);
   await call('save',2,form);
   await call('fixtures',3,form);
   await call('prepare',4);
   await call('start',0,{stage:'upcoming'});
   await deny(()=>call(total?'advance':'complete',1,{stage:'active'}),/REGULAR_MATCHES_UNFINISHED/);
   // Input seeding only: regular score writes are exercised separately by P01/P02.
   await db.exec("reset role;update v144_matches set home_score=2,away_score=1 where season_id=5 and phase='regular';set role authenticated");
   const preview=await model();
   assert.equal(preview.hasCup,total>0);
   assert.equal(Object.values(preview.counts).reduce((x,y)=>x+y,0),total);
   assert.equal(preview.rows.filter(r=>r.zone==='ucl').length,ucl);
   assert.equal(preview.rows.filter(r=>r.zone==='uel').length,uel);
   const entrants=Array.from(preview.cups).flatMap(g=>[g.home,g.away]);
   assert.deepEqual(entrants.sort(),participants.slice(0,ucl+uel));
   const path=games=>Array.from(games,g=>[g.phase,g.slot,g.home,g.away]);
   let n=0,revision=1,stage='active',last=[];
   if(!total)await deny(()=>call('advance',revision,{stage}),/CUPS_DISABLED/);
   while(n<total){
     await call('advance',revision,{stage});revision++;stage='playoffs';
     const games=(await model()).cups;
     if(!n)assert.deepEqual(path(games),path(preview.cups));
     assert.deepEqual(path(games.slice(0,n)),last);
     assert.ok(games.length>n&&games.length<=total);
     if(!n&&ucl&&uel){
       // Inject an impossible duplicate qualifier inside a savepoint. No public write path.
       await db.exec('savepoint corrupt_draw;reset role');
       const opponent=games.find(g=>g.phase==='uel');
       await db.query('update v144_matches set home=$1 where id=$2',[participants[0],opponent.id]);
       await db.exec('set role authenticated');
       await assert.rejects(call('advance',revision,{stage}),/BRACKET_MISMATCH/);
       await db.exec('rollback to corrupt_draw');
     }
     if(!n){
       await deny(()=>call('complete',revision,{stage}),/CUP_MATCHES_UNFINISHED/);
       await deny(()=>call('advance',revision,{stage}),/NO_CUP_ADVANCEMENT/);
     }
     for(const game of games.slice(n)){
       if(game.phase==='supercup')assert.deepEqual([game.home,game.away],[participants[0],participants[ucl]]);
       await call('score',revision,{stage,fixture:game.id,updated_at:game.updated_at,home_score:2,away_score:1});
     }
     n=games.length;last=path(games);
   }
   const finals=(await model()).cups.filter(g=>g.slot==='final');
   for(const [phase,winner] of [['ucl',ucl?participants[0]:null],['uel',uel?participants[ucl]:null],['supercup',supercup?participants[0]:null]]){
     const final=finals.find(g=>g.phase===phase);
     assert.equal(final?.home??null,winner);
     if(final)assert.ok(final.home_score>final.away_score);
   }
   if(!ucl&&!uel){
     for(const mode of ['missing','review']){
       await db.exec('savepoint review_case;set local qa.mode='+mode);
       await call('complete',revision,{stage});
       const report=(await read("select dfl_season_awards(5) x"))[0].x;
       assert.equal(report.settlement,'pending');
       assert.equal(report.unlinked,mode==='missing'?28:0);
       assert.ok(report.held.includes('yashin'));
       assert.equal(report.awards.yashin.review.length,56);
       assert.ok(!report.held.includes('goals'));assert.equal(report.held.length,3);assert.equal(report.awards.goals[0].goals,14);
       const frozen=(await read('select dfl_honours() x'))[0].x.find(x=>x.season===5);
       assert.deepEqual(Object.keys(frozen.awards),['goals']);
       assert.deepEqual(frozen.awards.goals,report.awards.goals.filter(row=>row.rank===1));
       await db.exec('rollback to review_case');
     }
     await db.exec("reset role;alter table dfl_stats_private.finals add constraint qa_fault check(false);set role authenticated");
     await deny(()=>call('complete',revision,{stage}),/qa_fault/);
     assert.equal((await read('select * from v144_archives where season_id=5')).length,0);
     assert.equal((await read('select * from dfl_stats_private.final_rows where season_id=5')).length,0);
     await db.exec("reset role;alter table dfl_stats_private.finals drop constraint qa_fault;set role authenticated");
   }
   await call('complete',revision,{stage});
   const archive=(await read('select snapshot from v144_archives where season_id=5'))[0].snapshot;
   const data=(await read("select dfl_season_awards(5) x,dfl_season_stats(5,'P01') squad"))[0];
   const expected=participants.length-1+Math.log2(ucl||uel||1)+Number(supercup);
   assert.equal(data.x.unlinked,0);
   assert.equal(data.x.settlement,'final');assert.equal(data.x.standings[0],'P01');assert.equal(data.x.awards.yashin.winners.length,data.x.awards.yashin.players.filter(p=>p.place===1).length);
   await db.exec('reset role');await deny(()=>db.exec('delete from v144_matches where season_id=5'),/SEALED_RECORD/);await db.exec('set role authenticated');
   assert.equal(data.x.awards.goals.reduce((sum,p)=>sum+p.goals,0),3*archive.matches.length);
   assert.ok(data.x.awards.yashin.players.every(p=>p.games===participants.length-1));
   assert.equal(data.x.awards.yashin.players.length,participants.length);
   assert.equal(data.x.awards.ballon.find(p=>p.owner==='P01').count,expected);
   assert.equal(data.x.awards.bestxi.players[0].games,participants.length-1+Math.log2(Math.max(ucl,uel,1))+Number(supercup));
   assert.equal(data.squad.career.place,1);assert.equal(data.squad.career.pending,false);
   assert.equal(data.squad.rows[0].games,expected);
   assert.deepEqual(archive.rules,rules);
   assert.equal(archive.matches.length,total+participants.length*(participants.length-1)/2);
   assert.deepEqual((await call()).previous_rules,rules);
   await call('save',null,{...form,name:'Season 6'},6);
   await call('fixtures',0,form,6);
   await call('prepare',1,{},6);
   await call('start',0,{stage:'upcoming'},6);
   assert.equal((await call()).current.season_id,6);
   assert.deepEqual(await read('select * from v144_archives where season_id=4'),original);
   await db.exec('rollback');
   console.log('PASS cups UCL/UEL/SC',ucl,uel,supercup,'games',total,'S6 active');
 }
}
