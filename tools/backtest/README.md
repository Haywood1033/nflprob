# DFS backtest scripts

Not part of the app (Vercel only deploys `api/`); kept so the replay tests in CLAUDE.md can be re-run.
Data comes from nflverse release files (stats_player_week_YYYY.csv, stats_team_week_YYYY.csv,
games.csv) in one folder.

- `build-slates.js <repo> <dataDir> <out.json>` — every completed game (2025 wk 3 on) as a DK Showdown
  slate, projected leak-free with the current code; salaries approximated from season DK averages.
- `field-gen.js` — a simulated contest field: each entrant optimizes the projections with his own
  noise (sigma 0.5 matched the captain ownership and duplication of three real contests).
- `field-bt.js <repo> <slates.json> <from> <to> <out.json>` — builders (current, duplication-penalized,
  contest simulation) scored against the simulated field with DK-style payouts split among copies.
  `OURSIG=0.25` gives our projections their own errors (a field as sharp as we are).
- `contest-field.py <dir>` / `real-field-test.py` — read DK contest-standings exports (every entry,
  % drafted) and test selection rules on the real field's own lineups. Paths inside are for the
  original session; adjust before running.
