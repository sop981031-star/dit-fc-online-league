// Emit a standalone read-only admin endpoint for identity QA before any migration.
// Never deploy alongside the full handler under the same slug.
import {readFileSync} from 'node:fs';
const full=readFileSync('supabase/functions/nexon-extra-coach/index.ts','utf8');
const before=full.slice(0,full.indexOf('  const input='));
const lookup=full.slice(full.indexOf('   const lookup='),full.indexOf('   params.p_ouid='));
if(!before.includes('!admin.data')||!lookup.includes('basic.ouid!==ouid'))throw Error('Review handler changes');
const code=before+`
   const input={nickname:'머빡이강석규'};
`+lookup+`
   const current=await db.from('league_nexon_accounts_v1290').select('nickname,ouid').eq('player_name','강석규').single();
   const duplicate=await db.from('league_nexon_accounts_v1290').select('player_name',{count:'exact',head:true}).eq('ouid',ouid);
   if(current.error||duplicate.error||!current.data?.ouid)throw Error('primary');
   return respond(req,{ok:true,nickname,verified:true,primary_unchanged:current.data.nickname==='나는강석규입니다',
     distinct:current.data.ouid!==ouid,already_registered:duplicate.count!==0});
 }catch{return respond(req,{ok:false,error:'감독 정보 확인 실패'},502);}
});
`;
if(/\.(insert|upsert|rpc|delete|update)\(/.test(code))throw Error('Not read only');
process.stdout.write(code);
