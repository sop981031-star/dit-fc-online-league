// Local disposable cluster only. Loopback only, random per-run credentials.
import {randomBytes,randomInt} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {Client} from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const bin=resolve(process.argv[3]||'node_modules/@embedded-postgres/linux-x64/native/bin');
const root=mkdtempSync('/tmp/dfl-extra-'),dir=root+'/data';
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
 const q=(sql,args)=>owner.query(sql,args);
 const one=async(sql,args)=>(await q(sql,args)).rows[0].x;
 const migration=(name)=>readFileSync('supabase/migrations/'+name+'.sql','utf8');
 await q(`create role anon;create role authenticated;create role service_role;create schema auth;
 create function auth.uid() returns uuid language sql as $$select current_setting('request.uid')::uuid$$;
 create table league_admins(user_id uuid);insert into league_admins select auth.uid();
 create table v144_seasons(season_id int primary key,status text,started_at timestamptz);
 create table v144_archives(season_id int primary key);
 create table v144_matches(id bigint primary key,season_id int,phase text,slot text,home text,away text,home_score int,away_score int);
 create table league_season_states_v127(season_id int,payload jsonb);
 create table league_nexon_accounts_v1290(player_name text primary key,nickname text,ouid text);
 create table league_nexon_fixture_links_v1296(season_id int,fixture_num int,match_id text unique,match_date timestamptz,player_a text,player_b text,score_a int,score_b int,match_stats jsonb,verified_by uuid);
 create table league_preseason_matches_v1298(match_id text primary key,match_date timestamptz,match_type int,player_a text,player_b text,score_a int,score_b int,match_stats jsonb,source text,verified_by uuid,excluded_official boolean default false);
 insert into v144_seasons values(4,'active','2026-12-01Z');
 insert into league_nexon_accounts_v1290 values('강석규','나는강석규입니다','main'),('B','B','other'),('C','C','third');
 insert into v144_matches values(1,4,'regular','0001','강석규','B',2,1),(2,4,'ucl','final','강석규','B',2,1);`);
 const primary=()=>one("select jsonb_agg(t order by player_name) x from league_nexon_accounts_v1290 t");
 const baseline=await primary();
 await q(migration('20261204010000_s4_ballon_records'));
 await q(migration('20261204_v15_best_xi'));
 await q(migration('20261205000100_s4_official_detail_and_player_totals'));
 await q(migration('20261205000300_s4_result_management').split('-- Serialize cross-store claims of the same Nexon match.')[1]);
 const smart=migration('20261208000100_smart_match_sync');
 await q(smart.split('-- The scheduled job')[0]+smart.slice(smart.indexOf('create function public.dfl_official_reserved_ids')));
 await q("alter table dfl_awards_private.s4_sync_jobs add column retry_started_at timestamptz,add column last_requested_at timestamptz,add column resume_due_at timestamptz,add column last_scan_at timestamptz,add column last_scan_failed boolean default false");
 for(const x of ['20261209000500_smart_match_sync_v2_continuation','20261209000100_s4_yashin','20261209000600_s4_yashin_raw_backfill','20261209000800_s4_match_timeline','20261210151514_s4_advanced_stats'])await q(migration(x));
 await q(readFileSync('review/multi-account.sql','utf8'));
 await a.query('set role authenticated');
 await assert.rejects(a.query("select dfl_extra_coach(auth.uid(),'list')"),/permission denied/);
 await assert.rejects(q("select dfl_extra_coach(null,'list')"),/ADMIN_REQUIRED/);
 await a.query('reset role');
 const manage=(action,ouid='extra',player='강석규',id=null,c=owner)=>c.query("select dfl_extra_coach(auth.uid(),$1,$2,'머빡이강석규',$3,$4) x",[action,player,ouid,id]);
 await manage('verify');
 assert.equal((await manage('list')).rows[0].x.extra.length,0);
 await assert.rejects(manage('add','other'),/OUID_RESERVED/);
 const race=await Promise.allSettled([manage('add','race','B',null,a),manage('add','race','C',null,b)]);
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 await manage('disable',null,null,(await manage('list')).rows[0].x.extra[0].id);
 await manage('add');
 await assert.rejects(manage('add','extra','B'),/OUID_RESERVED/);
 await assert.rejects(q("update league_nexon_accounts_v1290 set ouid='extra' where player_name='B'"),/OUID_RESERVED/);
 const extraId=async()=>(await manage('list')).rows[0].x.extra.find(x=>x.active).id;
 const queue=id=>q("insert into dfl_awards_private.s4_sync_jobs(fixture_id,registered_at,due_at) values($1,now(),now())",[id]);
 const claim=()=>one('select dfl_s4_claim_sync() x');
 const finish=(j,r)=>one('select dfl_s4_finish_sync($1,$2,$3,$4) x',[j.fixture_id,j.lease,JSON.stringify(r.candidates),JSON.stringify(r.scans)]);
 const {scanOfficial}=await import('../supabase/functions/nexon-friendly-sync/official.mjs');
 const side=(ouid,goals)=>({ouid,goals,matchDetail:{matchEndType:0}});
 const scan=async(j,ids,fail=false)=>{
  const calls=[];
  const r=await scanOfficial(j,async path=>{
   const params=new URL(path,'https://mock.invalid').searchParams;
   const id=params.get('matchid');
   if(!id){
    const account=params.get('ouid');
    if(fail&&account==='main')throw Error('offline');
    return ids.filter(x=>account==='other'||x.startsWith(account));
   }
   calls.push(id);
   return {matchId:id,matchType:40,matchDate:'2026-12-11T10:00:00Z',matchInfo:[side('other',1),side(id.split('-')[0],2)]};
  },s=>new Date(s).toISOString(),p=>{
    const sp_id=p.ouid==='extra'?88:99;
    return {goals:p.goals,players:[{sp_id,sp_position:0,rating:8,goals:p.goals,assists:0}],
      advanced_source:[{spId:sp_id,spPosition:0,status:{goal:p.goals,spRating:8,shoot:4}}],
      yashin_gks:[{sp_id,rating:8,defending:5}]};
  });
  assert.equal(new Set(calls).size,calls.length);
  return r;
 };
 const friendly=(left='extra')=>one("select dfl_save_friendly($1,$2,'other') x",[{match_id:'extra-real',match_type:40,match_date:'2026-12-11T10:00:00Z',player_a:'강석규',player_b:'B',a:{goals:2},b:{goals:1}},left]);
 assert.equal(await friendly(),true);
 assert.equal(await one("select match_stats#>>'{a,extra_coach}' x from league_preseason_matches_v1298"),'true');
 assert.equal(await friendly(),false);
 await queue(1);
 let j=await claim();assert.deepEqual(j.home_extra,['extra']);
 const r=await scan(j,['extra-real','main-game']);
 assert.equal(r.candidates.length,2);
 assert.equal((await scan(j,['extra-real'],true)).scans.v2.complete,false);
 assert.equal(await finish(j,r),'review');
 assert.equal(await one("select dfl_awards_private.link_s4_sync(1,'extra-real') x"),true);
 assert.equal(await one("select excluded_official x from league_preseason_matches_v1298 where match_id='extra-real'"),true);
 assert.equal(await friendly(),false);
 const snapshot=()=>one(`select jsonb_build_array(dfl_s4_match_detail(1),dfl_s4_advanced_stats('강석규'),dfl_s4_yashin(),dfl_s4_ballon_top10(),dfl_best_xi(4),
 (select jsonb_agg(t) from dfl_s4_player_totals() t where owner='강석규')) x`);
 const before=await snapshot();
 assert.equal(before[0].match_stats.a.players[0].sp_id,88);
 assert.equal(before[1].rows[0].person,88);
 assert.equal(before[2].unqualified.find(p=>p.owner==='강석규').person,88);
 assert.ok(before[3].some(p=>p.person===88));
 assert.ok(before[4].players.some(p=>p.person===88));
 assert.equal(before[5][0].goals,2);
 await queue(2);j=await claim();
 const stale=await scan(j,['extra-late']);
 await manage('disable',null,null,await extraId());
 assert.equal(await finish(j,stale),'cancelled');
 assert.deepEqual(await snapshot(),before);
 assert.equal(await one('select ouid_a x from dfl_s4_yashin_raw_targets()'),'extra');
 await assert.rejects(manage('add','extra','B'),/OUID_RESERVED/);
 j=await claim();assert.equal((await scan(j,['extra-real'])).candidates.length,0);
 assert.equal(await finish(j,await scan(j,['main-game'])),'linked');
 assert.deepEqual(await primary(),baseline);
 assert.equal(await one("select count(*)::int x from dfl_awards_private.s4_verified_details"),2);
 await manage('add');
 await q("insert into v144_matches values(3,4,'uel','final','강석규','B',2,1)");
 await queue(3);j=await claim();
 const single=await scan(j,['extra-real','extra-single']);
 assert.equal(await finish(j,single),'linked');
 assert.equal(await one("select match_id x from dfl_s4_cup_details where fixture_id=3"),'extra-single');
 assert.deepEqual(await primary(),baseline);
 assert.equal(await one("select sum(goals)::int x from dfl_s4_player_totals() where owner='강석규'"),6);
 assert.equal(await one("select count(*)::int x from dfl_awards_private.s4_verified_details"),3);
 console.log('PASS registration, ownership race, mixed feeds, V2 choice, friendly exclusion, awards, stats, Match Center, deactivation, primary cup');
} finally {
 await Promise.allSettled(clients.map(c=>c.end()));
 if(started)run('pg_ctl','-m','immediate','-w','stop');
 rmSync(root,{recursive:true,force:true});
}
