// Only in-memory PGlite. Pass a reviewed v144_season_action definition as argv[2].
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {readFileSync as read} from 'node:fs';
import vm from 'node:vm';
const html=read('index.html','utf8');
const plan=vm.runInNewContext('('+html.slice(html.indexOf('function calculate(names)'),html.indexOf('window.dflPlanFixtures=')).trim()+')');
const db=new PGlite();
await db.exec(`create role authenticated; create role anon;create schema auth;
create function auth.uid() returns uuid language sql as $$select current_setting('request.uid',true)::uuid$$;
create table league_admins(user_id uuid);
create table v144_seasons(season_id int primary key,season_name text,status text,participants text[],revision bigint default 0,started_at timestamptz,completed_at timestamptz);
create table v144_matches(id bigserial primary key,season_id int,phase text,slot text,home text,away text,home_score int,away_score int,updated_at timestamptz default now(),unique(season_id,phase,slot));
create table v144_archives(season_id int primary key,snapshot jsonb);
create table league_seasons_v127(season_id int primary key,season_name text,status text);
create table league_season_states_v127(season_id int primary key,payload jsonb,revision bigint,updated_at timestamptz);
insert into v144_seasons(season_id,status) values(4,'active');
set request.uid='00000000-0000-4000-8000-000000000001';`);
await db.exec(read(process.argv[2],'utf8'));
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
// Characterize the old entry point on mock tables only. P02 must reverse this assertion.
await db.exec('begin');
await db.query("select v144_season_action('prepare',5,$1)",[JSON.stringify({season_name:'S5',participants,matches:plan(participants)})]);
await db.exec("select v144_season_action('start',5,'{}');reset role");
assert.equal((await db.query("select count(*)::int n from v144_seasons where status='active'")).rows[0].n,2);
await db.exec('rollback');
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
