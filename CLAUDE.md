# nflprob

NFL prop engine: team model (win probability, implied points), anytime TD, rushing / receiving / passing yards with projected carries and receptions, DFS (Showdown and Classic) with lineup optimizers, season projections and an Accuracy tab with backtest-fitted calibration.

One of the owner's seven sibling apps (cfbprob, golfprob, hrprob, nascarprob, nflprob, nhlprob,
ufcprob), each its own repo and Vercel project, sharing the same stack and design kit.

## Layout

- Data: nflverse (player and team week stats, `games.csv` schedules with named QBs and lines),
  ESPN (schedule, rosters with injury designations).
- `lib/qb-starter.js`: this week's starting QB: nflverse's named QB unless ESPN lists him Out,
  Doubtful or IR, then the healthy roster QB with the most starts. Every tab uses it.
- `lib/roster-pool.js` `statsName()`: ESPN roster name → nflverse stats name (exact, then
  punctuation-insensitive, then suffix-insensitive when unique: ESPN "James Cook III" =
  nflverse "James Cook").
- Scoring models: `lib/td-scoring.js`, `lib/rush-scoring.js` (RB, and the starting QB at 3+
  carries a game), `lib/rec-scoring.js` (WR/TE, and RBs at 2+ targets), `lib/pass-scoring.js`
  (yards; passing TDs `projectPassTds` / `passTdOverChance`, shared with DFS),
  `lib/kicker-scoring.js` (FGs made), `lib/team-scoring.js`; `lib/calibration.js` (fitted calibrations, the 25/75 volume blend).
- DFS: `lib/dfs-projections.js`, `lib/dfs-optimizer.js`, `lib/classic-optimizer.js`.
- Book lines: `lib/espn-props.js` reads ESPN's pre-game player prop lines (core API propBets,
  keyed by ESPN athlete id, matched through the rosters); `lib/prop-ev.js` prices them against the
  model (TD EV; yardage over chance from a normal around the projection). `/api/props?week=N&view=lines`
  shows what the feed returned and what the parser skipped. Game lines prefer ESPN's current line,
  nflverse's file as the fallback (`withEspnLine` in `lib/vegas-lines.js`).
- `docs/golfprob-build-readout.md` used to sit here by mistake; golfprob's notes live in golfprob.
- The README's "Build order" section is out of date (yardage props, DFS and accuracy all exist).

## Open items

- Prop lines: checked on the live feed (Nov 2026). ESPN's propBets (DraftKings) give the line and
  opening line only, no prices; anytime TD items are empty. So yardage shows the book line and the
  model's gap to it, but there is no EV and no anytime TD line. Real EV needs a priced source
  (e.g. a paid odds API with a key); not decided. The weekly snapshot stores each line so the
  Accuracy tab's "Against the book" section measures model miss vs book miss.

- Passing TDs and kickers (Dec 2026). The Passing tab shows projected TDs and the chance of 2+
  (drawer: 1+/2+/3+, season TDs a game, the book's TD line); the Kickers tab
  (`/api/pass-props?view=kickers`, folded in for the 12-function cap) shows each team's kicker,
  projected FGs made and 1+/2+/3+ chances. TD chances: a Poisson on the projection pulled 40%
  toward the league's 1.5 a start (plain Poisson ran too extreme); 820 starts, fit on one season,
  tested on the other, Brier over 1.5 0.2392 -> 0.2362 / 0.2453 -> 0.2409 (flat league rate 0.2475
  / 0.2482). FGs: 864 team-games, a flat league average missed 1.019 a game, the team's last 5 games
  1.08-1.12 (worse than flat), its season average pulled toward the league by 32 games 1.016 /
  1.013 (shipped); implied points, opponent, kicker accuracy, wind: nothing on the other season.
  Poisson matches the real FG spread. So the kicker numbers carry little edge; the page says so.
  Book lines: `pass_tds` (the live feed has "Total Passing Touchdowns (incl. overtime)") and
  `fg_made` markets, priced by `priceCount` in lib/prop-ev.js. DFS kickers (`projectKicker`, `KICKER_SEASON`) now use
  the team's season FG-by-distance and XP rates pulled toward the league by 32 games (was the
  recent window): DK kicker points missed 4.272 -> 3.828 (2025), 3.935 -> 3.659 (2026), 864
  team-games; XPs scaled by implied points added nothing. Lineups not replayed (player-level only).
