import json, math, collections, numpy as np, re, sys
S = '/tmp/claude-0/s/748655264595/scratchpad/'
R = json.load(open(S + 'own-rows.json')); F = json.load(open(S + 'field.json'))
CORR = {'DST-QB|opp': -0.373, 'QB-WR|same': 0.246, 'QB-QB|opp': 0.219, 'QB-TE|same': 0.215, 'DST-K|same': 0.213, 'DST-K|opp': -0.198, 'DST-DST|opp': -0.18, 'DST-QB|same': -0.179, 'DST-RB|opp': -0.125, 'DST-WR|opp': -0.096, 'K-K|opp': -0.087, 'DST-TE|same': -0.071, 'QB-WR|opp': 0.067, 'DST-WR|same': -0.067, 'QB-RB|opp': 0.066, 'QB-TE|opp': 0.065, 'DST-TE|opp': -0.059, 'K-WR|same': 0.051, 'QB-RB|same': 0.047, 'K-RB|opp': -0.043, 'K-RB|same': 0.04, 'K-TE|same': -0.036, 'K-QB|same': 0.028, 'RB-RB|same': -0.027, 'RB-TE|same': -0.025, 'WR-WR|opp': 0.025, 'K-TE|opp': 0.022, 'RB-RB|opp': -0.022}
slates = json.load(open(S + 'slates.json'))
TEAMS = {'SF@LAC': ('SF', 'LAC'), 'CHI@BUF': ('CHI', 'BUF'), 'DET@MIN': ('DET', 'MIN')}
ENTRIES = 15
rng = np.random.default_rng(7)

def own_model(train_games):
    tr = [r for r in R if r['game'] in train_games]
    def feats(r, mx): return [1.0, r['proj'] / mx, (r['proj'] / mx) ** 2, r['pos'] == 'QB', r['pos'] == 'K', r['pos'] == 'DST', r['proj'] / max(r['salary'], 1000) * 1000]
    lg = lambda p: math.log(min(max(p, .003), .97) / (1 - min(max(p, .003), .97)))
    X = np.array([feats(r, max(x['proj'] for x in tr if x['game'] == r['game'])) for r in tr], float); y = np.array([lg(r['flex']) for r in tr])
    wf = np.linalg.lstsq(X, y, rcond=None)[0]
    return lambda r, mx: 1 / (1 + math.exp(-float(np.dot(wf, np.array(feats(r, mx), float))))), 3.75

for g, (away, home) in TEAMS.items():
    s = next(x for x in slates if x['season'] == 2026 and x['week'] == 15 and x['home'] == home and x['away'] == away)
    rows = {r['name']: r for r in R if r['game'] == g}
    byname = {}
    for r in rows.values():
        p = next((q for q in s['pool'] if abs(q['points'] - r['proj']) < 1e-9 and q['pos'] == r['pos']), None)
        if p: byname[r['name']] = p
    names = list(byname); idx = {n: i for i, n in enumerate(names)}
    P = [byname[n] for n in names]
    # correlated sims
    n = len(P); C = np.eye(n)
    for i in range(n):
        for j in range(n):
            if i != j:
                a, b = sorted([P[i]['pos'], P[j]['pos']]); C[i, j] = CORR.get(f"{a}-{b}|{'same' if P[i]['team']==P[j]['team'] else 'opp'}", 0)
    w, V = np.linalg.eigh(C); C = V @ np.diag(np.maximum(w, 1e-6)) @ V.T
    L = np.linalg.cholesky(C)
    mu = np.array([p['points'] for p in P]); sd = np.array([p['sd'] for p in P])
    Z = rng.standard_normal((2000, n)) @ L.T
    sims = np.maximum(mu + sd * Z, 0)
    # candidate pool = the field's unique lineups made only of matched players; actual score from the contest
    cnt = collections.Counter(); actual = {}
    for pts, cpt, flex in F[g]['lineups']:
        k = (cpt, tuple(sorted(flex))); cnt[k] += 1; actual[k] = pts
    cands = [k for k in cnt if k[0] in idx and all(p in idx for p in k[1]) and len(k[1]) == 5 and rows[k[0]]['pos'] not in ('K', 'DST')]  # no K/DST captains, as in the builder
    A = np.zeros((len(cands), n))
    for ci, (cpt, fl) in enumerate(cands):
        A[ci, idx[cpt]] += 1.5
        for p in fl: A[ci, idx[p]] += 1
    proj = A @ mu
    simscore = A @ sims.T   # cands x sims
    # predicted ownership from the other two games -> predicted copies
    ownf, b = own_model([x for x in TEAMS if x != g])
    mx = max(r['proj'] for r in rows.values())
    flexo = {nm: ownf(rows[nm], mx) for nm in names}
    cp = [nm for nm in names if rows[nm]['pos'] not in ('K', 'DST')]
    z = np.array([b * rows[nm]['proj'] / mx for nm in cp]); e = np.exp(z - z.max()); e /= e.sum()
    cpto = {nm: 0.0 for nm in names}; cpto.update(dict(zip(cp, e)))
    N = F[g]['N']
    dupes = np.array([N * cpto[c] * np.prod([flexo[p] for p in fl]) for c, fl in cands])
    allpts = np.sort(np.array([x[0] for x in F[g]['lineups']]))[::-1]
    rank_of = lambda pts: int(np.searchsorted(-allpts, -pts, side='left')) + 1
    def pick(weight, exposure=0.5):
        best = simscore.max(axis=0)
        near = simscore >= 0.95 * best
        covered = np.zeros(sims.shape[0], bool); chosen = []; expo = collections.Counter()
        order_tiebreak = proj
        for _ in range(ENTRIES):
            gain = (near & ~covered).sum(axis=1) * weight
            for ci in np.argsort(-(gain + 1e-6 * order_tiebreak)):
                c, fl = cands[ci]
                if ci in chosen or any(expo[p] >= exposure * ENTRIES for p in (c,) + fl): continue
                chosen.append(ci); covered |= near[ci]; expo.update((c,) + fl); break
        return chosen
    strategies = {
        'highest projection': list(np.argsort(-proj)[:ENTRIES]),
        'simulation (current)': pick(np.ones(len(cands))),
        'sim, dupe penalty': pick(1 / (1 + dupes)),
        'sim, strong dupe pen.': pick(1 / (1 + dupes) ** 2),
    }
    print(f"\n{g}: {N} entries, {len(cands)} field lineups usable, cash line ~top {100*F[g]['N'] and 24}%")
    for name, ch in strategies.items():
        rk = sorted(rank_of(actual[cands[ci]]) for ci in ch)
        copies = [cnt[cands[ci]] for ci in ch]
        print(f"  {name.ljust(22)} best rank {rk[0]:6d} ({100*rk[0]/N:5.2f}%) | top 1%: {sum(r <= N*0.01 for r in rk):2d} | top 10%: {sum(r <= N*0.1 for r in rk):2d} | actual copies avg {np.mean(copies):5.1f} | captains {collections.Counter(cands[ci][0] for ci in ch).most_common(3)}")
    mine = sorted(m[0] for m in F[g]['mine'])
    print(f"  {'your actual entries'.ljust(22)} best rank {mine[0]:6d} ({100*mine[0]/N:5.2f}%) | top 1%: {sum(r <= N*0.01 for r in mine):2d} | top 10%: {sum(r <= N*0.1 for r in mine):2d}")
