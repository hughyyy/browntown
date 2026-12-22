# Liar's Dice report (FR-73)

Date: 2026-12-22. Branch: `feat/game-liars` (worktree `/home/bernie/bt-wt/game-liars`).
Not pushed, not merged, no server/client/template edits.

## Commits

- `66a94da` feat(liars-dice): pure Liar's Dice rules and tests (FR-73)
- `08a809a` feat(liars-dice): browser bundle with lobby, bidding, reveal and settle (FR-73)
- report commit (this file)

## Files

```
miniapps/liars-dice/manifest.json   id liars-dice, 2–6 players, members/stake/state/settle,
                                    maxStake 1, maxPayout 0
miniapps/liars-dice/game.js         pure reducer, no DOM: createInitialState, applyAction,
                                    reduceActions, isValidBid, nextAliveAfter, allReady,
                                    currentTurn, countFace; phases lobby/rounds/bidding/
                                    reveal/game-over
miniapps/liars-dice/game.d.ts       TypeScript declarations matching game.js
miniapps/liars-dice/app.js          DOM + bridge wiring only; auto crypto rolls to
                                    state.private {dice}, ready/reveal actions from the
                                    action log, owner start/round/settle controls
miniapps/liars-dice/bridge.js       copied from miniapps/_template/bridge.js (see note)
miniapps/liars-dice/index.html      entry
miniapps/liars-dice/style.css       light/dark tokens; honours ctx.theme.mode via
                                    [data-theme] and prefers-color-scheme
miniapps/liars-dice/icon.svg        64×64 icon
miniapps/liars-dice/README.md       rules, trust model, bridge calls, testing
test/miniapps/liars-dice.test.ts    pure-rule tests + built-in manifest load test
```

## Rules implemented

- 1-token buy-in (`stake {amount:1}`), owner `start` once ≥2 players are staked; roster is
  the staked players in `session.players` order; 5 dice each.
- Each alive player rolls locally with `crypto.getRandomValues`, saves
  `state.private {dice:[...]}`, and posts `ready {count}`; owner opens bidding with
  `round {round:n}` only when all alive players are ready; payload round must match.
- Bids validate opening (`quantity ≥ 1`, face 1–6) and raises (higher quantity, or same
  quantity with higher face); turn order cycles through alive players; challenge only by
  the player on turn and only after a bid.
- Reveal requires each alive player's exact remaining dice count, faces 1–6; when all are
  revealed, bid stands at `total >= quantity` (challenger loses a die) else fails (bidder
  loses). 0 dice eliminates; >1 alive bumps `round` and clears ready/reveals/outcome into
  `rounds`; 1 alive enters `game-over` with `winner`.
- Rotation from round 2 starts bidding at the next alive player after the previous round's
  loser (roster order, wrapping, skipping eliminated).
- App re-renders from `ctx` + `session` + ordered action log on every `session.updated`;
  spectators (not in `session.players`) get a read-only view; host panel supplies Join.
- Owner settles once with `host.call("settle", {payouts:[{userId: winnerId, amount: session.pot}]})`.
- Only allowed bridge calls used: `ctx`, `members`, `session`, `stake`, `state.private`,
  `action`, `settle`; event `session.updated`. No `fetch`/XHR/WebSocket/localStorage.

## Note: template bridge bug

`miniapps/_template/bridge.js` line 3 declares `export function connect() {` but line 31
does `await ready;` — a SyntaxError in browsers (`Unexpected reserved word`) and under
`node --check`. Since the write scope is `miniapps/liars-dice/**`, the copy in this bundle
marks `connect` as `export async function connect()` (one-word change); the template was
not edited. Without this the app never loads in the iframe.

## Verification

Run on 2026-12-22 from `/home/bernie/bt-wt/game-liars`:

- `node --import tsx --test test/miniapps/liars-dice.test.ts` — 6 tests, 6 pass, 0 fail:
  - opening bid validation and start/ready/round gates
  - higher bid rules: quantity up, or same quantity and higher face
  - challenge resolution: bid stands when total >= quantity, otherwise fails
  - die loss, elimination, rotation and winner detection
  - full sample game folded from the ordered action log to a winner
  - manifest loads via `makeHarness({miniappsDir: join(process.cwd(),'miniapps')})`, listing
    `liars-dice` with name/version/players/permissions/maxStake/maxPayout/enabled/builtin
- `npx tsc -p tsconfig.server.json --noEmit` — clean (includes the test file).
- `node --check miniapps/liars-dice/app.js` — exit 0 (also `game.js` and the fixed
  `bridge.js` exit 0).
- Browser smoke via `miniapps/_dev/harness.html?app=../liars-dice/index.html` over a local
  static server (headless Chromium, harness fake host):
  - clean load, zero page errors, `documentElement.dataset.theme === "dark"`, computed body
    colour matches dark tokens;
  - Alice (owner) `Buy in (1 token)` → pot 1; switch viewer Bob → spectator view → Join →
    `Buy in (1 token)` → pot 2; switch Alice → `Start game` → Alice auto-rolled with crypto,
    posted `state.private {dice:[...]}` and `ready {count:5}`; Bob reload auto-rolled and
    readied; Alice `Open bidding for round 1`; bid 2×3; Bob saw `Challenge Alice's bid`,
    challenged, auto-revealed from private dice; Alice reload auto-revealed; outcome banner
    showed `Bid stands (3 × 3 on the table) — Bob loses a die` and round 2 rolling started
    with Bob at 4 dice.
  - Did not run a full end-to-end settle through the harness UI (settle payload is covered
    by the pure tests; the owner button calls `settle` once with `{userId: winner, amount: pot}`).

## Blockers / follow-ups

- None for FR-73. Optional: fix the missing `async` in `miniapps/_template/bridge.js` in a
  separate change so future games don't copy the same syntax error.