- Vegas lines in the game numbers (Dec 2026, prompted by CIN@IND wk 16: the team model had the
  Colts 23.5-20.3 and 60% against Bengals -9.5 / 53.5). 436 games 2025-26 (week 3+, leak-free), the
  team model alone vs the closing line: margin missed 9.41 / 10.51 vs 8.83 / 10.08 (2026 / 2025),
  total 11.13 / 10.79 vs 10.19 / 10.13, winner 64.4% vs 65.6%; when 10+ points apart Vegas had the
  winner 5 of 6, the model 2; the model's side of 7+ point total gaps hit 38%. Blend weights fit on
  one season, tested on the other: 90-100% Vegas (win chance 50% one season, 100% the other).
  The Slate card briefly showed the line's numbers as its headline; the owner found that canned
  ("every favorite wins by the line"), then the model-vs-line pair conflicting. Now: the card's
  headline is our team model; the line's implied score is `model.vegas` (drawer: "Line's
  projected score"); the card's bet line (`gameBetText`) is the teaser leg when one qualifies,
  else "Our side: <team> <line> (N pts off)" when the model is 3+ points off the spread, else
  "Our model agrees with the spread"; the drawer gives the record (model side 53% at 3+ off).
  The Accuracy tab's game_winner snapshot records the model again. The props tabs' implied points use the line too
  (`propsGameModel`): passing yards missed 67.97 -> 66.66 (852 QB games), rushing 19.89 -> 19.77
  (2,373), receiving 19.17 -> 19.02 (5,816), anytime TD Brier 0.1447 -> 0.1432 (8,211), each better
  in both seasons. DFS already used the line (lib/dfs-game-context.js). The team model still runs
  where no line is posted yet.
- Rebuilt team model vs the closing line (Dec 2026, tools/backtest/team-model/; 2,355 games 2018-26,
  each predicted only from earlier weeks; settings tuned on 2021-22, judged on 2023-26 with the
  mapping refit on earlier seasons each year). Opponent-adjusted offense / defense ratings (weighted
  ridge on EPA per play and on points, recent games weighted up, last season carried in), the named
  QB's own EPA per dropback vs the team's, home, rest, wind. Margin missed 10.17 vs Vegas 9.63,
  totals 10.59 vs 10.17; its side vs the spread 46-48% at every gap size; blended with the line it
  got weight 0 (0.05 once) in each test season for margin and total. Public team stats don't beat
  the closing line, so game numbers stay on the line (above). Where an edge showed up: 6-point
  teaser legs on closing lines 2018-26: underdogs +1.5 to +2.5 (teased to +7.5 to +8.5) won 298 of
  385 (77.4%; with a total of 49 or less 79.0% of 324; above 73.9% in 8 of 9 seasons), vs 73.9%
  needed for a 2-team teaser at -120 (more at -130); favorites -7.5 to -8.5 won 69.8% (below
  break-even); all legs 70.4%. By total: small dogs with a total of 49 or less 79.0% (324), over 49
  68.9% (61), so only the first is flagged. Slate tab: a "Teaser: <dog> +8.5" badge and a Teaser
  Leg row in the game drawer (`teaserLeg` in lib/vegas-lines.js). Parlay Builder "Teaser" sub-tab
  (`renderTeaserBuilder`, `TEASER_RATES` in app.html): every side of every game not yet started
  with its teased line and the historical win rate of its kind of leg; best 2- and 3-team teasers
  from the flagged legs (one per game); tick legs to build your own (combined = product of rates,
  shown against the 2-team -120 / 3-team +160 break-even).
