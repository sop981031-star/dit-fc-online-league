import assert from 'node:assert/strict';
export async function checkRules(db,call,form){
 const base={ucl:4,uel:4,supercup:true,goals:true,yashin:true,ballon:true,bestxi:true};
 assert.deepEqual((await call()).previous_rules,base);
 const changed={...base,ucl:0,uel:8,supercup:false,goals:false,yashin:false,ballon:false,bestxi:false};
 for(const override of [{ucl:8},{uel:0},{uel:3},{ucl:'4'},{bestxi:null},{custom:true},{goals:0}]){
   await assert.rejects(call('rules',1,{rules:{...base,...override}}),/INVALID_RULES/);
 }
 const before=(await call()).next;
 await db.exec('begin');
 await call('rules',1,{rules:changed});
 const saved=(await call()).next;
 assert.deepEqual(saved.rules,changed);
 assert.deepEqual(saved.matches,before.matches);
 await call('prepare',2);
 const state=await call();
 assert.deepEqual(state.previous_rules,changed);
 assert.deepEqual(state.current_rules,changed);
 await call('save',null,{...form,rules:state.previous_rules},6);
 await call('rules',0,{rules:base},6);
 assert.deepEqual((await call()).current_rules,changed);
 assert.deepEqual((await call()).next.rules,base);
 for(const [stmt,re] of [
  ["select dfl_operations('rules',5,2,'{}')",/STALE_DRAFT/],
  ["update dfl_season_rules set rules='{}'",/permission denied/],
  ["reset role;update dfl_season_rules set rules='{}'",/RULES_LOCKED/],
  ["reset role;delete from dfl_season_rules",/RULES_LOCKED/]
 ]){
   await db.exec('savepoint permission_check');
   await assert.rejects(db.exec(stmt),re);
   await db.exec('rollback to permission_check');
 }
 await db.exec('rollback');
 assert.deepEqual((await call()).next,before);
 console.log('PASS rules validation, copy, independent revisions, immutable official settings');
}
