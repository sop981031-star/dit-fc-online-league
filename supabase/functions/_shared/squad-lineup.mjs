const SUB = 28;
const cardKey = player => player.sp_id % 1000000;

function validRoster(players) {
  if (!Array.isArray(players) || !players.every(p => p && Number.isSafeInteger(p.sp_id) && p.sp_id > 0 && Number.isInteger(p.sp_position) && p.sp_position >= 0 && p.sp_position <= SUB)) return false;
  const starters = players.filter(p => p.sp_position !== SUB);
  return starters.length === 11 && starters.filter(p => p.sp_position === 0).length === 1 && new Set(players.map(cardKey)).size === players.length;
}

// Count changes across actual players, including substitutes, so a substitution alone
// does not make an older lineup look like a different squad.
const LARGE_CHANGE = 4;

export function selectMatch(matches) {
  const valid = matches.filter(m => m.endType === 0 && validRoster(m.players) && Number.isFinite(Date.parse(m.date)))
    .sort((a,b) => Date.parse(b.date)-Date.parse(a.date));
  if (!valid.length) return null;
  const latest = valid[0];
  const available = new Set(latest.players.map(cardKey));
  const ratedSubs = m => m.players.filter(p => p.sp_position === SUB && p.rating > 0).length;
  let best = latest;
  for (const older of valid.slice(1)) {
    if (!ratedSubs(best)) break;
    const absent = older.players.filter(p => p.sp_position !== SUB && !available.has(cardKey(p))).length;
    if (absent >= LARGE_CHANGE) break;
    if (ratedSubs(older) < ratedSubs(best)) best = older;
  }
  return best;
}

export async function latestLineup(ouid,old,api) {
  for (const type of [40,50]) {
    const ids = await api('user/match',{ouid,matchtype:String(type),offset:'0',limit:'5'});
    if (!Array.isArray(ids)) throw Error('Invalid match list');
    const matches = [];
    for (const id of [...new Set(ids)].slice(0,5)) {
      const raw = await api('match-detail',{matchid:id});
      if (raw?.matchId !== id || raw.matchType !== type) continue;
      const side = raw.matchInfo?.find(m => m.ouid === ouid);
      if (side?.matchDetail?.matchEndType !== 0 || !Array.isArray(side.player)) continue;
      const date = typeof raw.matchDate === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw.matchDate) ? raw.matchDate+'Z' : raw.matchDate;
      const players = side.player.map(p => ({sp_id:p?.spId,sp_position:p?.spPosition,sp_grade:p?.spGrade,rating:p?.status?.spRating}));
      if (!date || !Number.isFinite(Date.parse(date)) || !validRoster(players)) continue;
      matches.push({id,type,date,endType:0,players});
      if (!players.some(p => p.sp_position === SUB && p.rating > 0)) break;
    }
    const match = selectMatch(matches);
    if (!match) continue;
    const squad = match.players.filter(p => p.sp_position !== SUB).map(p => ({
      sp_id:p.sp_id,sp_position:p.sp_position,sp_grade:p.sp_grade ?? null,match_type:type,lineup_version:3
    }));
    if (old?.match_id === match.id && old.squad?.length === 11 && old.squad.every(p => p.lineup_version === 3)) return {status:'unchanged'};
    return {status:'valid',payload:{match_id:match.id,match_date:match.date,squad,synced_at:new Date().toISOString()}};
  }
  return {status:'no_match'};
}