- ESPN schedule fallback (Dec 2026: ESPN's scoreboard stopped answering the live server; the Slate
  tab showed "No games found" after a deploy emptied its cache). `fetchWeekSchedule` in
  lib/schedule.js falls back to nflverse's games.csv (`scheduleFromNflverse`: ESPN game ids from the
  `espn` column, kickoff from gameday/gametime in New York time, line from the same file), and
  `fetchCurrentWeek` to `currentWeekFromNflverse` (same Tuesday rollover). ESPN-only extras
  (ESPN's live line, rosters, prop lines) still need ESPN.
- The QB fix relies on ESPN's injury report; if ESPN lags, the app can name an injured starter.
- DFS review after MIN@SF (2026 week 11, a 35-10 blowout; replayed leak-free on the real salary
  file): the 20 lineups were near-copies (McCaffrey 16-17/20, Purdy 15/20) because the 35% exposure
  cap lifted to 60% then 100% whenever the primary tier ran short; captains and forced correlation
  players ignored it. Mike Evans (back from 4 missed games) was projected 8.7 off one game in the
  window and scored 25.9. Fixes: the cap holds while value is relaxed (50% for good captains, 100%
  only as a last resort); a player who missed his team's latest game is projected from his season
  (backtest, 398 affected player-games: MAE 4.00 → 3.88); built-in DFS calibration
  (`DEFAULT_DFS_LINES` in `lib/calibration.js`, fitted on 8,270 player-games, each position better
  on held-out games) applies when the database has none. Replay of that slate: best lineup 85.2 →
  106.1, median 71.4 → 74.8. One game is noise; the per-player numbers are the evidence.
- DFS lineup-strategy backtest (370 games, 2025 wk 3-18 + 2026 wk 3-11, each as a Showdown slate,
  leak-free projections; salaries approximated from season DK averages because past salary files
  don't exist, so DK mispricing isn't captured). Measured vs the current optimizer, best of 20:
  stacking the favorite's DST with its QB/receiver captain +0.09 (noise, 54 better / 52 worse);
  upside weighting (projection + 0.3 / 0.6 × game-to-game spread) −0.25 / −0.73 (worse); no K/DST
  captains +0.30 (62 better / 39 worse, 95% CI −0.05 to +0.65): shipped as the Showdown default
  (`noCaptainPositions` in api/lineup-optimizer.js; a captain lock overrides it). The spread
  estimate itself is calibrated (17.1% of 9,204 player-games beat projection + spread) and is
  returned per player as `sd`; `stackDst` stays in the optimizer, off. The best lineups in
  hindsight have pricier captains ($7,956 vs our $6,601) and more ≤$3,000 punts (0.54 vs 0.32).
  Tested next (same 370 games, vs no-K/DST captains): star captain = top 4 projected +1.41 best of
  20 (95% CI +0.71 to +2.13; 176 better / 101 worse; 2025 +1.88, 2026 +0.54; avg lineup +9.2),
  top 6 +1.05, captain salary ≥ $7,000 +1.36; forcing a ≤$3,000 WR/TE into every lineup −2.5
  (alone or with a star captain). Shipped `captainTopN: 4` (a captain lock overrides it);
  `minCaptainSalary` and `cheapReceiver` stay in the optimizer, off. Known cost: a captain the
  model under-rates misses out (MIN@SF: Mike Evans, back from injury, was 6th).
- DFS game context (`lib/dfs-game-context.js`): implied points now come from the Vegas implied
  team totals when a line exists (spread + total), else the Slate tab's model context (QB status,
  rest, weather (live: kickoff forecast), game calibration, neutral site). Measured on the 370-game
  replay: player average miss 4.575 → 4.562 with full Vegas weight (25/50/75% in between), lineups
  unchanged (−0.01 best of 20); the model context alone was slightly worse for lineups (−0.28).
  The backtest uses the same context; `DEFAULT_DFS_LINES` refit on it (every position better than
  DK's season averages: QB 7.00 vs 7.19 MAE, RB 4.69 vs 4.73, WR 4.57 vs 4.71, TE 3.79 vs 3.88).
- DFS simulation (`lib/dfs-sim.js`), the Showdown default for 2+ lineups: each player's outcome =
  projection + spread × a correlated normal draw (`CORRELATION`, measured on the replay: QB-own WR
  +0.25, QB-own TE +0.22, QB-QB +0.22, DST vs opposing QB −0.37, DST-own K +0.21, …; stable across
  seasons); candidates = the best lineup in each of 150 simulated games + the optimizer's; pick 20
  that between them are within 5% of the top in the most of 1,500 fresh simulated games, under the
  exposure cap. Replay with correlations from the other season: best of 20 106.41 → 109.29 (+2.88,
  95% CI +2.17 to +3.63; 200 better / 104 worse; 2025 +2.01, 2026 +4.50), within 90% of the best
  possible 24.1% → 32.7%; average lineup 84.9 → 83.6 (by design). Without correlations +2.16;
  letting any captain in +1.80 (so the top-4 rule stays). The optimizer's lineups are candidates,
  not guaranteed: the top-projected lineup was left out in 142 of 370 games; forcing it in (in
  place of the last pick) changed best of 20 by −0.07 (95% CI −0.15 to +0.01; 3 better / 5 worse),
  so it isn't forced. If the simulation picks fewer than asked, optimizer lineups fill the rest.
  Industry-feature tests (Dec 2026; SaberSim / Stokastic / LineupHQ settings, each on our replays):
  Showdown (370 games, vs the simulation): min 2 unique players between lineups +0.43 best of 20
  (95% CI −0.02 to +0.88; 82 better / 78 worse; within 90% of best 32.7% → 34.1%): shipped
  (`minUnique` in lib/dfs-sim.js); 3 unique −1.67 (worse); min salary used $48,000 −0.21 / $49,000
  −0.03 (no effect). Classic (25 weeks): QB stacks (QB + 1 or 2 of his WR/TE, with or without an
  opposing bring-back) +0.38 / −1.66 / −3.34 / −1.74 (noise or worse); a Classic simulation like
  Showdown's −3.9 to −7.8 in four settings (worse). Not testable here: ownership projections and
  contest (field) simulation, the main thing those tools add: no ownership history.
  Exposure cap in the simulation: when the candidates run short under the 35% cap it rises in
  steps (average top exposure 68% across the replay). Holding a hard 35% cap was worse: best of 20
  −1.44 (95% CI −2.05 to −0.82; 89 better / 123 worse; within 90% of best 34.1% → 30.3%); with a
  $46,000 / $48,000 salary floor −1.40 / −1.58. So heavy exposure to the top projection is kept.
  Top-end review (Dec 2026, after 30 days of entries: 219 NFL entries, $725 in / $370 back, best
  finishes top 1-3%, winners' captains often cheap: Keon Coleman $2,800, Jordan Addison $4,800).
  432 replay slates (2025 wk 3 - 2026 wk 15, current projections): the hindsight-best lineup's
  captain was in our top 4 projected 59% of the time (5-8th 22%, 9th+ 13%, K/DST 5%); 51% of
  those lineups had QB + 2 of his WR/TE, 66% had 4+ players from one team. Tested on top-end
  metrics (best of 20 within 90% / 95% of the hindsight best, best captain in the set):
  current 32.6% / 9.5% / 57.6%; top 8 captains 30.1% / 8.6% / 68.5%; any captain 32.2% / 8.6% /
  71.5% (more right captains, worse lineups around them); correlations ×1.25 / ×1.5 / ×2
  34.5% / 36.1% / 31.7% (best of 20 −0.06 / +0.47 / −0.03: no trend, so noise); a team game-
  script factor (+0.15 same-team) 31.5%; ×1.5 with top 6 captains 33.1%. None shipped. Not testable
  without data: ownership (the field's chalk vs a leverage captain); needs DK contest standings
  exports with % drafted.
  Field ownership (three full DK contest standings, 2026 wk 15: SF@LAC 78,896 entries, CHI@BUF
  19,672, DET@MIN 59,187): the field's captain / flex ownership follows our projection ranks
  (top 2-3 projected 16-32% captain); fitted leave-one-game-out, captain ownership missed by ~3
  points, flex by ~7. Duplication is the big leak: the owner's lineups averaged 33 / 11 / 16
  copies in the field (lineups within 3% of the top projection average up to 29 copies). Test on
  the real field (candidates = the field's own salary-legal lineups, 15 picked, scored by the
  actual results): current-style simulation best rank 11.5% / 17.2% / 20.8%; with a predicted-
  duplication penalty 5.8% / 4.2% / 38.9% (strong penalty 1.1% / 8.8% / 39.1%); copies per lineup
  16 → 3-16. Better in 2 of 3, much worse in 1: three contests aren't evidence; nothing shipped.
  Field simulation (tools/backtest/field-bt.js; 432 replay slates, a 50,000-entry field simulated
  as entrants optimizing our projections with lognormal noise sigma 0.5, which matched the real
  contests' captain ownership and duplication; DK-style payouts split among copies): with the
  field noisier than us, current builder 19.1 first places / ROI +914%, duplication-penalized
  10.0 / +437%, contest simulation (a lineup only counts in a simulated game if it beats the
  estimated field, split by predicted copies) 13.0 / +586% (bootstrap: current out-earns them in
  97% / 89% of resampled seasons). With our projections given their own errors (OURSIG 0.25, a
  field as sharp as us): current 10.1 / +461%, penalized 13.0 / +587% (out-earns current in 70%
  of resamples), contest sim 10.0 / +442% (45%); cashing 23.5% vs ~17%. The simulated field is
  still far weaker than the real one (real ROI −49%), and wins are rare enough (10-19 in 432) that
  none of this is decisive. Not shipped. Real-field tests so far favor the penalty in 2 of 3
  contests; more standings exports are the evidence that would settle it.
  Shipped anyway on the owner's real results (−49% ROI, no wins, lineups duplicated 11-33×):
  "Fewer duplicates" is the Showdown default for 2+ lineups (`copiesOf` in lib/dfs-sim.js: a
  lineup's share of a simulated game it finishes near the top in is 1 / (1 + expected copies);
  copies from `estimateField` in lib/dfs-field.js, 250 simulated entrants, sigma 0.5, cached per
  pool). The page has a switch (off = the old builder) and a contest size (5k / 20k / 50k / 100k+,
  copies scale with it); each lineup card shows its expected copies; the Players view shows
  projected ownership (total and CPT). HOU@PIT check: expected copies 37.6 → 1.5 per lineup,
  average lineup projection 67.1 → 61.2. Judge it on real contest exports
  (tools/backtest/real-field-test.py); switch the default back if it isn't winning after 10-15.
  Next: more standings exports.
  Tested, not shipped: a DFS correction by snap share (players who barely played on offense last
  game projected 2.10, scored 1.74; WR4+ on the depth chart 3.34 vs 2.93; regulars 8.85 vs 9.45).
  Multipliers by last-game or last-3 snap share, fit on one season: MAE 4.333 → 4.355 / 4.333,
  RMSE 6.226 → 6.208 / 6.199, and the two seasons' multipliers disagreed. Not shipped.
  Tested, not shipped: the spread is too narrow for K, QB and DST (24.5% / 21.6% / 20.5% of
  player-games beat projection + spread vs ~16% expected; RB/WR/TE are right). Widening them by
  position (K ×1.49, QB ×1.25, DST ×1.30, fitted on the other season) made the simulation worse:
  best of 20 −0.57 (95% CI −1.18 to +0.03; 113 better / 141 worse; 2025 +0.04, 2026 −1.71); with
  400 candidate games −0.25, with a 3% margin −0.35. The spread stays as is.
- Expected targets (`lib/expected-targets.js`, coefficients in `lib/expected-targets-coef.json`):
  WR/TE/RB targets predicted from recent share (last 5 games played), season share, snap share
  (last game, last 3; nflverse snap_counts), the pre-game depth chart (nflverse depth_charts, only
  the newest daily snapshot is read) and the recent share of same-position / all teammates who are
  out. Fitted by least absolute error per position. Tested on the other season (2025 ↔ 2026):
  targets per game missed 1.452 → 1.391 (when a same-position teammate was out 1.741 → 1.652);
  DFS points per player 4.432 → 4.370 (WR 4.594 → 4.512, RB 4.813 → 4.752, TE 3.680 → 3.653 but
  2026 alone 3.687 → 3.733); receiving yards 19.28 → 18.37 (both seasons better). Used by DFS
  (Showdown and Classic; out = upload status, roster checks or missing from the upload, a lock
  overrides) and the receiving tab (out = off ESPN's roster or ruled out; returners keep their
  season usage). The receiving drawer shows expected targets, snap share and depth chart spot.
  After fixing receptions/TDs to scale from raw targets a game (they had used the share basis):
  all positions 4.432 → 4.340 with expected targets and carries (WR 4.510, TE 3.631, RB 4.671).
  Red zone in DFS TDs (`RZ_TD_COEF` in lib/dfs-projections.js, play-by-play red-zone and inside-10
  touch share × implied points): RBs only, RMSE 6.799 → 6.737, MAE 4.671 → 4.661 (other season);
  TE 5.219 → 5.223 and WR 6.349 → 6.361 got worse, so they keep their per-target TD rates.
  Team targets a game (`teamSeasonVolume` in lib/rec-scoring.js): the team's season average,
  shrunk toward the league's 31 by 4 games, instead of a recency-weighted average over the
  player's own games (one 45-target blowout, TB 2026 wk 12, put the team at 40+ and stacked three
  TB receivers in Classic lineups). Team targets missed 6.07 → 5.81 (2025), 7.00 → 6.51 (2026);
  DFS points per player 4.344 → 4.319 (WR 4.510 → 4.467, TE 3.627 → 3.604); receiving yards
  18.38 → 18.10 (both seasons better). `setTeamVolume('weighted')` restores the old way.
  Classic team rules (`teamRuleViolators` in lib/classic-optimizer.js; 25 past weeks, 2025-26, each
  as a Classic slate from the Showdown replay pools with approximate salaries, best of 20): at most
  2 WR/TE per team +1.35 (95% CI −0.14 to +2.85; 3 better / 0 worse): the default. No RB with his
  own WR/TE −6.56 (CI −12.0 to −1.1; 7 better / 13 worse) and one TE only −0.89 (noise, 10 / 8):
  available in the optimizer, off.
  Expected carries (same model, field 'carries', RB; team total = every carry): carries per game
  missed 2.735 → 2.590 (other season), with another RB out 3.522 → 3.136; DFS RB points 4.813 →
  4.671 with both (2025 4.753 → 4.594, 2026 4.918 → 4.808); all positions 4.432 → 4.346. Used by
  DFS and the rushing tab (drawer: snap share, depth chart). QBs keep their plain rushing average.
  Backfield top-up (Dec 2026, `BACKFIELD_TOPUP` in lib/expected-targets.js): the healthy backs'
  expected carries are topped up by 60% of the gap to the team's RB carries a game, in proportion
  to each back's expectation; a back's carries can now go to 5x his recent average (was 3x). Why:
  58 games where backs with half the recent share were out, the backs who played got 17.6
  carries, projected 9.6 (Tank Bigsby 2026 wk 16, Barkley and Shipley out: 8.3 carries -> 11.9).
  Fit on one season, tested on the other: carries per back missed 3.56 -> 3.25 / 3.46 -> 3.11;
  2,227 RB games: DK points 4.589 -> 4.551 (both seasons better), rush yards 18.68 -> 18.52
  (bias -8.4 -> -2.3). With main backs out, raw rush yards got worse (20.07 -> 20.74: who gets the
  carries is uncertain) but after the tab's season-average blend better (21.1 -> 19.8).
  Tested, not shipped (Dec 2026, prompted by Tank Bigsby 2026 wk 16: 13.2 carries but 0.18 TDs and
  0 catches, and Dallas Goedert zeroed after missing wk 15; switches off in code). (1) A back's
  red-zone share × his carry growth (`RZ_SCALE_WITH_ROLE`): 2,227 RB games, DK 4.551 -> 4.567, main
  backs out 4.791 -> 4.864 (TD bias -0.12 -> -0.04, but bigger misses). (2) The backfield top-up
  for RB targets (`setRbTargetTopUp`, 0.3 / 0.6): 4.558 / 4.575, main backs out 4.806 / 4.841.
  (3) A player who missed the latest game projected on his season role when his recent games had
  none (`RETURN_SEASON_ROLE`): 16 past cases on the practice report cleared or Questionable, actual
  3.3 points vs 6.25 projected; miss 3.31 if zeroed vs 4.61 projected (0.25-0.5 of it 3.0-3.2:
  too few cases to fit). Returning players come back in smaller roles; the lock stays the way in.
  Examples: Van Jefferson (WAS WR4, one big game) wk 11 8.3 → 5.1 DK
  (scored 0); Michael Mayer (TE2, Bowers out) wk 12 only 5.5 → 6.3 (scored 18.3): with Bowers out
  in wk 11 he'd scored 1.4, so the data doesn't support a big TE2 bump on average.
- DFS sub-models vs the props tabs' (Dec 2026; every 2025-26 game wk 3+, leak-free, final DK points):
  QB passing TDs (`QB_TD_PULLBACK` in lib/dfs-projections.js) were his plain recent average; now his
  season TDs per pass pulled toward the league rate by 200 passes, × his passes a game, × implied
  points / 23. 820 starts: TDs missed 1.032 → 0.930, DK 6.518 → 6.352 (2025 6.469 → 6.257, 2026
  6.581 → 6.476; 95% CI −0.27 to −0.07); shipped. QB rushing with the rushing tab's model: rush
  yards 12.63 → 12.30, DK 6.518 → 6.500 (CI −0.06 to +0.02; 2025 worse): noise, not shipped. RB
  receiving with the receiving tab's model: rec yards 10.17 → 10.55 (overprojects +2.2), DK 4.702 →
  4.744 (worse): not shipped. Both stay plain recent averages. Sportsbook player prop lines aren't
  used in DFS (no history to test with yet).
- DFS availability comes from ESPN's rosters (`makeRosterNote` in `lib/dfs-projections.js`): a
  QB/RB/WR/TE/K who isn't on his team's ESPN roster (practice squad, released) or is Out / IR
  projects zero with the reason. A roster that fails to load checks nothing.
  Second check (`lib/nflverse-roster.js`): nflverse's roster file (the league's own status, daily)
  zeroes a player it lists as practice squad (DEV) or released (CUT) for that team, because ESPN
  can lag: 2026 wk 12, Elijah Mitchell (PHI) was still active on ESPN, practice squad since wk 11. A practice-squad
  player elevated for the game shows zero until ESPN moves him; the owner can lock him in.
- New starting QB (`projectQB` in lib/dfs-projections.js): when his recent passes a game are under
  70% of the team's season average (a backup's mop-up snaps: Mason Rudolph 2026 wk 13, 3 and 15
  passes, projected 8.2), half the missing passes are added at league-average per-pass yards / TD /
  INT rates. 691 named-QB starts 2025-26: average miss 6.608 → 6.547 (2025 6.706 → 6.623, 2026
  6.440 → 6.416); the 64 affected starts 7.92 → 7.27 (projected 8.46 → 12.12, scored 12.99). Scaling
  his own per-pass rates instead was worse (6.633; Dillon Gabriel 6 → 43); all of the missing passes
  7.90, three quarters 7.40 (the half was picked on these games). Rudolph 8.2 → 12.9. QB passing TDs: see "DFS sub-models"
  above.
  Applies only to this week's starter (not benched) with passing history for the team: the first
  version also gave backups with no passes half the team's volume (Will Howard / Drew Allar).
- QB mop-up games and short samples (passing tab and DFS; `realQbGames` / `withTeamPassVolume` in
  lib/pass-scoring.js): a QB's games under 10 passes drop out once he has a real game (Mason
  Rudolph 2026 wk 14, week 3 of starting after Rodgers' release: 1 / 0 / 3-pass weeks behind
  Rodgers made two starts read ~18 passes, 116 yards; also out of the season average the
  calibration leans on), and a starter whose passes a game run under 70% of the team's season
  average gets half the missing passes at the league's yards per pass (the passing tab; DFS has
  its own version, above). 784 named-QB starts 2025-26, raw passing yards missed 67.25 → 62.77
  (2025 67.11 → 63.33, 2026 67.45 → 61.96; projected 221.8 → 229.4 vs 226.4 actual); QBs who had
  mop-up games 88.9 → 61.2; DFS points 6.488 → 6.473. Rudolph tonight 116 → 184.
