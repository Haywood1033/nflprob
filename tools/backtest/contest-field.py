import csv, sys, collections, re, json
U = sys.argv[1] if len(sys.argv) > 1 else './'  # folder with the contest-standings CSVs
FILES = {'SF@LAC': 'e51a1865-contest-standings-198824627.csv', 'CHI@BUF': 'ef11e31a-contest-standings-198839828.csv', 'DET@MIN': '4ef73445-contest-standings-198946262.csv'}
ME = 'haywood1033'
out = {}
def parse(lineup):
    parts = re.split(r'\s*(CPT|FLEX)\s+', ' ' + lineup.strip())
    cpt = None; flex = []
    for i in range(1, len(parts) - 1, 2):
        if parts[i] == 'CPT': cpt = parts[i + 1].strip()
        else: flex.append(parts[i + 1].strip())
    return cpt, flex
for game, f in FILES.items():
    rows = list(csv.DictReader(open(U + f, encoding='utf-8-sig')))
    entries = [r for r in rows if r['Lineup']]
    N = len(entries)
    cptC = collections.Counter(); flexC = collections.Counter(); dup = collections.Counter()
    fpts = {}
    for r in rows:
        if r['Player']: fpts[(r['Player'], r['Roster Position'])] = (float(r['FPTS'] or 0), r['%Drafted'])
    lineups = []
    for r in entries:
        cpt, flex = parse(r['Lineup'])
        if not cpt: continue
        cptC[cpt] += 1
        for p in flex: flexC[p] += 1
        key = cpt + '|' + ','.join(sorted(flex)); dup[key] += 1
        lineups.append({'rank': int(r['Rank']), 'pts': float(r['Points']), 'name': r['EntryName'], 'cpt': cpt, 'flex': flex, 'key': key})
    mine = [l for l in lineups if l['name'].startswith(ME)]
    print(f'\n===== {game}: {N} entries, winner {lineups[0]["pts"]} ({lineups[0]["cpt"]} CPT)')
    print('field captains:', ', '.join(f'{p} {100*c/N:.1f}%' for p, c in cptC.most_common(8)))
    win = lineups[0]
    print('winning captain', win['cpt'], f'owned {100*cptC[win["cpt"]]/N:.1f}% as CPT', '| winning lineup dupes', dup[win['key']])
    pts = sorted(l['pts'] for l in lineups)
    q = lambda x: pts[int(len(pts) * x)]
    print('field score percentiles: 50%', q(.5), '90%', q(.9), '99%', q(.99), '99.9%', q(.999), 'top', pts[-1])
    if mine:
        print(f'my {len(mine)} entries: best rank {min(l["rank"] for l in mine)} ({100*min(l["rank"] for l in mine)/N:.1f}%)')
        mc = collections.Counter(l['cpt'] for l in mine); mf = collections.Counter(p for l in mine for p in l['flex'])
        print('my captains:', ', '.join(f'{p} {c} (field {100*cptC[p]/N:.1f}%)' for p, c in mc.most_common()))
        allp = collections.Counter({p: mc[p] + mf[p] for p in set(mc) | set(mf)})
        print('my exposure vs field total ownership:', ', '.join(f'{p} {100*c/len(mine):.0f}% (field {100*(cptC[p]+flexC[p])/N:.0f}%)' for p, c in allp.most_common(10)))
        print('my lineups duplicated in field: avg', round(sum(dup[l['key']] for l in mine) / len(mine), 1), 'copies')
    print('field dupes: share of entries with 10+ copies', f'{100*sum(c for c in dup.values() if c>=10)/N:.1f}%')
    out[game] = {'N': N, 'cpt': {p: c / N for p, c in cptC.items()}, 'flex': {p: c / N for p, c in flexC.items()}, 'fpts': {f'{k[0]}|{k[1]}': v[0] for k, v in fpts.items()},
                 'lineups': [[l['pts'], l['cpt'], l['flex']] for l in lineups], 'mine': [[l['rank'], l['pts'], l['cpt'], l['flex']] for l in mine]}
json.dump(out, open('/tmp/claude-0/s/748655264595/scratchpad/field.json', 'w'))
