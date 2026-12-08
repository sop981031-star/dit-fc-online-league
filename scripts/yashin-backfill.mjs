// Dry run by default. --apply is reserved for the approved database rollout.
import { readFile } from 'node:fs/promises';
import { projectGoalkeepers } from '../supabase/functions/_shared/yashin.mjs';

const args = process.argv.slice(2);
const apply = args.length === 1 && args[0] === '--apply';
const manifest = args.length === 2 && args[0] === '--manifest' ? args[1] : null;
if (args.length && !apply && !manifest) {
  console.error('Usage: node scripts/yashin-backfill.mjs [--apply | --manifest <read-only-targets.json>]');
  process.exit(2);
}

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, NEXON_OPEN_API_KEY } = process.env;
if (!NEXON_OPEN_API_KEY || (!manifest && (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY))) {
  console.error('Set NEXON_OPEN_API_KEY, and set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY when using the RPC manifest.');
  process.exit(2);
}
const endpoint = manifest ? null : new URL(SUPABASE_URL);
if (endpoint && endpoint.protocol !== 'https:' && !['127.0.0.1','localhost'].includes(endpoint.hostname)) {
  console.error('HTTPS is required for hosted Supabase.');
  process.exit(2);
}

async function rpc(name, body = {}) {
  const response = await fetch(new URL('/rest/v1/rpc/'+name, endpoint),{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{apikey:SUPABASE_SERVICE_ROLE_KEY,Authorization:'Bearer '+SUPABASE_SERVICE_ROLE_KEY,
      'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  if (!response.ok) throw Error('Supabase HTTP '+response.status);
  return response.json();
}

async function fetchMatch(matchId) {
  const url = new URL('https://open.api.nexon.com/fconline/v1/match-detail');
  url.searchParams.set('matchid',matchId);
  const response = await fetch(url,{
    redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{'x-nxopen-api-key':NEXON_OPEN_API_KEY}
  });
  if (!response.ok) throw Error('Nexon HTTP '+response.status);
  return response.json();
}

function verify(target, match) {
  if (match.matchId !== target.match_id || match.matchType !== 40 || match.matchInfo?.length !== 2) return null;
  const a = match.matchInfo.find(side => side.ouid === target.ouid_a);
  const b = match.matchInfo.find(side => side.ouid === target.ouid_b);
  if (!a || !b || a === b || a.shoot?.goalTotal !== target.score_a || b.shoot?.goalTotal !== target.score_b) return null;
  const projected = [projectGoalkeepers(a),projectGoalkeepers(b)];
  return projected.every(Array.isArray) ? projected : null;
}

try {
  const targets = manifest ? JSON.parse(await readFile(manifest,'utf8')) :
    await rpc('dfl_s4_yashin_backfill_targets');
  if (!Array.isArray(targets)) throw Error('Invalid backfill manifest');
  const seen = new Set();
  const report = [];
  for (const target of targets) {
    const {fixture_id,match_id,ouid_a,ouid_b} = target;
    const result = {fixture_id,match_id};
    report.push(result);
    if (!/^[a-f0-9]{24}$/i.test(match_id) || !ouid_a || !ouid_b || ouid_a === ouid_b || seen.has(match_id)) {
      result.outcome = 'review_manifest';
      continue;
    }
    seen.add(match_id);
    try {
      const projected = verify(target,await fetchMatch(match_id));
      if (!projected) {
        result.outcome = 'review_match_identity_or_score';
        continue;
      }
      const [p_a,p_b] = projected;
      result.gk_status = projected.map(gks => gks.length !== 1 ? 'review_gk_count' :
        gks[0].defending == null || gks[0].rating == null || gks[0].sp_id == null ? 'review_missing_stat' : 'ready');
      result.outcome = !apply ? 'verified_dry_run' :
        await rpc('dfl_s4_apply_yashin_backfill',{p_fixture:fixture_id,p_match:match_id,p_a,p_b}) ?
          'saved' : 'unchanged_link_or_existing';
    } catch (error) {
      result.outcome = /^Nexon HTTP \d+$|^Supabase HTTP \d+$/.test(error.message) ? error.message : 'request_failed';
      if (/^Nexon HTTP (401|403|429)$/.test(error.message)) break;
    }
  }
  console.log(JSON.stringify({mode:apply?'apply':'dry_run',targets:targets.length,report},null,2));
  if (report.length !== targets.length || report.some(row => !['saved','verified_dry_run','unchanged_link_or_existing'].includes(row.outcome)
    || row.gk_status?.some(state => state!=='ready'))) process.exitCode = 1;
} catch (error) {
  console.error(/^Supabase HTTP \d+$/.test(error.message) ? error.message : 'Could not load the backfill manifest.');
  process.exitCode = 1;
}
