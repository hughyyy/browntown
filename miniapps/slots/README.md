# Slots

Single-player slot machine (`FR-74`, `docs/09-miniapps.md` §14.8). One player spins
three reels at **1–5 tokens per spin**; every other channel member can open the session
and watch read-only. Multiple spins run in **one session** and the player cashes out
once at the end — it is not one spin per settlement.

## Rules

- Session limits: `maxStake` 20 (total tokens staked across spins), `maxPayout` 500
  (worst case is 20 staked at 10× = 200).
- Each spin: the player picks a stake of 1–5, the app calls `stake(amount)`, rolls
  `seven | bell | cherry | lemon` on three reels with `crypto.getRandomValues`, and
  appends an ordered `action`:
  `{ type: "spin", payload: { stake, reels, payout } }`.
- A spin is allowed while the accumulated spin stakes plus the new stake are ≤ 20
  (`canSpin`). Winnings accumulate across all spins in the action log (`totalWinnings`).
- **Cash out**: the owner calls `settle({ payouts: [{ userId: ownerId, amount: totalWinnings }] })`
  once (empty `payouts` when winnings are 0). The session becomes `settled`. When a spin
  reaches the 20-token stake cap, the app cashes out automatically; the player can also
  press **Cash out** at any time while the session is open.
- Only the joined player sees spin/cash-out controls; spectators see the reels, totals
  and spin history from `session.updated` + the action log, plus a read-only notice.
  The host's chat card supplies the Join button.

### Pay table

| Reels | Payout |
|-------|--------|
| three sevens | 10× stake |
| three bells | 5× stake |
| three cherries | 3× stake |
| three lemons | 2× stake |
| any two cherries (when not three) | 1× stake |
| anything else | 0 |

## Bundle

- `manifest.json` — id `slots`, players 1–1, permissions `members`, `stake`, `state`,
  `settle`; `maxStake` 20, `maxPayout` 500.
- `game.js` / `game.d.ts` — pure rules, no DOM: `payoutFor`, `spinReels(randomInt?)`,
  `totalWinnings`, `stakedIn`, `canSpin`, `SYMBOLS`, `MAX_SPIN_STAKE`. An injected
  `randomInt(maxExclusive)` lets tests roll deterministic reels; the default uses
  `crypto.getRandomValues`.
- `app.js` / `index.html` / `style.css` — DOM + bridge wiring (`ctx`, `session`,
  `stake`, `action`, `settle`; events `host.ready`, `session.updated`). Re-renders from
  the session view + ordered action log on every update. Theme mode follows
  `ctx.theme.mode` (`light` / `dark`) via CSS custom properties.
- `bridge.js` — host bridge wrapper copied from `miniapps/_template/bridge.js` (with the
  template's missing `async` on `connect()` fixed in this copy).
- `icon.svg` — 64×64 launcher icon.

## Tests

```sh
node --import tsx --test test/miniapps/slots.test.ts
node --check miniapps/slots/app.js
```

Unit tests cover every pay-table branch, injected RNG, accumulated winnings, stake-cap
logic and the built-in manifest listing through `makeHarness({ miniappsDir: miniapps })`.
