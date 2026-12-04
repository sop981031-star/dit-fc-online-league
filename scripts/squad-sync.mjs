import {inspectLineup} from '../squad-lineup.mjs';
const env=name=>{const value=process.env[name];if(!value)throw Error('Missing '+name);return value;};
const db=new URL('/rest/v1/',env('SUPABASE_URL'));
const key=env('SUPABASE_SERVICE_ROLE_KEY'), nexon=env('NEXON_OPEN_API_KEY');
const write=process.env.SQUAD_SYNC_MODE==='apply';
async function data(url,options={}){
 const response=await fetch(url,{...options,signal:AbortSignal.timeout(15000)});
 if(!response.ok)throw Error('HTTP '+response.status);
 return response.status===204?null:response.json();
}
function table(name,query,method='GET',payload){
 const u=new URL(name,db);u.search=new URLSearchParams(query);
 return data(u,{method,headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',Prefer:'return=representation'},body:payload?JSON.stringify(payload):undefined});
}
function api(path,query){
 const u=new URL(path,'https://open.api.nexon.com/fconline/v1/');u.search=new URLSearchParams(query);
 return data(u,{headers:{'x-nxopen-api-key':nexon}});
}
async function check(account){
 const tableName='league_nexon_squad_profiles_v1294',who={player_name:'eq.'+account.player_name};
 const [old]=await table(tableName,{...who,select:'match_id,match_date,synced_at'});
 const ids=await api('user/match',{ouid:account.ouid,matchtype:'40',offset:'0',limit:'5'});
 if(!Array.isArray(ids)||!ids.length)return 'no_match';
 if(old?.match_id===ids[0])return 'unchanged';
 const history=[];let date;
 for(const id of ids.slice(0,5)){
  const raw=await api('match-detail',{matchid:id});
  const side=raw.matchInfo?.find(m=>m.ouid===account.ouid);
  if(raw.matchType!==40||!Array.isArray(side?.player)||raw.matchId&&raw.matchId!==id)return 'invalid_match';
  if(!history.length){date=raw.matchDate;if(!Number.isFinite(Date.parse(date))||old?.match_date&&Date.parse(date)<=Date.parse(old.match_date))return 'old_or_invalid';}
  history.push(side.player.map(p=>({sp_id:p.spId,sp_position:p.spPosition,sp_grade:p.spGrade,rating:p.status?.spRating})));
  if(history.length===1&&inspectLineup(history).status!=='review')break;
 }
 const result=inspectLineup(history);
 if(result.status!=='valid'||!write)return result.status;
 const payload={match_id:ids[0],match_date:date,squad:result.squad.map(({sp_id,sp_position,sp_grade})=>({sp_id,sp_position,sp_grade})),synced_at:new Date().toISOString()};
 if(old){
  const saved=await table(tableName,{...who,match_id:old.match_id?'eq.'+old.match_id:'is.null',synced_at:old.synced_at?'eq.'+old.synced_at:'is.null'},'PATCH',payload);
  return saved.length?'updated':'concurrent_change';
 }
 await table(tableName,{},'POST',{player_name:account.player_name,...payload});return 'created';
}
const accounts=await table('league_nexon_accounts_v1290',{select:'player_name,ouid',ouid:'not.is.null'});
const totals={};
for(const account of accounts){
 try{const status=await check(account);totals[status]=(totals[status]||0)+1;}
 catch(e){totals.failed=(totals.failed||0)+1;if(e.message==='HTTP 429')break;}
}
console.log(JSON.stringify({mode:write?'apply':'validate',accounts:accounts.length,totals}));
if(totals.failed)process.exitCode=1;
