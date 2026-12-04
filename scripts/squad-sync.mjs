import {latestLineup} from '../supabase/functions/_shared/squad-lineup.mjs';
const env=name=>{const value=process.env[name];if(!value)throw Error('Missing '+name);return value;};
const db=new URL('/rest/v1/',env('SUPABASE_URL'));
const key=env('SUPABASE_SERVICE_ROLE_KEY'), nexon=env('NEXON_OPEN_API_KEY');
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
 const [old]=await table(tableName,{...who,select:'match_id,match_date,synced_at,squad'});
 const {status,payload}=await latestLineup(account.ouid,old,api);
 if(status!=='valid')return status;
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
console.log(JSON.stringify({mode:'apply',accounts:accounts.length,totals}));
if(totals.failed)process.exitCode=1;
