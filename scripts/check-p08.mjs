import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {installStats} from './check-stats.mjs';
import {scanOfficial} from '../supabase/functions/nexon-friendly-sync/official.mjs';

// Called inside the P02 loopback cluster only. External APIs and dispatch are absent.
export async function fullSeason(db,reader,connect){
 const q=(sql,args)=>db.query(sql,args);
 const sql=name=>readFileSync('review/'+name+'.sql','utf8');
 const scalar=async (c,s,args)=>(await c.query(s,args)).rows[0].x;
 const worker=await connect();
 await worker.query('set role service_role');
 await q(`alter table v144_matches add check(home<>away and (home_score is null)=(away_score is null)
 and (phase='regular' or home_score<>away_score) and home_score between 0 and 99 and away_score between 0 and 99);
 alter table v144_matches add foreign key(season_id) references v144_seasons on delete restrict;
 create table league_nexon_accounts_v1290(player_name text primary key,nickname text,ouid text unique,level integer,synced_at timestamptz,updated_at timestamptz);
 alter table league_nexon_accounts_v1290 enable row level security;
 insert into league_nexon_accounts_v1290 select p,p,'id-'||p from v144_seasons,unnest(participants) p where season_id=5;
 create table dfl_s4_cup_details(match_id text primary key);
 create table league_preseason_matches_v1298(match_id text primary key,excluded_official boolean);
 create schema dfl_awards_private;
 create table dfl_awards_private.s4_verified_details(id bigint,match_id text,player_a text,player_b text);
 create table dfl_awards_private.s4_sync_jobs(fixture_id bigint,scans jsonb,candidates jsonb,lease uuid,
 lease_until timestamptz,state text,due_at timestamptz,resume_due_at timestamptz);
 create table dfl_match_comments(fixture_id bigint references v144_matches, body text);
 create table v147_replays(kind text,match_key text,youtube_id text);
 create table news_refs(post_id int,fixture_id bigint references v144_matches);
 insert into dfl_match_comments select min(id),'original' from v144_matches where season_id=5;
 insert into v147_replays select 'official',fixture_id::text,'mock-video' from dfl_match_comments;
 insert into news_refs select 7,fixture_id from dfl_match_comments;`);
 for(const table of ['v144_matches','v144_archives','v144_seasons']){
   await q('alter table '+table+' enable row level security; create policy public_read on '+table+' for select to anon,authenticated using(true);grant select on '+table+' to anon,authenticated');
 }
 await q(sql('multi-account').split('create or replace function public.dfl_s4_claim_sync')[0]+'commit;');
 await q(sql('official-sync'));
 await installStats(q);
 await q('grant truncate on v144_archives,v144_seasons,v144_matches,league_nexon_accounts_v1290 to service_role');
 await q(sql('settlement'));
 await q('create table league_season_archives_v124(season_id int,snapshot jsonb)');
 await q(sql('account-v2'));
 for(const table of ['v144_archives','v144_seasons','v144_matches','league_nexon_accounts_v1290'])
   await assert.rejects(worker.query('truncate '+table),/permission denied/);
 await scalar(worker,"select dfl_extra_coach('00000000-0000-4000-8000-000000000001','add','A','Alternate','alt-A') x");
 for(const table of ['dfl_coach_private.events','dfl_stats_private.finals','dfl_sync_private.links','league_nexon_accounts_v1290'])
   await assert.rejects(reader.query('select * from '+table),/permission denied/);
 await assert.rejects(reader.query("update v144_matches set home_score=2 where season_id=5"),/permission denied/);
 const digest=()=>scalar(reader,"select md5(jsonb_build_array(dfl_season_awards(5),dfl_season_stats(5,'A'),dfl_season_stats(5,null,'shots'))::text) x");
 let hash;
 return {
 async sync(){
  for(let i=0;i<35;i++){
   const j=await scalar(worker,'select dfl_claim_official() x');
   assert.equal(j.season_id,5);
   const mid='p08-test-'+j.fixture_id;
   const raw={matchId:mid,matchType:40,matchDate:new Date(Date.parse(j.started_at)+60000+i*1000).toISOString(),
    matchInfo:['home','away'].map(k=>({ouid:j[k+'_extra']?.[0]||j[k+'_ouid'],shoot:{goalTotal:j[k+'_score']},matchDetail:{matchEndType:0}}))};
   const r=await scanOfficial(j,async path=>path.includes('match-detail')?raw:[mid],s=>new Date(s).toISOString(),p=>({
    goals:p.shoot.goalTotal,players:[{sp_id:100,sp_position:0,rating:8,goals:p.shoot.goalTotal}],
    yashin_gks:[{sp_id:100,rating:8,defending:2}],
    advanced_source:[{spId:100,spPosition:0,status:{goal:p.shoot.goalTotal,shoot:3,spRating:8}}]}));
   assert.equal(r.candidates.length,1);
   assert.equal(await scalar(worker,'select dfl_finish_official(5,$1,$2,$3,$4) x',
    [j.fixture_id,j.lease,JSON.stringify(r.candidates),JSON.stringify(r.scans)]),'linked');
  }
  assert.equal(await scalar(db,"select count(*)::int x from dfl_coach_private.evidence where season_id=5"),70);
  assert.equal(await scalar(db,"select count(*)::int x from dfl_coach_private.evidence where ouid='alt-A'"),8);
 },
 async sealed(){
  const result=await scalar(reader,'select dfl_season_awards(5) x');
  assert.equal(result.settlement,'final');
  assert.equal(result.champions.supercup,'G');
  assert.equal(result.unlinked,0);
  assert.equal(result.standings[0],'H');
  assert.equal((await scalar(reader,"select dfl_season_stats(5,'A') x")).career.place,8);
  hash=await digest();
  for(const s of ["update v144_seasons set status='active' where season_id=5","delete from v144_archives where season_id=5",
   "update v144_matches set slot='stale' where season_id=5","delete from dfl_sync_private.links where season_id=5",
   "delete from dfl_stats_private.final_rows","delete from dfl_stats_private.finals"])
     await assert.rejects(q(s),/SEALED_RECORD/);
  await scalar(worker,"select dfl_extra_coach('00000000-0000-4000-8000-000000000001','disable',null,null,null,$1) x",
    [await scalar(db,"select id x from dfl_coach_private.extra where ouid='alt-A'")]);
  assert.equal(await digest(),hash);
 },
 async load(){
  const keys=['goals','ballon','bestxi','yashin'];
  for(let mask=0;mask<16;mask++){
   await q('begin');
   try{
    const n=mask===15?32:[8,9,12][mask%3];
    const form={name:'Test',participants:Array.from({length:n},(_,i)=>'Club'+i),
      rules:{ucl:0,uel:0,supercup:false,...Object.fromEntries(keys.map((k,i)=>[k,!!(mask&(1<<i))]))}};
    const op=(action,rev,data={})=>q('select dfl_operations($1,6,$2,$3)',[action,rev,data]);
    await op('save',null,form);await op('fixtures',0,form);await op('prepare',1);await op('start',0,{stage:'upcoming'});
    const positions=[0,7,4,5,2,9,10,18,16,12,21];
    const side={
     players:positions.map((sp_position,i)=>({sp_id:100+i,sp_position,rating:8,goals:i===10?1:0,assists:0})),
     advanced_source:positions.map((spPosition,i)=>({spId:100+i,spPosition,status:{shoot:3,goal:i===10?1:0,spRating:8,passTry:7,passSuccess:6}})),
     yashin_gks:[{sp_id:100,defending:3,rating:8}]
    };
    // Load-only projection, separate from the 35 worker results. No external IDs.
    await q('update v144_matches set home_score=1,away_score=1 where season_id=6');
    await q(`insert into dfl_sync_private.links(season_id,fixture_id,match_id,version_at,played_at,source,previously_excluded)
      select 6,id,'load-'||id,updated_at,now(),jsonb_build_object('player_a',home,'player_b',away,
      'score_a',1,'score_b',1,'match_stats',$1::jsonb),false from v144_matches where season_id=6`,[{a:side,b:side}]);
    const start=performance.now();
    await op('complete',1,{stage:'active'});
    const ms=Math.round(performance.now()-start);
    const out=await scalar(db,"select dfl_season_awards(6) x");
    assert.equal(out.settlement,'final');
    assert.deepEqual(Object.keys(out.awards).sort(),keys.filter(k=>form.rules[k]).sort());
    const stats=await scalar(db,"select dfl_season_stats(6,'Club0') x");
    assert.equal(stats.rows.length,11);assert.equal(stats.rows[0].games,n-1);
    assert.deepEqual(stats.career.awards.filter(k=>!form.rules[k]),[]);
    if(mask===15){
      const bytes=await scalar(db,"select sum(pg_column_size(source))::int x from dfl_sync_private.links where season_id=6");
      console.log('PASS load: 496 projected fixtures, 10912 appearances, settlement ms',ms,'projected bytes',bytes);
    }
   }finally{await q('rollback');}
  }
  console.log('PASS 16 end-to-end award settings with archive and squad records');
 },
 async verify(client){
   assert.equal(await scalar(client,"select md5(jsonb_build_array(dfl_season_awards(5),dfl_season_stats(5,'A'),dfl_season_stats(5,null,'shots'))::text) x"),hash);
   assert.equal(await scalar(client,"select count(*)::int x from v144_matches where season_id=6"),28);
   assert.equal(await scalar(db,`select count(*)::int x from v144_matches m join dfl_match_comments c on m.id=c.fixture_id
    join v147_replays r on r.match_key=m.id::text join news_refs n on n.fixture_id=m.id
    where m.season_id=5 and body='original' and youtube_id='mock-video' and post_id=7`),1);
   console.log('PASS P08 35 links, 70 coach sides, media references, RLS, sealed S5, S6 isolation');
 }
 };
}
