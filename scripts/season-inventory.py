"""Run from repository root. Line index of tracked season references, including legacy and tests."""
import pathlib,re,subprocess
files=subprocess.check_output(['git','ls-files'],text=True).splitlines()
out=['# P01 시즌 참조 색인','','숫자는 파일 내 행 번호다. 한 행이 여러 분류에 포함될 수 있다. 명칭·스타일·주석도 포함하므로 실제 변경 대상은 본문 분석을 따른다.','','| 파일 | S4 직접 후보 | 시즌·상태·경기 참조 전체 |','|---|---|---|']
fixed=r's4[_./-]|\bs4\b|(?:season|시즌)(?:_?id)?[^\w\n]{0,12}4\b|season4|시즌4|v14[489]'
scope=fixed+r'|season|시즌|fixture|v12[47]|archive|playoffs|cup_detail|official|match_key|league_availability|media_news'
def ranges(nums):
    groups=[]
    for n in nums:
        if groups and groups[-1][-1]==n-1:groups[-1].append(n)
        else:groups.append([n])
    return ', '.join(str(g[0])+(('-'+str(g[-1])) if len(g)>1 else '') for g in groups) or '—'
for f in files:
    if pathlib.Path(f).suffix not in '.js .ts .mjs .html .sql .css .json .webmanifest .yml .yaml'.split():continue
    lines=pathlib.Path(f).read_text().splitlines()
    def hits(pattern):return ranges(i for i,l in enumerate(lines,1) if re.search(pattern,l,re.I))
    if hits(scope)!='—':out.append(f'| {f} | {hits(fixed)} | {hits(scope)} |')
pathlib.Path('docs/season-index.md').write_text('\n'.join(out)+'\n')
