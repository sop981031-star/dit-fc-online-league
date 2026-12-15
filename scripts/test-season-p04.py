"""Run from repo root with Playwright, Chromium and the local Supabase UMD bundle. No live traffic."""
from pathlib import Path
from urllib.parse import urlparse
from itertools import combinations
from playwright.sync_api import sync_playwright
import json, shutil, os

names=list("ABCDEFGH")
seasons=[dict(season_id=i,participants=names,status='active' if i==6 else 'completed',
              rules=dict(ucl=4,uel=4,supercup=True),revision=1,season_name=f'시즌 {i}') for i in (4,5,6)]
def games(s):
    return [dict(id=i+100*s,season_id=s,home=a,away=b,phase='regular',slot=str(i),
                 home_score=1 if i<s else None,away_score=0 if i<s else None,
                 updated_at='2026-12-10') for i,(a,b) in enumerate(combinations(names,2))]
def serve(route):
    req=route.request
    u=urlparse(req.url)
    if u.hostname=='127.0.0.1':
        f=Path(u.path[1:] or 'index.html')
        if f.is_file() and f.resolve().is_relative_to(Path.cwd()):return route.fulfill(path=f)
    if u.hostname=='cdn.jsdelivr.net':
        return route.fulfill(path='node_modules/@supabase/supabase-js/dist/umd/supabase.js')
    if u.path.startswith('/rest/'):
        if req.method=='OPTIONS':return route.fulfill(status=204,headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info,accept-profile,content-profile,prefer,range','Access-Control-Allow-Methods':'GET, POST, OPTIONS'})
        key=u.path.split('/')[-1]
        value=[]
        if key=='v144_seasons':
            value=seasons[:1] if 'season_id=eq.4' in u.query else seasons
        if key=='v144_matches':value=games(4)
        if key=='dfl_honours':
            value=[dict(season=6,regular='B',cups={},awards={}),
                   dict(season=5,regular='A',cups=dict(ucl='B'),awards=dict(goals=[dict(owner='B',goals=9)]*2))]
        if key=='dfl_season_awards':
            target=json.loads(req.post_data)['p_season']
            options=dict(goals=[dict(owner='A',goals=7,rank=1)],ballon=[dict(owner='B',person=20,count=6,score=8,average=7.7,titleBonus=0,rank=1)],
                         bestxi=dict(season=target,players=[],status='live'),yashin=dict(season=target,minimum_games=6,players=[],unqualified=[]))
            value=dict(season=target,awards={k:v for k,v in options.items() if seasons[target-4]['rules'].get(k)})
            if target==5:value.update(settlement='final',held=[])
        if key=='dfl_season_stats':
            value=dict(season=json.loads(req.post_data)['p_season'],coverage=dict(linked=0,covered=0),rows=[])
            if value['season']==5:value.update(career=dict(place=2,titles=['uel'],awards=['goals'],pending=False))
        if key=='dfl_competition':
            target=json.loads(req.post_data)['p_season'] or 6
            value=dict(catalog=seasons,season=seasons[target-4],matches=games(target))
        if isinstance(value,list) and value and 'object' in req.headers.get('accept',''):value=value[0]
        return route.fulfill(json=value,headers={'Access-Control-Allow-Origin':'*'})
    route.abort()

with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.getenv('CHROMIUM') or shutil.which('chromium'),args=['--no-sandbox','--disable-gpu','--no-zygote','--single-process'])
    for width in (390,1280):
        t=b.new_page(viewport={'width':width,'height':850},service_workers='block')
        t.route('**/*',serve)
        t.route_web_socket('**/*',lambda socket:None)
        errors=[]
        t.on('pageerror',lambda e:errors.append(str(e)))
        t.set_default_timeout(3500)
        t.goto('http://127.0.0.1:8173/#/league/current',wait_until='domcontentloaded')
        root=t.locator('#dflCompetition.active')
        root.locator('h2').wait_for()
        assert '6 / 28' in root.inner_text(),root.inner_text()
        t.locator('#leagueYear').select_option('season5')
        root.get_by_text('시즌 5 · 리그 홈',exact=True).wait_for()
        assert '5 / 28' in root.inner_text()
        for title in ('순위표','일정·결과','컵대회'):
            t.locator('#v140Sub button').get_by_text(title,exact=True).click()
            root.get_by_text('시즌 5 · '+title,exact=True).wait_for()
            assert '현재 운영 시즌 6' in root.inner_text()
            assert not root.locator('input,button:not([data-rank])').count()
            assert root.locator('[data-rank]').all_text_contents()==(['팀 순위','선수 세부 기록'] if title=='순위표' else [])
        for route,selector in [('season4','#v144Panel'),('home','#home.active'),('season2','#dflLegacyArchive.active'),('season1','#dflLegacyArchive.active')]:
            t.locator('#leagueYear').select_option(route)
            t.locator(selector).wait_for()
        t.locator('#v140Nav [data-v140-main=league]').click()
        root.get_by_text('시즌 6 · 리그 홈',exact=True).wait_for()
        t.locator('#v140Nav [data-v140-main=home]').click()
        t.locator('#grandResults').get_by_text('시즌 6 · 리그 홈',exact=True).wait_for()
        t.goto('http://127.0.0.1:8173/#/league/season6/standings')
        root.get_by_text('시즌 6 · 순위표',exact=True).wait_for()
        assert root.locator('tbody tr').count()==8
        assert t.evaluate('document.documentElement.scrollWidth<=innerWidth')
        t.evaluate("window.v143Navigate('league','season5');window.v143Navigate('league','season1')")
        t.wait_for_timeout(150)
        assert t.locator('#dflLegacyArchive.active').is_visible()
        seasons[2]['rules']=dict(ucl=0,uel=4,supercup=False)
        t.evaluate("window.v143Navigate('league','season6/standings')")
        root.get_by_text('유로파리그 1~4위',exact=True).wait_for()
        assert root.locator('tr[data-zone=uel]').count()==4
        assert root.locator('tr[data-zone=ucl]').count()==0
        t.evaluate("window.v143Navigate('league','season6/cups')")
        root.get_by_text('시즌 6 · 컵대회',exact=True).wait_for()
        assert '챔피언스리그' not in root.inner_text() and '슈퍼컵' not in root.inner_text()
        seasons[2]['rules']=dict(ucl=0,uel=0,supercup=False)
        t.evaluate("window.v143Navigate('league','season6/cups')")
        root.get_by_text('시즌 6 · 리그 홈',exact=True).wait_for()
        assert '컵대회' not in t.locator('#v140Sub').inner_text()
        seasons[2]['rules']=dict(ucl=4,uel=4,supercup=True)
        root.locator('h2').wait_for()
        t.evaluate("window.v143Navigate('league','season6/standings')")
        root.locator('[data-rank=stats]').click()
        root.get_by_text('집계된 기록이 없습니다.',exact=True).wait_for()
        assert not root.locator('[data-rank=awards]').count()
        seasons[2]['rules'].update(goals=True,ballon=True,yashin=True,bestxi=True)
        t.evaluate("window.v143Navigate('league','season6/overview')")
        root.locator('[data-award=goals]').wait_for()
        assert 'A 7' in root.inner_text()
        t.evaluate("window.v143Navigate('league','season6/standings')")
        root.locator('[data-rank=awards]').click()
        for key,label in [('goals','참가자 누적 득점'),('ballon','TOP 10'),('yashin','시즌 6 정규리그'),('bestxi','Team of the Season')]:
            root.locator('[data-award='+key+']').click()
            root.get_by_text(label,exact=False).first.wait_for()
        seasons[2]['rules']=dict(ucl=4,uel=4,supercup=True)
        t.evaluate('''async()=>{
          const section=document.createElement('section');
          section.id='profile-test';document.body.append(section);
          (await import('/advanced-stats-ui.mjs')).squad(section,'A',async()=>({rows:[],coverage:{}}),async()=>({names:new Map()}));
        }''')
        picker=t.locator('#profile-test select')
        for season in ['6','5','4']:
            if season!='6': picker.select_option(season)
            t.locator('#profile-test .dfl-squad-head').wait_for(timeout=5000)
            assert picker.input_value()==season
            if season=='5':
                t.get_by_text('정규리그 2위 · 유로파리그 우승 · 득점왕',exact=True).wait_for()
        seasons[1]['rules']['goals']=True
        t.evaluate("window.v143Navigate('league','season5/overview')")
        root.get_by_text('시즌 종료 · 최종 확정',exact=True).wait_for()
        seasons[1]['rules'].pop('goals')
        t.evaluate("window.v143Navigate('hall')")
        t.evaluate("window.dflOpenHall()")
        t.locator('[data-dfl-hall-season="5"]').click(timeout=4000)
        hall=t.locator('#halloffame')
        assert hall.get_by_text('시즌 5 · 득점왕 · B · 9골',exact=True).count()==1
        assert hall.get_by_text('시즌 5 · 챔피언스리그 우승 · B',exact=True).is_visible()
        t.locator('[data-dfl-hall-season="6"]').click()
        assert hall.get_by_text('시즌 6 · 정규리그 우승 · B',exact=True).is_visible()
        assert '득점왕' not in hall.locator('section.v144-card').last.inner_text()
        t.evaluate("DFLHonours.profile(cloudClient,'B',document.querySelector('#profile-test'))")
        assert t.locator('#profile-test').get_by_text('시즌 5 · 득점왕 · B · 9골',exact=True).count()==1
        assert not errors,errors
        print('PASS browser',width,'S1–S6, selected vs active')
        # Keep contexts alive for single-process CI Chromium.
    b.close()
