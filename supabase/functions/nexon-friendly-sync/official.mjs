const listLimit = 35;
const detailLimit = 24;
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(id);

function classify(raw, job, id, time, summarize) {
  if (!time || raw?.matchId !== id || raw.matchType == null) return null;
  if (Number(raw.matchType) !== 40 || time < job.seasonStart) return false;
  const players = raw.matchInfo;
  if (!Array.isArray(players) || players.length !== 2 || players.some(p => !p?.ouid)) return null;
  const home = players.find(p => job.homeAccounts.includes(p.ouid));
  const away = players.find(p => job.awayAccounts.includes(p.ouid));
  if (!home || !away || home === away) return false;
  const sides = [home, away];
  if (sides.some(p => p.matchDetail?.matchEndType == null)) return null;
  if (sides.some(p => p.matchDetail.matchEndType !== 0)) return false;
  const [a, b] = sides.map((p, i) => ({...summarize(p, sides[1-i]), match_end_type: p.matchDetail.matchEndType}));
  if (a.goals == null || b.goals == null) return null;
  if (a.goals !== job.home_score || b.goals !== job.away_score) return false;
  if ([a,b].some(p => !p.players.some(x => Number.isInteger(x.sp_id) && x.sp_id > 0 && x.rating > 0 && x.rating <= 10))) return null;
  return {
    ...(job.season_id>4?{raw}:{}),
    match_id: id, match_date: time, match_type: 40, player_a: job.home, player_b: job.away,
    home_ouid: home.ouid, away_ouid: away.ouid, score_a: a.goals, score_b: b.goals,
    match_stats: {match_id:id, match_date:time, match_type:40, player_a:job.home, player_b:job.away,a,b}
  };
}

const same = (a,b) => a.length === b.length && a.every((id,i) => id === b[i]);
const fromHead = head => ({ids: head, end: head.length < listLimit});

function mergeHead(previous, head) {
  if (!previous || head.length < listLimit) return fromHead(head);
  const shift = head.indexOf(previous.ids[0]);
  if (shift < 0 || !same(head.slice(shift), previous.ids.slice(0,head.length-shift))) return fromHead(head);
  return {ids:[...head.slice(0,shift), ...previous.ids],end:previous.end};
}

