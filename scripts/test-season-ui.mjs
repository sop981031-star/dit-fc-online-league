import {parseHTML} from 'linkedom';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const code=readFileSync('operations.js','utf8');
for(const isolated of [false,true]){
 const {document,MutationObserver}=parseHTML(`<html><body>
 <button id="v141AdminEntry"></button><div id="v141AdminOverlay"><div class="v141-admin-head"><h2 id="v141AdminTitle"></h2><button id="v141AdminClose"></button></div><div id="v141AdminGrid"></div></div>
 <button id="v118AccountTrigger"></button><div id="v118AccountMenu"></div><span id="adminStatus"></span></body></html>`);
 const current={season_id:4,status:'active',participants:Array.from('ABCDEFGH')};
 const writes=[],state={admin:true};
 const sandbox=isolated?{rpc(name,args){
  assert.equal(name,'dfl_operations');
  if(args.action!=='read')writes.push(args);
  return {data:{current,next:{season_id:5,revision:null}}};
 }}:null;
 const cloudClient={from(){return this},select(){return this},neq(){return this},limit(){return {data:[current]}}};
 vm.runInNewContext(code+';installOperations(null,sandbox)',{document,MutationObserver,state,currentUser:{},sandbox,cloudClient,window:{matchMedia:()=>({matches:false})},confirm:()=>true});
 const find=s=>document.querySelector(s);
 find('#v141AdminEntry').click();
 const draft=find('[data-task=draft]');
 assert.equal(!!draft,isolated);
 await (draft||find('[data-task=matches]')).onclick();
 if(!isolated){assert.match(document.body.textContent,/경기 관리 열기/);continue;}
 const button=t=>[...document.querySelectorAll('button')].find(x=>x.textContent===t);
 button('현재 시즌 참가자 채우기').click();
 await button('준비 정보 저장').onclick();
 assert.deepEqual(writes.map(x=>[x.action,x.target]),[['save',5]]);
 state.admin=false;
 button('준비 정보 저장').click();
 assert.equal(writes.length,1);
}
console.log('PASS default S4 and isolated draft');
