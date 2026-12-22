# Roulette mini-app report (FR-72, `feat/game-roulette`)

Commits: `afdbe59` (pure rules, manifest, tests), `8c21967` (static bundle UI + bridge wiring).
Scope respected: only `miniapps/roulette/**` and `test/miniapps/roulette.test.ts` (plus this
report). No server/client edits, no push/merge.

## Landed

- `miniapps/roulette/manifest.json`: id `roulette`, name `Roulette`, version `0.1.0`,
  entry `index.html`, icon `icon.svg`, players `1–10`, permissions
  `["members","stake","state","settle"]`, `maxStake: 20`, `maxPayout: 2000`.
- `miniapps/roulette/game.js` (+ `game.d.ts`): pure ES module, no DOM/bridge:
  - `colorOf(n)` — `0` green, standard 18-number red set, rest black.
  - `betsFromActions(actions)` — current-round `bet` actions after the previous `spin`
    (or from the start), validates payloads, ignores non-bets.
  - `betsForSpin(actions)` — the bets the latest `spin` settles (after the spin before it
    and before the spin itself), used for spin/result rendering and payouts.
  - `payoutFor(bet, n)` — red/black `amount × 2` on matching colour (0 loses both),
    straight number `amount × 10` on exact match.
  - `computePayouts(bets, n)` — aggregates winning bets per player, omits losers, returns
    `[]` when nobody wins.
  - `wheelAngle(n, turns = 5)` — final wheel rotation aligning pocket `n` under the top
    pointer on the 37-pocket European order.
  - state helpers (`parseGameState`, `createBettingState`, `createSpinningState`,
    `createResultState`) and `deriveGame(actions, stateBlob, now)` deriving
    betting → spinning → result from the owner's `endsAt` + spin action, including recovery
    when the state write is missed/reloaded.
- `miniapps/roulette/app.js`: DOM + bridge wiring only.
  - Uses only `ctx`, `session`, `stake`, `state`, `action`, `settle` and the
    `session.updated` event (`connect()` handles `host.ready`); no `fetch`/XHR/WS/cookies/
    storage.
  - Owner initialises `{phase:'betting', endsAt: now+30 s, round:1}` once when state is
    empty; owner may spin early or auto-spins at countdown end.
  - Bet flow: `stake({amount})` then `action {type:'bet', payload}` with amount 1…remaining;
    `stake_limit`, `insufficient_tokens`, `session_closed` etc. shown inline.
  - Spin: `crypto.getRandomValues` rejection sampling for uniform 0–36, then
    `action {type:'spin', payload:{number}}` + state
    `{phase:'spinning', endsAt: now+5000, number}`. Wheel animates 5 s to `wheelAngle`.
  - After 5 s every client derives the result from blob + action log; the owner writes
    `{phase:'result', endsAt: now+5000, number}` and calls `settle({payouts})` exactly once
    (guarded per page), sending `[]` when nobody wins. **Ordering note:** the server's
    `setState` rejects `session_closed` once settled, so the result state is stored
    immediately before `settle`; if that state write fails the single settlement still runs.
  - Re-renders from `ctx`/`session`/action log on each `session.updated`; spectators (not in
    `session.players`) get the read-only wheel/countdown/bets view and a join hint.
  - Respects `ctx.theme.mode` via `data-theme` and light/dark CSS variables.
- `miniapps/roulette/index.html`, `style.css`, `icon.svg`, `README.md`,
  `bridge.js` (byte-identical copy of `miniapps/_template/bridge.js`).
- `test/miniapps/roulette.test.ts`: 7 tests covering 0/red/black/number payouts, multiple
  bets per player, empty winner `[]`, post-spin round selection, wheel angles, state
  transitions/recovery, manifest load via `makeHarness({miniappsDir: join(process.cwd(),
  'miniapps')})` + `GET /api/miniapps` and static serving of every bundle file.

## Verification outputs

```
$ node --import tsx --test test/miniapps/roulette.test.ts
✔ colorOf handles green 0, the red set and black pockets (1.681709ms)
✔ payoutFor pays red/black 2x, excludes 0, and pays a straight number 10x (0.378048ms)
✔ betsFromActions selects the current round and aggregates payouts (2.248099ms)
✔ computePayouts sums multiple bets per player and rejects empty winners (0.332526ms)
✔ wheelAngle aligns every pocket and adds requested full turns (0.596978ms)
✔ state helpers and deriveGame transition betting -> spinning -> result (0.941911ms)
✔ roulette manifest loads through the built-in loader and GET /api/miniapps (450.765769ms)
ℹ tests 7
ℹ suites 0
ℹ pass 7
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2557.400646

$ node --check miniapps/roulette/app.js
node --check app.js: ok

$ npx tsc -p tsconfig.server.json --noEmit
tsc server: ok (exit 0, no output)

$ diff -u miniapps/_template/bridge.js miniapps/roulette/bridge.js
bridge identical (no diff)
```

Not verified: live browser/iframe rendering and the host's postMessage loop (no browser
driver in this worktree); the app was checked statically (`node --check app.js`), through
the real loader/static routes in the test harness, and its pure rules via `node --test`.
