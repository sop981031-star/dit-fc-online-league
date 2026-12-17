"""Isolated browser QA. Requires Playwright, Chromium, and Supabase UMD bundle.
Set DFL_QA_SUPABASE_BUNDLE to a local bundle path; every HTTP request is intercepted.
Run from the repo root: python scripts/test-profile-fixtures.py
"""
from pathlib import Path
from urllib.parse import urlparse, parse_qs
import os, shutil, json
from playwright.sync_api import sync_playwright

bundle=Path(os.environ.get('DFL_QA_SUPABASE_BUNDLE','node_modules/@supabase/supabase-js/dist/umd/supabase.js'))
assert bundle.is_file(), 'Supply a local Supabase UMD bundle'
names=['최익재','박성욱','송석현','정동빈','박진용','강석규','신현식','정민우']
owner, opponent=names[:2]
seasons=[]
games={}
def setup(sid, status):
    global seasons,games
    seasons=[dict(season_id=4,season_name='SEASON 4',status='completed' if sid!=4 else status,participants=names),
             *([dict(season_id=sid,season_name='SEASON '+str(sid),status=status,participants=names,
                     rules=dict(ucl=4,uel=4,supercup=True))] if sid!=4 else [])]
    def match(n,phase,slot,a,b,x=None,y=None):
        return dict(id=sid*100+n,season_id=sid,phase=phase,slot=slot,home=a,away=b,home_score=x,away_score=y,updated_at='2026-12-16')
    games={4:[],sid:[match(1,'regular','0001',owner,opponent,0,0),
                   match(2,'regular','0002',names[2],owner),
                   match(3,'regular','0003',owner,names[3]),
                   match(4,'regular','0004',names[3],names[4]),
                   match(5,'ucl','sf1',owner,names[4]),
                   match(6,'uel','final',owner,names[5],2,1),
                   match(7,'supercup','final',owner,'TBD'),
                   match(8,'regular','0008',owner,names[6],4,3)]}
    if status!='playoffs':games[sid]=[x for x in games[sid] if x['phase']=='regular']

def serve(route):
    req=route.request;u=urlparse(req.url);q=parse_qs(u.query)
    if u.hostname=='127.0.0.1':
        f=Path(u.path[1:] or 'index.html')
        if f.is_file() and f.resolve().is_relative_to(Path.cwd()):return route.fulfill(path=f)
    if u.hostname=='cdn.jsdelivr.net':return route.fulfill(path=bundle)
    headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info,accept-profile,content-profile,prefer,range','Access-Control-Allow-Methods':'GET, POST, OPTIONS'}
    if req.method=='OPTIONS':return route.fulfill(status=204,headers=headers)
    if u.path.startswith('/rest/'):
        key=u.path.split('/')[-1];value=[]
        if key=='v144_seasons':
            value=[s for s in seasons if s['season_id']==4] if q.get('season_id')==['eq.4'] else list(reversed(seasons))
            if q.get('season_id',[''])[0].startswith('eq.'):value=[s for s in seasons if s['season_id']==int(q['season_id'][0].split('.')[-1])]
        if key=='v144_matches':
            sid=int(q.get('season_id',['eq.4'])[0].split('.')[-1]);value=games.get(sid,[])
        if key=='v1461_players':value=[dict(player_name=n,active=True) for n in names]
        if key=='dfl_competition':
            target=json.loads(req.post_data)['p_season'] or seasons[-1]['season_id']
            value=dict(catalog=seasons,season=next(s for s in seasons if s['season_id']==target),matches=games[target])
        if isinstance(value,list) and 'object' in req.headers.get('accept',''):
            value=value[0] if value else None
        return route.fulfill(json=value,headers=headers)
    route.abort()

with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.getenv('CHROMIUM') or shutil.which('chromium'),args=['--no-sandbox','--disable-gpu'])
    for width in (390,1280):
        for sid,status in ((4,'active'),(5,'playoffs')):
            setup(sid,status)
            t=b.new_page(viewport={'width':width,'height':850},service_workers='block')
            t.route('**/*',serve);t.route_web_socket('**/*',lambda socket:None)
            errors=[];t.on('pageerror',lambda e:errors.append(str(e)))
            t.set_default_timeout(7000)
            t.goto('http://127.0.0.1:8173/#/players',wait_until='domcontentloaded')
            t.locator('[data-v140-player="'+owner+'"]').click()
            root=t.locator('#v142Career .dfl-profile-fixtures')
            root.wait_for()
            assert root.locator('li').count()==(3 if sid==5 else 2),root.inner_text()
            assert 'MATCH #0002' in root.inner_text()
            assert 'TBD' not in root.inner_text() and opponent not in root.inner_text()
            if sid==5:assert '챔피언스리그' in root.inner_text() and '준결승 1' in root.inner_text()
            assert t.evaluate('document.documentElement.scrollWidth<=innerWidth')
            assert root.evaluate('(e)=>e.scrollWidth<=e.clientWidth+1')
            # Exact fixture navigation through both season implementations.
            root.locator('.dfl-profile-fixture-link').first.click()
            target=t.locator(f'#fixtures.active [data-v147-official="{sid*100+2}"]' if sid==4 else f'#dflCompetition.active [data-fixture-id="{sid*100+2}"]')
            target.wait_for()
            target.locator('xpath=self::*[contains(@class,"dfl-profile-fixture-target")]').wait_for()
            assert t.locator('#profileOverlay').is_hidden()
            assert t.evaluate('location.hash')==f'#/league/season{sid}/matches'
            # Reopen and validate opponent profile link.
            t.evaluate(f'window.renderProfile({json.dumps(owner)})')
            root.wait_for()
            root.locator('[data-profile="'+names[2]+'"]').click()
            assert t.locator('#profileName').inner_text()==names[2]
            # Result registered in test data and reopened profile: no pending row.
            games[sid][1].update(home_score=0,away_score=0)
            if sid==4:t.evaluate('window.dflReloadOfficialResults()')
            t.evaluate(f'window.renderProfile({json.dumps(owner)})')
            root.wait_for()
            assert names[2] not in root.inner_text()
            # Keep the same profile open through a result reset and re-registration.
            def refresh():
                if sid==4:t.evaluate('window.dflReloadOfficialResults()')
                else:t.evaluate("window.dispatchEvent(new Event('focus'))")
            games[sid][1].update(home_score=None,away_score=None)
            refresh()
            restored=root.locator('[data-profile="'+names[2]+'"]')
            restored.wait_for()
            games[sid][1].update(home_score=1,away_score=0)
            refresh()
            restored.wait_for(state='detached')
            # Historical season never shows pending fixtures.
            picker=t.locator('#v142Career select')
            if sid==5:
                picker.select_option('4')
                t.locator('#v142Career .dfl-profile-season h3').get_by_text('시즌 4 정규리그').wait_for()
                assert root.count()==0
            # Close all remaining fixtures and check empty state on refresh.
            for m in games[sid]:
                if m['home'] in names and m['away'] in names:m.update(home_score=1,away_score=0)
            if sid==4:t.evaluate('window.dflReloadOfficialResults()')
            t.evaluate(f'window.renderProfile({json.dumps(owner)})')
            root.get_by_text('현재 확정된 잔여 일정이 없습니다.').wait_for()
            assert root.locator('li').count()==0
            print('PASS',width,'season',sid,status,'pending, exact navigation, opponent, results, historical/empty')
            assert not errors,errors
            t.close()
    b.close()
