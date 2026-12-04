const SUB = 28;
const cardKey = player => player.sp_id % 1000000;

function validRoster(players) {
  if (!Array.isArray(players) || !players.every(p => p && Number.isSafeInteger(p.sp_id) && p.sp_id > 0 && Number.isInteger(p.sp_position) && p.sp_position >= 0 && p.sp_position <= SUB)) return false;
  const starters = players.filter(p => p.sp_position !== SUB);
  return starters.length === 11 && starters.filter(p => p.sp_position === 0).length === 1 && new Set(players.map(cardKey)).size === players.length;
}

export function inspectLineup(history) {
  const current = history[0];
  if (!validRoster(current)) return {status:'invalid', squad:[]};
  const squad = current.filter(p => p.sp_position !== SUB).map(p => ({
    sp_id:p.sp_id, sp_position:p.sp_position, sp_grade:p.sp_grade ?? null, lineup_version:2
  }));
  const past = history.slice(1,5).filter(validRoster);
  function counts(player) {
    const roles = new Map();
    for (const match of past) {
      const role = match.find(p => cardKey(p) === cardKey(player))?.sp_position;
      if (role !== undefined && role !== SUB) roles.set(role,(roles.get(role)||0)+1);
    }
    return roles;
  }
  const proposals = new Map();
  let unresolved = false;
  for (const sub of current.filter(p => p.sp_position === SUB && Number(p.rating) > 0)) {
    const roles = [...counts(sub)].sort((a,b) => b[1]-a[1]);
    const [role, support] = roles[0] || [];
    const targets = squad.filter(p => p.sp_position === role);
    if (support >= 2 && support > (roles[1]?.[1] || 0) && targets.length === 1 && support > (counts(targets[0]).get(role)||0)) {
      const candidates = proposals.get(targets[0]) || [];
      candidates.push(sub);
      proposals.set(targets[0],candidates);
    } else unresolved = true;
  }
  for (const [target,candidates] of proposals) {
    if (candidates.length !== 1) { unresolved = true; continue; }
    target.sp_id = candidates[0].sp_id;
    target.sp_grade = candidates[0].sp_grade ?? null;
    target.estimated = true;
  }
  if (unresolved) squad[0].lineup_uncertain = true;
  return {status:'valid',squad};
}

export async function latestLineup(ouid,old,api) {
  const ids = await api('user/match',{ouid,matchtype:'40',offset:'0',limit:'5'});
  if (!Array.isArray(ids)) throw Error('Invalid match list');
  if (!ids.length) return {status:'no_match'};
  if (old?.match_id === ids[0] && old.squad?.length === 11 && old.squad.every(p => p.lineup_version === 2)) return {status:'unchanged'};
  const history = [];
  let date;
  for (const id of [...new Set(ids)].slice(0,5)) {
    const raw = await api('match-detail',{matchid:id});
    const side = raw.matchInfo?.find(m => m.ouid === ouid);
    if (Number(raw.matchType) !== 40 || raw.matchId !== id || !Array.isArray(side?.player)) {
      if (!history.length) return {status:'invalid'};
      continue;
    }
    const players = side.player.map(p => ({sp_id:p.spId,sp_position:p.spPosition,sp_grade:p.spGrade,rating:p.status?.spRating}));
    if (!history.length) {
      date = raw.matchDate;
      const time = Date.parse(date);
      if (!Number.isFinite(time) || (old?.match_id !== id && time <= Date.parse(old?.match_date))) return {status:'old_or_invalid'};
      if (!validRoster(players)) return {status:'invalid'};
    } else if (!(Date.parse(raw.matchDate) < Date.parse(date))) continue;
    history.push(players);
    if (!history[0].some(p => p.sp_position === SUB && Number(p.rating)>0)) break;
  }
  const result = inspectLineup(history);
  return {status:result.status,payload:{match_id:ids[0],match_date:date,squad:result.squad,synced_at:new Date().toISOString()}};
}
