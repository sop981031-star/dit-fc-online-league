import vm from 'node:vm';
// Local disposable cluster only. Loopback only, random per-run credentials.
import {randomBytes,randomInt} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {Client} from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {setup,gateway} from './season-test-setup.mjs';
const sql=readFileSync('review/season-operations.sql','utf8');
const original=readFileSync(process.argv[2],'utf8');
const bin=resolve(process.argv[3]||'node_modules/@embedded-postgres/linux-x64/native/bin');
const root=mkdtempSync('/tmp/dfl-p02-'),dir=root+'/data';
const run=(name,...args)=>execFileSync(bin+'/'+name,['-D',dir,...args],{stdio:'pipe'});
const password=randomBytes(32).toString('hex'),port=randomInt(20000,49000);
writeFileSync(root+'/pw',password,{mode:0o600});
let started=false;
const clients=[];
async function connect(){
 const c=new Client({host:"127.0.0.1",password,user:'postgres',database:'postgres',port,ssl:false});
 await c.connect();clients.push(c);
 await c.query("set statement_timeout='8s';set request.uid='00000000-0000-4000-8000-000000000001'");
 return c;
}
const value=async(c,q)=>(await c.query(q)).rows[0].x;
try{
 run('initdb','-U','postgres','-A','scram-sha-256','--pwfile='+root+'/pw','--no-locale','-E','UTF8');
 run('pg_ctl','-l',root+'/log','-o',"-c listen_addresses=127.0.0.1 -c unix_socket_directories='' -p "+port,'-w','start');
 started=true;
 const owner=await connect(),a=await connect(),b=await connect();
 const q=s=>owner.query(s);
 await q(setup);await q(original);await q(gateway);
 await q(`insert into league_admins select auth.uid();
 insert into v144_matches(season_id,phase,slot,home,away,home_score,away_score) values(4,'regular','0001','A','B',2,1);
 insert into v144_archives values(3,'{"historical":true}');
 grant insert,update,delete,truncate on v144_seasons,v144_matches,v144_archives to authenticated;
 insert into v144_seasons(season_id,status) values(5,'upcoming')`);
 await assert.rejects(q(sql),/AMBIGUOUS_SEASON/);
 await q('rollback');
 assert.equal(await value(owner,'select count(*)::int x from v144_seasons'),2);
 await q('delete from v144_seasons where season_id=5');
 // A late installation error must roll back the index and function move as well.
 await assert.rejects(q(sql.replace('commit;', "select 1/0;commit;")),/division by zero/);
 await q('rollback');
 assert.equal(await value(owner,"select to_regclass('public.dfl_single_open_season') is null x"),true);
 assert.equal(await value(owner,"select to_regnamespace('dfl_season_private') is null x"),true);
 const fingerprint=()=>value(owner,`select md5(row_to_json(s)::text||(select json_agg(m order by id)::text from v144_matches m where season_id=4)||(select snapshot::text from v144_archives where season_id=3)) x from v144_seasons s where season_id=4`);
 const baseline=await fingerprint();
 await q(sql);
 assert.equal(await fingerprint(),baseline);
 const start="select dfl_operations('start',5,0,'{\"stage\":\"upcoming\"}')";
 const legacy="select v144_season_action('start',5)";
 await a.query('set role anon');
 await assert.rejects(a.query(legacy),/permission denied/);
 await a.query("set role authenticated;set request.uid='00000000-0000-4000-8000-000000000002'");
 for(const stmt of [start,legacy,"select dfl_s4_manage_result(1,now(),'score',1,0)"])await assert.rejects(a.query(stmt),/ADMIN_REQUIRED/);
 await a.query("set request.uid='00000000-0000-4000-8000-000000000001'");
 await b.query('set role authenticated');
 for(const stmt of [legacy,"select v144_season_action('score',4)","select dfl_season_private.v144_season_action('start',5)","update v144_seasons set status='completed'","delete from v144_archives","truncate v144_matches","insert into v144_seasons(season_id,status) values(5,'active')"]){
  await assert.rejects(a.query(stmt),e=>e.code==='42501');
 }
 for(const status of ['upcoming','active','playoffs']){
  await assert.rejects(q("insert into v144_seasons(season_id,status) values(5,'"+status+"')"),e=>e.code==='23505');
 }
 console.log('PASS conflict preflight, grants, private/direct calls and DB uniqueness');
 // Exercise actual S4 management code without retaining edits.
 const stamp=await value(owner,"select updated_at::text x from v144_matches where id=1");
 await a.query('begin');
 const edit=await value(a,"select (dfl_s4_manage_result(1,'"+stamp+"','reset')->>'ok')::boolean x");
 assert.equal(edit,true);
 await a.query('rollback');
 await a.query('begin');
 await a.query("select dfl_s4_manage_result(1,$1,'score',3,1)",[stamp]);
 await assert.rejects(a.query("select dfl_s4_manage_result(1,$1,'reset')",[stamp]),/다른 운영진/);
 await a.query('rollback');
 assert.equal(await fingerprint(),baseline);
 // Force the second backend to wait on the first. No timing-only race assertions.
 async function contend(first,second,expected,rollback=false){
  await a.query('begin');await a.query(first);
  const pending=b.query(second).then(()=>null,e=>e);
  let blocked=false;
  for(let i=0;i<150&&!blocked;i++){
   blocked=await value(owner,'select '+a.processID+'=any(pg_blocking_pids('+b.processID+')) x');
   if(!blocked)await new Promise(r=>setTimeout(r,10));
  }
  await a.query(rollback?'rollback':'commit');
  const error=await pending;
  assert.ok(blocked,'second backend never waited');
  if(expected)assert.match(error?.message||'',expected);else assert.equal(error,null);
 }
 const save=`select dfl_operations('save',5,null,'{"name":"S5","participants":["A","B","C","D","E","F","G","H"]}')`;
 await contend(save,save,null,true);
 await assert.rejects(a.query(save),/STALE_DRAFT/);
 const op=(action,revision,participants)=>"select dfl_operations('"+action+"',5,"+revision+",'"+JSON.stringify({name:'S5',participants})+"')";
 const readDraft=c=>value(c,"select dfl_operations()->'next' x");
 const old=Array.from('ABCDEFGH'),changed=Array.from('ABCDEFGIJ');
 const reconnect=await connect();
 await reconnect.query('set role anon');
 await assert.rejects(readDraft(reconnect),/permission denied/);
 await reconnect.query("set role authenticated;set request.uid='00000000-0000-4000-8000-000000000009'");
 await assert.rejects(readDraft(reconnect),/ADMIN_REQUIRED/);
 await assert.rejects(reconnect.query('select * from dfl_season_private.draft'),/permission denied/);
 assert.equal(await value(owner,"select count(*)::int x from league_seasons_v127 where season_id=5"),0);
 await q("insert into league_admins values('00000000-0000-4000-8000-000000000002')");
 await b.query("set request.uid='00000000-0000-4000-8000-000000000002'");
 await reconnect.query("set request.uid='00000000-0000-4000-8000-000000000001'");
 assert.deepEqual((await readDraft(reconnect)).participants,old);
 await contend(op('save',0,changed),op('save',0,old),/STALE_DRAFT/);
 await assert.rejects(a.query(op('fixtures',1,old)),/ROSTER_CHANGED/);
 await contend(op('fixtures',1,changed),op('fixtures',1,changed),/STALE_DRAFT/);
 const locked=await readDraft(reconnect);
 assert.equal(locked.matches.length,36);
 assert.ok(locked.matches.every(m=>m.a!=='H'&&m.b!=='H'));
 await assert.rejects(a.query(op('save',2,old)),/FIXTURES_LOCKED/);
 await q(`create function fail_cancel() returns trigger language plpgsql as $$begin raise exception 'FAULT_CANCEL';end$$;
 create trigger fault after update on dfl_season_private.draft for each row execute function fail_cancel()`);
 await assert.rejects(a.query(op('unlock',2)),/FAULT_CANCEL/);
 assert.deepEqual(await readDraft(reconnect),locked);
 await q('drop trigger fault on dfl_season_private.draft');
 await contend(op('unlock',2),op('unlock',2),/STALE_DRAFT/);
 assert.deepEqual((await readDraft(reconnect)).matches,[]);
 await a.query(op('save',3,old));
 await a.query(op('fixtures',4,old));
 const rebuilt=await readDraft(reconnect);
 assert.equal(rebuilt.matches.length,28);
 assert.ok(rebuilt.matches.every(m=>old.includes(m.a)&&old.includes(m.b)));
 assert.equal(rebuilt.revision,5);
 console.log('PASS private draft, reconnect, edit/confirm/cancel races, fault rollback and replacement');
 const prepare="select dfl_operations('prepare',5,5)";
 await assert.rejects(a.query(prepare),/NOT_READY/);
 assert.equal(await fingerprint(),baseline);
 console.log('PASS concurrent draft, S4 result guard and unchanged S4 fingerprint');
 // Complete synthetic S4 through its existing public endpoint.
 await q(`insert into v144_matches(season_id,phase,slot,home,away,home_score,away_score)
 select 4,'regular',lpad((1+row_number() over(order by i,j))::text,4,'0'),chr(i),chr(j),2,1
 from generate_series(65,72) i cross join generate_series(65,72) j
 where i<j and (i,j)<>(65,66)`);
 for(const count of [4,2,1]){
  await a.query("select v144_season_action('advance',4)");
  const games=await q("select id,updated_at::text stamp from v144_matches where season_id=4 and home_score is null");
  assert.equal(games.rowCount,count);
  for(const game of games.rows)await a.query("select dfl_s4_manage_result($1,$2,'score',2,1)",[game.id,game.stamp]);
 }
 await q(`
 create function reject_completion() returns trigger language plpgsql as $$begin raise exception 'FAULT_AFTER_ARCHIVE';end$$;
 create trigger fault before update on v144_seasons for each row execute function reject_completion()`);
 const complete="select v144_season_action('complete',4)";
 await assert.rejects(a.query(complete),/FAULT_AFTER_ARCHIVE/);
 assert.equal(await value(owner,'select count(*)::int x from v144_archives where season_id=4'),0);
 assert.equal(await value(owner,'select status x from v144_seasons where season_id=4'),'playoffs');
 await q('drop trigger fault on v144_seasons');
 await contend(complete,complete,/CUPS_NOT_STARTED/);
 const frozen=()=>value(owner,"select md5(snapshot::text) x from v144_archives where season_id=4");
 const hash=await frozen();assert.ok(hash);
 assert.equal(await value(owner,"select jsonb_array_length(snapshot->'matches') x from v144_archives where season_id=4"),35);
 const finalS4=await fingerprint();
 await q(`create function reject_fixture() returns trigger language plpgsql as $$begin raise exception 'FAULT_FIXTURE';end$$;
 create trigger fault before insert on v144_matches for each row when (new.slot='0003') execute function reject_fixture()`);
 await assert.rejects(a.query(prepare),/FAULT_FIXTURE/);
 assert.equal(await value(owner,"select count(*)::int x from v144_matches where season_id=5"),0);
 assert.equal(await value(owner,"select count(*)::int x from v144_seasons where season_id=5"),0);
 await q('drop trigger fault on v144_matches');
 assert.deepEqual(await readDraft(reconnect),rebuilt);
 await assert.rejects(a.query("select v144_season_action('prepare',5)"),/SEASON_GATEWAY_REQUIRED/);
 await contend(prepare,prepare,/STALE_DRAFT|NOT_READY|DRAFT_REQUIRED/);
 await contend(start,start,/STALE_SEASON/);
 assert.equal(await value(owner,"select count(*)::int x from v144_matches where season_id=5"),28);
 assert.equal(await value(owner,"select count(*)::int x from v144_seasons where status='active' and season_id=5"),1);
 await assert.rejects(a.query("select v144_season_action('start',4)"),/NOT_UPCOMING/);
 await assert.rejects(a.query("select dfl_s4_manage_result(1,$1,'score',9,0)",[stamp]),/현재 시즌 단계/);
 assert.equal(await value(owner,"select revision::int x from v144_seasons where season_id=5"),1);
 await assert.rejects(a.query(start),/STALE_SEASON/);
 assert.equal(await frozen(),hash);
 console.log('PASS S4 archive rollback, duplicate completion/prepare, fixture rollback, waiting draft after rollback, concurrent starts');
 // Public reads use their own season ID. Operations never accept a public selection.
 await q('grant select on v144_matches,v144_seasons to anon');
 await reconnect.query('set role anon');
 const snapshot=id=>value(reconnect,'select dfl_competition('+id+') x');
 assert.equal((await snapshot(4)).season.status,'completed');
 assert.equal((await snapshot('null')).season.season_id,5);
 assert.equal((await snapshot(6)).season,null);
 assert.equal((await value(a,"select dfl_operations() x")).current.season_id,5);
 await assert.rejects(a.query("select dfl_operations('advance',4,1,'{\"stage\":\"active\"}')"),/INVALID_TARGET/);
 const stage=(r,action='advance')=>"select dfl_operations('"+action+"',5,"+r+",'"+JSON.stringify({stage:r===1?'active':'playoffs'})+"')";
 const score=(m,r,h=1,v=0)=>"select dfl_operations('score',5,"+r+",'"+JSON.stringify({
   stage:r===1?'active':'playoffs',fixture:m.id,updated_at:m.updated_at,home_score:h,away_score:v})+"')";
 const qa=process.env.DFL_FULL_QA==='1'?await (await import('./check-p08.mjs')).fullSeason(owner,reconnect,connect):null;
 const regular=(await snapshot(5)).matches;
 const publicModel=vm.runInNewContext(readFileSync('competition.js','utf8')+';DFLCompetition');
 const preview=async()=>publicModel.model(await snapshot(5),5);
 assert.equal((await preview()).played,0);
 await assert.rejects(a.query(stage(1)),/REGULAR_MATCHES_UNFINISHED/);
 // Every away side wins: H G F E D C B A. Seed order must follow the final standings.
 for(const game of regular.slice(1))await a.query(score(game,1,0,1));
 await assert.rejects(a.query(stage(1)),/REGULAR_MATCHES_UNFINISHED/);
 await contend(score(regular[0],1,0,1),score(regular[0],1,0,1),/STALE_FIXTURE/);
 const finalTable=await preview();
 assert.equal(finalTable.rows.map(x=>x.name).join(''),'HGFEDCBA');
 const pairs=games=>Array.from(games,m=>[m.phase,m.slot,m.home,m.away].join('/'));
 const semis=['ucl/sf1/H/E','ucl/sf2/G/F','uel/sf1/D/A','uel/sf2/C/B'];
 assert.deepEqual(pairs(finalTable.cups),semis);
 await contend(stage(1),stage(1),/STALE_SEASON/);
 assert.equal((await preview()).preview,false);
 const cups=async()=>(await snapshot(5)).matches.filter(m=>m.phase!=='regular');
 const sf=await cups();
 assert.deepEqual(pairs(sf),semis);
 await assert.rejects(a.query(stage(2)),/NO_CUP_ADVANCEMENT/);
 await assert.rejects(a.query(stage(2,'complete')),/CUP_MATCHES_UNFINISHED/);
 await assert.rejects(a.query(score(sf[0],2,1,1)),/CUP_MATCH_REQUIRES_WINNER/);
 await assert.rejects(a.query(score(regular[0],2)),/STALE_FIXTURE/);
 await a.query(score(sf[0],2,0,1));
 await assert.rejects(a.query(stage(2)),/NO_CUP_ADVANCEMENT/);
 await a.query(score(sf[1],2));
 await contend(stage(2),stage(2),/STALE_SEASON/);
 assert.deepEqual(pairs(await cups()),[...semis,'ucl/final/E/G']);
 await a.query(score(sf[2],3));await a.query(score(sf[3],3,0,1));
 await contend(stage(3),stage(3),/STALE_SEASON/);
 const finals=await cups();
 assert.deepEqual(pairs(finals),[...semis,'ucl/final/E/G','uel/final/D/B']);
 await a.query(score(finals[4],4,0,2));
 await assert.rejects(a.query(stage(4)),/NO_CUP_ADVANCEMENT/);
 await a.query(score(finals[5],4,3,1));
 await contend(stage(4),stage(4),/STALE_SEASON/);
 const all=await cups();
 assert.deepEqual(pairs(all),[...pairs(finals),'supercup/final/G/D']);
 await assert.rejects(a.query(stage(5)),/NO_CUP_ADVANCEMENT/);
 await a.query(score(all[6],5,2,0));
 await qa?.sync();
 await q('create trigger fail_end before update on v144_seasons for each row execute function reject_completion()');
 await assert.rejects(a.query(stage(5,'complete')),/FAULT_AFTER_ARCHIVE/);
 assert.equal(await value(owner,'select count(*)::int x from v144_archives where season_id=5'),0);
 assert.equal((await snapshot(5)).season.status,'playoffs');
 await q('drop trigger fail_end on v144_seasons');
 await q(`create function corrupt_snapshot() returns trigger language plpgsql as $$begin new.snapshot:=new.snapshot-'matches';return new;end$$;
 create trigger fail_archive before insert on v144_archives for each row execute function corrupt_snapshot()`);
 await assert.rejects(a.query(stage(5,'complete')),/ARCHIVE_MISMATCH/);
 assert.equal(await value(owner,'select count(*)::int x from v144_archives where season_id=5'),0);
 assert.equal((await snapshot(5)).season.status,'playoffs');
 await q('drop trigger fail_archive on v144_archives');
 await contend(stage(5,'complete'),stage(5,'complete'),/STALE_SEASON/);
 assert.equal((await snapshot('null')).season.status,'completed');
 assert.equal((await preview()).current,null);
 assert.equal(await value(owner,"select jsonb_array_length(snapshot->'matches') x from v144_archives where season_id=5"),35);
 assert.equal(await frozen(),hash);
 assert.equal(await fingerprint(),finalS4);
 console.log('PASS public selection, projected and fixed seeds, independent finals, supercup, duplicate stages and archive rollback');
 await qa?.sealed();
 await qa?.load();
 // Repeat transition without changing any application season constant.
 await a.query('begin');
 await a.query(save.replace("'save',5,", "'save',6,").replace('S5','S6'));
 await a.query(op('fixtures',0,old).replace("'fixtures',5,", "'fixtures',6,"));
 await a.query("select dfl_operations('prepare',6,1)");
 await a.query(start.replace("'start',5,", "'start',6,"));
 assert.equal((await value(a,'select dfl_operations() x')).current.season_id,6);
 assert.equal((await value(a,'select dfl_operations() x')).next.season_id,7);
 await qa?.verify(a);
 await a.query('rollback');
 console.log('PASS S5 archive -> S6 active -> S7 draft target');
 // Two privileged writes bypass RPC locks and compete directly on the unique index.

 await a.query('reset role');await b.query('reset role');
 const insert=id=>"insert into v144_seasons(season_id,status) values("+id+",'active')";
 await contend(insert(6),insert(7),/dfl_single_open_season/);
 assert.equal(await value(owner,"select count(*)::int x from v144_seasons where status<>'completed'"),1);
 assert.equal(await frozen(),hash);
 assert.equal(await fingerprint(),finalS4);
 console.log('PASS competing season IDs at unique index, S4 archive unchanged');
 if(!qa)await (await import("./check-official.mjs")).checkOfficial(owner,a,b,connect);
 assert.equal(await fingerprint(),finalS4);assert.equal(await frozen(),hash);
} catch(e){if(e.stderr)console.error(String(e.stderr),readFileSync(root+'/log','utf8'));throw e;}
finally{
 await Promise.allSettled(clients.map(c=>c.end()));
 if(started)run('pg_ctl','-m','immediate','-w','stop');
 rmSync(root,{recursive:true,force:true});
}
