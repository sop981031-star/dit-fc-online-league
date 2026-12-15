
window.DIT_SUPABASE_URL = 'https://jksppdozrksoxslhbgjx.supabase.co';
window.DIT_SUPABASE_ANON_KEY = 'sb_publishable_v9ak1CFxZO32lg1MXFTZkg_YJQJUBYm';

// Non-production previews use public reads only. Local integration tests supply a separate test client.
if (location.hostname !== 'dit-fc-online-league.vercel.app') {
  const reads = new Set(['dfl_honours', 'dfl_season_stats', 'dfl_season_awards', 'dfl_competition', 'dfl_s4_sync_status', 'dfl_s4_match_detail', 'dfl_best_xi',
    'dfl_s4_player_totals', 'dfl_s4_ballon_top10', 'dfl_s4_yashin', 'dfl_s4_advanced_stats']);
  const request = window.fetch.bind(window);
  window.fetch = (input, options = {}) => {
    const url = new URL(input.url || input, location.href);
    const method = (options.method || input.method || 'GET').toUpperCase();
    if (url.origin === window.DIT_SUPABASE_URL) {
      const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/);
      const allowed = rpc ? reads.has(rpc[1]) && ['GET','POST'].includes(method)
        : method === 'GET' && /^\/(rest\/v1\/[a-z0-9_]+$|storage\/v1\/object\/public\/)/.test(url.pathname);
      if (!allowed) return Promise.resolve(Response.json({message:'Preview에서는 운영 데이터 변경이 제한됩니다.'},{status:403}));
    }
    return request(input, options);
  };
}
