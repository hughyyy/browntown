# Wave 2 — Slots (`FR-74`)

## Landed
- `miniapps/slots/manifest.json`: id `slots`, name `Slots`, version `0.1.0`, entry
  `index.html`, icon `icon.svg`, players `1..1`, permissions
  `["members","stake","state","settle"]`, `maxStake: 20`, `maxPayout: 500`.
- `miniapps/slots/game.js` + `game.d.ts`: pure ES-module rules, no DOM/network:
  - `payoutFor(reels, stake)` — three sevens 10×, three bells 5×, three cherries 3×,
    three lemons 2×, any two cherries 1× (when not three), else 0; invalid reels/stake 0.
  - `spinReels(randomInt?)` — three uniform draws over `SYMBOLS`
    `seven|bell|cherry|lemon`; default RNG uses `crypto.getRandomValues` with rejection
    sampling; injected `randomInt(maxExclusive)` is validated.
  - `stakedIn(actions)`, `totalWinnings(actions)`, `canSpin(actions, stake, maxStake)` —
    ordered action log is the source of truth; spin payouts accumulate, non-spin actions
    are ignored, stake must be an integer 1..5 and fit `maxStake`.
- `miniapps/slots/app.js`, `index.html`, `style.css`: DOM + bridge only.
  - Calls only `ctx`, `session`, `stake`, `action`, `settle`; listens to
    `host.ready` (via `bridge.js`) and `session.updated`; re-renders from the session
    view + ordered action log on every update. No `fetch`, cookies or localStorage.
  - Owner picks stake 1–5, calls `stake({amount})`, rolls locally, emits
    `action {type:"spin", payload:{stake, reels, payout}}`, displays accumulated winnings.
  - **Cash out** calls `settle` once with
    `payouts: amount > 0 ? [{userId: ownerId, amount}] : []`; after a spin reaches the
    20-token session stake cap the app auto-cashes out the same way. Double-settle is
    guarded by a settling flag + `session.status === "open"`.
  - Non-joined channel members get a read-only view (reels, stats, spin history) and no
    controls; the host panel supplies Join. Stake/settle errors show readable messages
    for `insufficient_tokens`, `stake_limit`, `session_closed`, `not_in_session`,
    `not_owner`, payout limits, `rate_limited` and `timeout`.
  - `ctx.theme.mode` is applied as `document.documentElement.dataset.theme`
    (`light`/`dark`) and consumed by CSS custom properties; layout is narrow-screen
    friendly and keyboard/focus styled.
- `miniapps/slots/bridge.js`: copied from `miniapps/_template/bridge.js`; the copy fixes
  the template's pre-existing `export function connect()` / `await ready` SyntaxError to
  `export async function connect()`. The template itself was not edited (out of scope).
- `miniapps/slots/icon.svg` (64×64), `miniapps/slots/README.md` (rules, pay table,
  multi-spin-then-cash-out flow, bundle map, test commands).
- `test/miniapps/slots.test.ts`: every pay-table branch, injected uniform RNG mapping +
  invalid RNG output, accumulated winnings/stake totals, stake cap 1..5 and 20-token cap,
  and built-in manifest discovery via
  `makeHarness({ miniappsDir: join(process.cwd(), "miniapps") })` listing `slots` with
  the expected fields.

## Notes
- **Multi-spin then cash out** (not one-spin-per-settle): one session, repeated stakes
  and spins, one settlement at cash out or at the stake cap.
- No `state` / `state.private` blob is written: the ordered `spin` action log carries the
  reels, stake and payout for watchers and reload/resume.
- No server or client files were touched; only `miniapps/slots/**`,
  `test/miniapps/slots.test.ts` and this report.

## Verification outputs

```text
$ node --check miniapps/slots/app.js
$ node --check miniapps/slots/game.js
$ node --check miniapps/slots/bridge.js
syntax-ok  (exit 0)

$ node --import tsx --test test/miniapps/slots.test.ts
✔ payoutFor covers every pay-table branch and rejects invalid input (1.716196ms)
✔ spinReels uses injected RNG uniformly and maps all four symbols (5.87474ms)
✔ totalWinnings accumulates spin payouts and ignores other action types (1.033297ms)
✔ canSpin enforces 1..5 per-spin stakes and the session stake cap (0.765969ms)
✔ built-in slots manifest loads and is listed via makeHarness (496.531522ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0

$ npx tsc -p tsconfig.server.json --noEmit
(exit 0)
```

Browser smoke through `miniapps/_dev/harness.html?app=../slots/index.html` over a local
static server (headless Chromium, harness auto-answer):
- Viewer 101 (owner): loaded `ctx`/`session`, spun stake 1 → action seq 1 with
  `reels: ["seven","cherry","cherry"]`, `payout: 1`; stats/history/winnings updated;
  **Cash out (1)** settled with `payouts: [{userId:101, amount:1}]`.
- Fresh owner at stake 5: four spins reached `20/20` staked and auto-settled to `settled`
  with `payouts: [{userId:101, amount:5}]`, controls removed.
- Viewer 102 (spectator): 0 buttons, 0 selects, read-only notice, reels/stats/history
  visible.
- Browser errors: none. Theme attribute was `dark` (harness ctx).

## Commits
- `feat(slots): slot machine game bundle (FR-74)`
- `test(slots): cover pay table, RNG, stake cap and manifest (FR-74)`
- `docs: slots stream report (FR-74)`
