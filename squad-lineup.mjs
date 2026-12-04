export function inspectLineup(history) {
  const current=history[0] || [];
  const valid=p=>Number.isInteger(p.sp_id)&&p.sp_id>0&&Number.isInteger(p.sp_position)&&p.sp_position>=0&&p.sp_position<=28;
  if(!current.every(valid))return {status:'invalid',squad:[],candidates:[]};
  const squad=current.filter(p=>p.sp_position!==28);
  const unique=new Set(current.map(p=>p.sp_id%1000000));
  if(squad.length!==11||squad.filter(p=>p.sp_position===0).length!==1||unique.size!==current.length)
    return {status:'invalid',squad,candidates:[]};
  const subs=current.filter(p=>p.sp_position===28&&Number(p.rating)>0);
  const candidates=subs.map(sub=>{
    const positions=history.slice(1,5).flatMap(game=>game.filter(p=>p.sp_id===sub.sp_id&&valid(p)&&p.sp_position!==28).map(p=>p.sp_position));
    const counts=new Map();
    for(const pos of positions)counts.set(pos,(counts.get(pos)||0)+1);
    const sorted=[...counts].sort((a,b)=>b[1]-a[1]);
    const likely=sorted.length&&sorted[0][1]>=2&&sorted[0][1]>(sorted[1]?.[1]||0)?sorted[0][0]:null;
    return {id:sub.sp_id,position:likely};
  });
  return {status:subs.length?'review':'valid',squad,candidates};
}