export async function scanOfficial(job, api, parseDate, summarize) {
  const seasonStart = parseDate(job.started_at);
  // Keep the pre-patch cache key for primary-only fixtures.
  const group=(primary,extra)=>[...new Set([primary,...(extra??[])])];
  const homeAccounts=group(job.home_ouid,job.home_extra);
  const awayAccounts=group(job.away_ouid,job.away_extra);
  const accounts=[...homeAccounts,...awayAccounts];
  const key=ids=>ids.length===1?ids[0]:ids;
  const identity = JSON.stringify([job.home,job.away,key(homeAccounts),key(awayAccounts),job.home_score,job.away_score,seasonStart]);
  const scopeKey = job.season_id>4 ? JSON.stringify([job.season_id,job.fixture_id,job.version_at]) : null;
  const previous = job.scans?.v2?.identity === identity && (!scopeKey || job.scans.v2.scopeKey===scopeKey) ? job.scans.v2 : null;
  const details = Object.assign(Object.create(null),previous?.details);
  if (accounts.some(id=>typeof id!=='string'||!id.trim()) || accounts.length!==new Set(accounts).size || !seasonStart) {
    return {candidates:[], scans:{v2:{identity,complete:false,...(scopeKey?{scopeKey,reason:"missing_search_identity"}:{})}}, scanDiagnostics:{reason:'missing_search_identity'}};
  }
  async function page(ouid, offset = 0) {
    try {
      const ids = await api('/fconline/v1/user/match?ouid='+encodeURIComponent(ouid)+'&matchtype=40&offset='+offset+'&limit='+listLimit);
      return Array.isArray(ids) && ids.length <= listLimit && ids.every(validId) && new Set(ids).size === ids.length ? ids : null;
    } catch {
      return null;
    }
  }

  // The account endpoint lists most recently played matches first. Include the
  // first pre-season record as the boundary, or read until the list is exhausted.
  function scope(feed) {
    const boundary = feed.ids.findIndex(id => details[id]?.time < seasonStart);
    return boundary < 0 ? feed.ids : feed.ids.slice(0,boundary+1);
  }
  function covered(feed) {
    const ids = scope(feed);
    return (feed.end || ids.length < feed.ids.length || details[ids.at(-1)]?.time < seasonStart)
      && ids.every(id => Object.hasOwn(details,id));
  }

  const heads = await Promise.all(accounts.map(ouid => page(ouid)));
  const pagesOK = heads.map(Boolean);
  let listRequestFailed = !pagesOK.every(Boolean), pageGap = false;
  const feeds = await Promise.all(heads.map(async (head,i) => {
    const old = previous?.feeds?.[i];
    if (!head) return old || {ids:[],end:false};
    const feed = mergeHead(old,head);
    if (feed.end || covered(feed)) return feed;
    // Overlap the previous page so an offset shift can never silently skip a match.
    const next = await page(accounts[i],feed.ids.length-1);
    if (!next) { listRequestFailed = true; pagesOK[i] = false; return feed; }
    if (next[0] !== feed.ids.at(-1) || next.slice(1).some(id => feed.ids.includes(id))) {
      pageGap = true;
      pagesOK[i] = false;
      return fromHead(head);
    }
    return {ids:[...feed.ids,...next.slice(1)],end:next.length < listLimit};
  }));

  const home=feeds.slice(0,homeAccounts.length).flatMap(scope);
  const away=feeds.slice(homeAccounts.length).flatMap(scope);
  const awayIds = new Set(away);
  // Check shared sightings first, then look at both feeds for one-sided API delays.
  const ids = [...new Set([...home.filter(id=>awayIds.has(id)), ...home, ...away])];
  let calls = 0, detailRequestFailed = false;
  const attempted = new Set();
  while (calls < detailLimit) {
    const batch = [...new Set(feeds.flatMap(scope))].filter(id=>!Object.hasOwn(details,id) && !attempted.has(id));
    const needed = new Set(batch);
    const next = ids.filter(id=>needed.has(id)).slice(0,Math.min(7,detailLimit-calls));
    if (!next.length) break;
    calls += next.length;
    await Promise.all(next.map(async id => {
      attempted.add(id);
      try {
        const raw = await api('/fconline/v1/match-detail?matchid='+encodeURIComponent(id));
        const time = parseDate(raw?.matchDate);
        const candidate = classify(raw,{...job,seasonStart,homeAccounts,awayAccounts},id,time,summarize);
        if (candidate !== null) details[id] = {time,candidate};
      } catch {
        detailRequestFailed = true;
        // A missing detail cannot establish that the official candidate is unique.
      }
    }));
  }

  const coveredScope = feeds.every(covered);
  let complete = pagesOK.every(Boolean) && coveredScope;
  if (complete) {
    const checked = await Promise.all(accounts.map(ouid => page(ouid)));
    listRequestFailed = checked.some(head => !head);
    complete = checked.every((head,i) => head && same(head,heads[i]));
  }
  const activeIds = [...new Set(feeds.flatMap(scope))];
  const candidates = activeIds.map(id=>details[id]?.candidate).filter(Boolean)
    .sort((a,b)=>b.match_date.localeCompare(a.match_date));
  // Do not keep obsolete account pages or pre-season details after the boundary.
  const active = new Set(activeIds);
  for (const id of Object.keys(details)) if (!active.has(id)) delete details[id];
  const detailProgress = activeIds.some(id => Object.hasOwn(details,id) && !Object.hasOwn(previous?.details || {},id));
  const rangeProgress = feeds.some((feed,i) => {
    const old = previous?.feeds?.[i];
    if (!old?.ids.length) return feed.ids.length > 0 || (feed.end && !old?.end);
    const oldTail = feed.ids.indexOf(old.ids.at(-1));
    return oldTail >= 0 && (oldTail < feed.ids.length-1 || (feed.end && !old.end));
  });
  const continueNextCron = !complete && pagesOK.every(Boolean) && !listRequestFailed &&
    !detailRequestFailed && (rangeProgress || detailProgress);
  const reason = complete ? 'scope_complete' : listRequestFailed ? 'list_request_failed' :
    pageGap ? 'page_overlap_changed' : detailRequestFailed ? 'detail_request_failed' :
    coveredScope ? 'list_head_changed' : 'scope_incomplete';
  return {candidates, scans:{v2:{identity,feeds,details,complete,...(scopeKey?{scopeKey,reason}:{}),continue_next_cron:continueNextCron,
    failed:heads.every(head=>head===null)}}, scanDiagnostics:{reason,rangeProgress,detailProgress,
    detailCalls:calls,unverifiedDetails:activeIds.filter(id=>!Object.hasOwn(details,id)).length}};
}
