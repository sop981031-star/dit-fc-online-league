import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {scanOfficial} from '../supabase/functions/nexon-friendly-sync/official.mjs';

// Disposable native PG cluster from test-season-p02. No network extensions.
export async function checkOfficial(owner,a,b,connect){
 const q=(sql,args)=>owner.query(sql,args);
 const one=async(client,sql,args)=>(await client.query(sql,args)).rows[0].x;
 const scalar=(sql,args)=>one(owner,sql,args);
 await q(`create table dfl_s4_cup_details(match_id text primary key);
 create table league_preseason_matches_v1298(match_id text primary key,excluded_official boolean default false);
 create table league_nexon_accounts_v1290(player_name text primary key,ouid text);
 insert into league_nexon_accounts_v1290 values('A','oa'),('B','ob');
 create table media(fixture bigint references v144_matches(id),comment_text text,replay text);
 create schema dfl_awards_private;
 create schema cron;create schema net;create schema vault;
 create table cron.job(jobname text,active boolean,command text);
 insert into cron.job values('dit-official-smart-sync-v1',true,null),('dit-friendly-daily-v1301',true,'url:=''mock''');
 create table vault.decrypted_secrets(name text,decrypted_secret text);
 create table dispatch(body jsonb);
 create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns void
 language sql as $$insert into public.dispatch values($3)$$;
 update v144_seasons set status='upcoming',participants=array['A','B','C','D','E','F','G','H'] where season_id=6;
 insert into dfl_season_rules select 6,rules from dfl_season_rules where season_id=5;
 update v144_seasons set status='active',started_at='2026-01-01Z' where season_id=6;`);
 const coachSQL=readFileSync('review/multi-account.sql','utf8');
 await q(coachSQL.slice(0,coachSQL.indexOf('create function dfl_coach_private.protect_primary'))+'commit;');
 for(const file of ['official-sync','official-dispatch'])await q(readFileSync('review/'+file+'.sql','utf8'));
 const {installStats,checkStats}=await import('./check-stats.mjs');await installStats(q);
 await a.query('set role authenticated');await b.query('set role authenticated');
 await assert.rejects(a.query('select dfl_claim_official()'),/permission denied/);
 await assert.rejects(a.query('select * from dfl_sync_private.links'),/permission denied/);
 const workers=await Promise.all([connect(),connect()]);
 for(const w of workers)await w.query('set role service_role');
 const claim=(w=workers[0])=>one(w,'select dfl_claim_official() x');
 const finish=(j,r)=>one(workers[0],'select dfl_finish_official($1,$2,$3,$4,$5) x',
  [j.season_id,j.fixture_id,j.lease,JSON.stringify(r.candidates),JSON.stringify(r.scans)]);
 const scan=(j,ids)=>scanOfficial(j,async url=>{
   if(!ids)throw Error('offline');
   if(!url.includes('match-detail'))return ids;
   const matchId=url.split('matchid=')[1];
   return {matchId,matchDate:'2026-04-01T13:00:00',matchType:matchId.startsWith('skip')?60:40,
    matchInfo:[matchId==='official01'?'alt':'oa','ob'].map((ouid,i)=>({ouid,matchDetail:{matchEndType:0},shoot:{goalTotal:i?j.away_score:j.home_score}}))};
 },s=>new Date(s.endsWith('00:00')&&s.length===19?s+'Z':s).toISOString(),p=>({goals:p.shoot.goalTotal,players:[{sp_id:1,rating:8,goals:p.shoot.goalTotal}],
   advanced_source:[{spId:1,spPosition:21,status:{spRating:8,goal:p.shoot.goalTotal}}]}));
 const fixture=(phase,slot)=>scalar("insert into v144_matches(season_id,phase,slot,home,away) values(6,$1,$2,'A','B') returning id::int x",[phase,slot]);
 const result=async(id,action='score',score=2)=>{
  const form=await scalar("select jsonb_build_object('updated_at',updated_at,'stage',case when phase='regular' then 'active' else 'playoffs' end) x from v144_matches where id=$1",[id]);
  return a.query('select dfl_operations($1,6,0,$2)',[action,{...form,fixture:id,home_score:score,away_score:1}]);
 };
 const job=async id=>(await one(a,'select dfl_official_jobs(6) x')).find(x=>x.fixture_id===id);
 const request=(j,mid=null,c=a)=>c.query('select dfl_request_official(6,$1,$2,$3)',[j.fixture_id,j.token,mid]);
 const totals=async()=> (await one(a,"select dfl_season_stats(6,'A') x")).rows.map(p=>p.goals);
 await assert.rejects(a.query("select * from dfl_stats_private.sources"),/permission denied/);
 const id=await fixture('regular','0001');
 await q("insert into media values($1,'comment','video')",[id]);
 await result(id);
 assert.equal(await scalar("select count(*)::int x from dispatch where body->>'mode'='official'"),1);
 const claims=(await Promise.all(workers.map(claim))).filter(Boolean);
 assert.equal(claims.length,1);
 let [j]=claims;
 assert.ok(j);assert.equal(await claim(),null);
 const stalePrimary=await scan(j,['main_before']);
 await q("insert into dfl_coach_private.extra(player_name,nickname,ouid,actor) values('A','Alternate','alt',auth.uid())");
 assert.equal(await finish(j,stalePrimary),'cancelled');
 j=await claim();assert.deepEqual(j.home_extra,['alt']);
 const original=await scan(j,['official01']);
 assert.equal(original.candidates[0].home_ouid,'alt');
 await result(id,'edit',3);
 assert.equal(await finish(j,original),'cancelled');
 j=await claim();
 assert.equal(await finish(j,original),'cancelled');
 assert.equal(await finish(j,await scan(j,null)),'failed');
 const failed=await job(id);assert.ok(failed.retry_at&&failed.last_scan_at);
 await request(failed);
 await assert.rejects(request(failed),/STALE_FIXTURE/);
 j=await claim();
 const ids=['official01',...Array.from({length:24},(_,i)=>'skip0000'+i)];
 assert.equal(await finish(j,await scan(j,ids)),'incomplete');
 assert.ok((await job(id)).retry_at);
 await q('update dfl_sync_private.jobs set due_at=now()');
 j=await claim();assert.equal(Object.keys(j.scans.v2.details).length,24);
 await q("insert into league_preseason_matches_v1298 values('official01',false)");
 assert.equal(await finish(j,await scan(j,ids)),'linked');
 assert.deepEqual(await totals(),[3]);
 await q("update dfl_coach_private.extra set active=false where ouid='alt'");
 assert.equal(await scalar("select source->>'home_ouid' x from dfl_sync_private.links where match_id='official01'"),'alt');
 assert.deepEqual(await totals(),[3]);
 const excluded=()=>scalar("select excluded_official x from league_preseason_matches_v1298 where match_id='official01'");
 const count=()=>scalar("select count(*)::int x from dfl_sync_private.verified where season_id=6");
 assert.equal(await excluded(),true);assert.equal(await count(),1);
 await assert.rejects(q("insert into dfl_s4_cup_details values('official01')"),/OFFICIAL_ID_RESERVED/);
 await q(`create function fail_audit() returns trigger language plpgsql as $$begin raise exception 'ROLLBACK_TEST';end$$;
 create trigger fail before insert on dfl_sync_private.history for each row execute function fail_audit()`);
 await assert.rejects(result(id,'reset'),/ROLLBACK_TEST/);
 assert.equal(await count(),1);assert.equal(await excluded(),true);
 assert.deepEqual(await totals(),[3]);
 await q('drop trigger fail on dfl_sync_private.history');
 await result(id,'reset');assert.equal(await count(),0);assert.equal(await excluded(),false);
 assert.deepEqual(await totals(),[]);
 assert.equal(await scalar("select prior_link#>>'{source,raw,matchId}' x from dfl_sync_private.history where prior_link is not null"),'official01');
 assert.equal(await scalar("select comment_text||replay x from media join v144_matches on fixture=id where home_score is null"),'commentvideo');
 await result(id);j=await claim();
 assert.equal(await finish(j,await scan(j,['official02','official03'])),'candidates');
 const pending=await job(id);
 await assert.rejects(request(pending,'unknown000'),/UNVERIFIED_CANDIDATE/);
 const choices=await Promise.allSettled([request(pending,'official02'),request(pending,'official02',b)]);
 assert.equal(choices.filter(x=>x.status==='fulfilled').length,1);
 await q("insert into league_preseason_matches_v1298 values('official02',false)");
 assert.equal(await scalar("select excluded_official x from league_preseason_matches_v1298 where match_id='official02'"),true);
 assert.deepEqual(await totals(),[2]);
 await result(id,'edit',4);assert.deepEqual(await totals(),[]);assert.equal(await count(),0);
 j=await claim();assert.equal(await finish(j,await scan(j,['official04'])),'linked');
 assert.deepEqual(await totals(),[4]);
 console.log('PASS scoped workers, late edit, retry/continuation, friendly race, rollback, raw/media retention, concurrent selection and relink');
 await q("update v144_seasons set status='playoffs' where season_id=6");
 let first;
 for(const phase of ['ucl','uel','supercup']){
  for(const slot of phase==='supercup'?['final']:['r32_1','r16_1','r8_1','sf1','final']){
   const fid=await fixture(phase,slot);first??=fid;
   await result(fid);j=await claim();assert.equal(j.fixture_id,fid);
   assert.equal(await finish(j,await scan(j,['official04','official'+fid])),'linked');
  }
 }
 assert.equal(await count(),12);assert.deepEqual(await totals(),[26]);
 await assert.rejects(result(first,'reset'),/BRACKET_LOCKED/);
 await assert.rejects(result(first,'edit',0),/BRACKET_LOCKED/);
 await result(first,'edit',3);
 j=await claim();
 await q("update v144_seasons set status='completed' where season_id=6;insert into v144_seasons(season_id,status,started_at) values(7,'active','2026-03-01Z')");
 assert.equal(await finish(j,await scan(j,['official99'])),'cancelled');
 assert.equal(await claim(),null);
 assert.equal((await job(first)).state,'closed');
 assert.equal(await scalar('select count(*)::int x from dfl_sync_private.verified where season_id=7'),0);
 const next=await scalar("insert into v144_matches(season_id,phase,slot,home,away) values(7,'regular','0001','A','B') returning id::int x");
 await q('update v144_matches set home_score=4,away_score=1 where id=$1',[next]);
 j=await claim();assert.equal(j.season_id,7);
 assert.equal(await finish(j,await scan(j,['official04'])),'no_match');
 const nextJob=(await one(a,'select dfl_official_jobs(7) x'))[0];
 await a.query('select dfl_request_official(7,$1,$2)',[next,nextJob.token]);
 j=await claim();
 assert.equal(await finish(j,await scan(j,['official04','official77'])),'linked');
 assert.equal(await scalar("select match_id x from dfl_sync_private.verified where season_id=7"),'official77');
 assert.equal(await scalar("select match_id x from dfl_sync_private.verified where season_id=6 and fixture_id=$1",[id]),'official04');
 assert.equal(await count(),11);
 await q("update v144_seasons set status='completed' where season_id=7");await checkStats(q,scalar);
 console.log('PASS UCL/UEL 32/16/8/SF/F and supercup, reserved ID filtering, bracket lock and S6 -> S7 late worker cancellation');
}