- QB1 vs backup label (`qbStatus`, lib/qb-status.js): the team's starts leader is QB1, but a QB
  who has left the team (released, or now on another team, per nflverse's roster file:
  `departedFrom` in lib/nflverse-roster.js) drops out of the count. Mason Rudolph (PIT, after
  Aaron Rodgers' release) read as a backup with 2 starts to Rodgers' 10, which also cut PIT's team
  model points 15%. Live (team model, DFS game context) only; the backtest has no past rosters.
  League-wide through wk 13 this changed PIT, LV (Cousins → MIN), ARI (Brissett → BAL) and IND
  (Jones → ATL; Richardson 'unknown' until his 2nd start). A benched QB still on the roster still
  counts, so a permanent benching keeps the old limitation.
- Kicker spread (`dkKickerActual`): the per-player spread used dkActualPoints, which has no
  kicking, so every kicker read ~1 point of spread and the simulation treated kickers as near-sure
  (Fairbairn 2026 wk 13 in 13-16 of 20 lineups). Now from his FG/XP points (~4). The replay
  backtests always scored kickers correctly, so their results stand.
- DST projections (`projectDst` in lib/dfs-projections.js): season averages for sacks / INTs /
  fumble recoveries, defensive and return TDs at the league rate (~0.06 a game), instead of the
  last-5-games average (PIT 2026 wk 12's two defensive TDs added ~2.6 projected points the next
  week and put the Steelers in 12/20 lineups). DK DST points on 2025-26 games, same points-allowed
  input: average miss 4.30 → 4.18 (2025 4.37 → 4.23, 2026 4.20 → 4.09); after a TD-heavy stretch
  (42 games) 4.78 → 4.06.
- Kickers (`makeKickerNote` in lib/dfs-projections.js): kicker points come from the team's FG/XP
  rates, so every K on a team used to get the same projection (2026 wk 13 KC@LA: Joshua Karty, no
  attempts all season, projected like Brandon McManus; both made Showdown lineups). Now a K projects
  only if he kicked for the team in its last 3 games, or no kicker who did is available (the
  regular is Out / off the roster). A lock overrides.
- Players back from an absence (`returningPlayers` in `lib/roster-pool.js`): active on ESPN's
  roster, a real role this season (WR/TE 4+ targets, RB 8+ carries a game), missed the team's
  latest game. Receiving and anytime TD always include them, projected from the season, tagged
  "returning"; on receiving, teammates' target shares are scaled down by the returner's season
  share × the part of the recent window he missed (capped at 40%). DFS falls back to season usage
  for them. Not yet checked on past games. The rushing tab doesn't do this yet.
  `/api/props?view=player&name=Mike%20Evans` shows what the app knows about one player (ESPN roster
  entry, stats name, games, whether he counts as returning) when someone is missing.
- Started games and game-day scratches (2026 wk 14: Jahmyr Gibbs, Questionable all week, ruled
  out on game day, stayed "Best Play This Week" after TEN@DET went final). Each prop carries its
  game's `kickoff`; `gameStarted` in app.html drops plays from games that have kicked off from Best
  Play, Three-Signal Plays, Best Plays, the Parlay Builder and This Week's lists, and tags them
  KICKED OFF on their own tab. The headline Best Play skips players with an injury designation
  when a healthy play exists. Game-day inactives aren't read anywhere yet: ESPN's roster keeps a
  Questionable scratch at Questionable, so before kickoff he can still show (with the warning).
- Players ruled out on ESPN are silently left off the props boards; a "ruled out" line was
  offered, not yet decided.
- Parked idea: a parlay analyzer (screenshot or typed slip graded against the model). The owner
  prefers it to stay in-app, without sending images to an outside service.
- Red zone carry share: the owner said keep the display as is.

## How to work in this repo

- **Commands:** `npm test` runs the test suite (synthetic data, no network). After editing
  `app.html`, extract its `<script>` block and run `node --check` on it.
- **Deploy:** Vercel deploys `main` automatically; there's no build step. Pushing straight to `main`
  is fine for this project. A hard refresh (Cmd+Shift+R) may be needed after a deploy.
- **DFS page views:** after a file loads, the Lineup Builder shows the build controls on top and
  four views (Players, Lineups, Exposure, Projections) in `dfsShowView`; tapping a name in Players
  opens the player panel (`dfsPanelHTML`: Projection, Role, Projected stat line, Heads up; built
  from `breakdown` on each projected player), and a 0.0 player shows the reason under his name; a build switches to
  Lineups; lock / exclude changes keep the last build visible with a "Rebuild" note.
  Controls: IN (he's playing: skips the injury / roster / stale-role zeroing and is projected, but
  isn't forced into lineups; `activeIds`), LOCK (every lineup), CPT, OUT. The zero-reason notes say
  "Tap IN" (LOCK meant 100% exposure, which the owner doesn't want for a guess).
- **Mobile scrolling:** on touch screens the document never scrolls: `html`/`body` are a fixed-height
  column (header, tab bar, then `#scroller`, which is the only thing that scrolls). Desktop keeps
  the sticky header and document scrolling. Why: measured on the owner's phone (Chrome on iOS,
  `?debug=scroll`), document scrolling made the browser toolbar slide in and out, resize the page
  mid-scroll and leave it resting ~120px down with the first rows under the pinned header. Sticky,
  fixed, unpinned, scroll anchoring off and a "finish the scroll" script all failed to fix that.
  Rules: don't reintroduce document-level scrolling or `position:sticky/fixed` bars on touch
  screens; scroll code must target `#scroller` as well as `window`; never run layout code on
  `resize`; sideways-scrolling boxes keep `overflow-y:hidden`. `/?debug=scroll` (scroll-debug.js)
  shows a live scroll log, and `/scrolltest.html` is a bare control page. The app page is served
  `Cache-Control: no-store` so phones never show an old copy.
- **Secrets:** the database URL and any keys live in Vercel's environment variables. Refer to
  variable names only; never put values in code, commits or messages.
- **Stack:** Vercel serverless functions in `api/` (one file per route; the Hobby plan caps a
  deployment at 12 functions and there are 12, so a new route must fold into an existing file), model
  and data code in `lib/`, the whole frontend in one `app.html` (vanilla JS, no framework), optional
  Postgres via `lib/db.js` (`DATABASE_URL`, `POSTGRES_URL` or the Prisma/Supabase variants).

## House rules (the owner's preferences)

- **Data first, honestly reported.** Model changes are checked on real past games (a leak-free
  replay: each day predicted only from earlier days) before they're called improvements, and
  results are reported as measured, including when a change doesn't help.
- **Public pages speak plainly.** No internal jargon, debug chips or "how we built it" notes on the
  page: that knowledge stays in the code and docs.
- **Picks lock.** Anything shown as the day's pick is saved write-once before the first start and
  never changes after; a database that doesn't answer writes nothing and shows "unconfirmed".
- **Never** put an AI model name in commits or code.
