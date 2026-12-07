const minute = 60_000;
const listLimit = 35;
const detailLimit = 28;
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(id);

function classify(raw, job, id, parseDate, summarize) {
  if (raw?.matchId !== id || Number(raw.matchType) !== 40) return false;
  const time = parseDate(raw.matchDate);
  const offset = Date.parse(job.registered_at) - Date.parse(time);
  if (!time || offset < -30_000 || offset > 180 * minute || Date.parse(time) < Date.parse(job.started_at)) return false;
  const players = raw.matchInfo;
  if (!Array.isArray(players) || players.length !== 2) return false;
  const home = players.find(p => p.ouid === job.home_ouid);
  const away = players.find(p => p.ouid === job.away_ouid);
  if (!home || !away || home === away) return false;
  const sides = [home, away];
  if (sides.some(p => p.matchDetail?.matchEndType == null)) return null;
  if (sides.some(p => p.matchDetail?.matchEndType !== 0)) return false;
  const [a, b] = sides.map(p => ({...summarize(p), match_end_type: p.matchDetail.matchEndType}));
  if (a.goals == null || b.goals == null) return null;
  if (a.goals !== job.home_score || b.goals !== job.away_score) return false;
  if ([a,b].some(p => !p.players.some(x => Number.isInteger(x.sp_id) && x.sp_id > 0 && x.rating > 0 && x.rating <= 10))) return null;
  return {
    match_id: id, match_date: time, match_type: 40, player_a: job.home, player_b: job.away,
    home_ouid: job.home_ouid, away_ouid: job.away_ouid, score_a: a.goals, score_b: b.goals,
    match_stats: {match_id:id, match_date:time, match_type:40, player_a:job.home, player_b:job.away,a,b}
  };
}

export async function scanOfficial(job, api, parseDate, summarize) {
  const scans = {...job.scans};
  const known = () => Object.values(scans).map(x=>x.candidate).filter(Boolean).sort((a,b) => b.match_date.localeCompare(a.match_date));
  if (!job.home_ouid || !job.away_ouid || job.home_ouid === job.away_ouid || !job.started_at) {
    return {candidates:[], scans:{}, match:null};
  }
  const list = ouid => api('/fconline/v1/user/match?ouid='+encodeURIComponent(ouid)+'&matchtype=40&offset=0&limit='+listLimit);
  const feeds = await Promise.allSettled([list(job.home_ouid), list(job.away_ouid)]);
  const asList = result => result.status==='fulfilled' && Array.isArray(result.value) ? result.value.filter(validId) : [];
  const [home,away] = feeds.map(asList);
  const awaySet = new Set(away);
  const shared = home.filter(id => awaySet.has(id));
  const ids = [...new Set(home.flatMap((id,i)=>[id,away[i]]).concat(away.slice(home.length)))].filter(Boolean);
  const cutoff = Date.parse(job.registered_at)-180*minute;
  const covered = (feed, result) => {
    for (const id of feed) {
      if (!Object.hasOwn(scans,id)) return false;
      if (Date.parse(scans[id].time) < cutoff) return true;
    }
    return result.status==='fulfilled' && Array.isArray(result.value) && result.value.length<listLimit;
  };
  let requests = 0;
  const missing = ids.filter(id => !Object.hasOwn(scans,id));
  for (let i=0;i<missing.length && requests<detailLimit;i+=7) {
    if (covered(home,feeds[0]) && covered(away,feeds[1])) break;
    const batch=missing.slice(i,i+7);
    requests+=batch.length;
    await Promise.all(batch.map(async id => {
      try {
        const data = await api('/fconline/v1/match-detail?matchid='+encodeURIComponent(id));
        const time = parseDate(data?.matchDate);
        const candidate = classify(data,job,id,parseDate,summarize);
        if (time && candidate!==null) scans[id]={time,candidate};
      } catch {
        // Unavailable details are retried at the next scheduled slot.
      }
    }));
  }
  const complete = covered(home,feeds[0]) && covered(away,feeds[1]);
  const candidates = known();
  const [only] = candidates;
  const sinceMatch = only ? Date.parse(job.registered_at)-Date.parse(only.match_date) : Infinity;
  // Require two independent account feeds, their most recent common result,
  // complete scans and a tight time anchor. Old friendly sightings stay review-only.
  const match = candidates.length===1 && complete && shared[0]===only.match_id &&
    home[0]===only.match_id && away[0]===only.match_id &&
    sinceMatch>=0 && sinceMatch<=3*minute && !(job.prior_ids || []).includes(only.match_id) ? only.match_id : null;
  return {candidates, scans, match};
}
