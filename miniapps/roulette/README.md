# Roulette (FR-72)

Live multi-player single-spin roulette for a BrownTown conversation. Built-in bundle
(`miniapps/roulette/`), loaded by the built-in loader; no server or client code changes.

## Bundle

| File | Role |
|------|------|
| `manifest.json` | id `roulette`, version `0.1.0`, players 1–10, permissions `members`, `stake`, `state`, `settle`, `maxStake` 20, `maxPayout` 2000 |
| `game.js` / `game.d.ts` | Pure rules (ES module, no DOM): `colorOf`, `betsFromActions`, `betsForSpin`, `payoutFor`, `computePayouts`, `wheelAngle`, state helpers and `deriveGame` |
| `app.js` | DOM, host bridge wiring, countdown, wheel animation, inline errors; no rules |
| `bridge.js` | Reference copy of `miniapps/_template/bridge.js` |
| `index.html`, `style.css`, `icon.svg` | Page, theme-aware styles (`ctx.theme.mode` light/dark), icon |

## Rules

- **One spin per session.** Shared state blob: `{ phase: 'betting' | 'spinning' | 'result',
  endsAt, round: 1 }`; spinning/result also carry the winning `number`.
- The owner initialises `betting` with `endsAt = now + 30 s`; the owner may spin early or
  the client spins automatically when the countdown ends.
- A joined player places a bet by calling `stake(amount)` (repeated calls allowed while the
  player's total stake is ≤ 20) and then `action { type: 'bet', payload: { kind: 'red' |
  'black' | 'number', number?, amount } }`.
- Bets of the current round are the `bet` actions after the previous `spin` action (or from
  the start). The latest spin settles the bets from its round (`betsForSpin`).
- Owner spin picks 0–36 uniformly with `crypto.getRandomValues` (rejection sampling),
  records `action { type: 'spin', payload: { number } }`, then sets state
  `{ phase: 'spinning', endsAt: now + 5000, number }`.
- After 5 s every client derives the result from the session blob + action log. The owner
  sets `{ phase: 'result', endsAt: now + 5000, number }` (written before settling because the
  server closes state writes after settlement) and calls `settle({ payouts })` exactly once;
  an empty payout array is sent when nobody wins.
- **Payouts:** red or black wins `amount × 2` when the number matches, `0` is green and
  loses both; a single number wins `amount × 10` only on an exact match. A player's winning
  bets are aggregated into one payout entry; losers are omitted.
- Red pockets: `1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36`; all other non-zero
  pockets are black.
- Errors from `stake` / `action` (`stake_limit`, `insufficient_tokens`, `session_closed`,
  …) are shown inline.
- **Spectators** (members who did not join) see the wheel, countdown, bets and result
  read-only; the host session panel supplies Join. The app re-renders from `ctx`/`session`
  and the ordered action log on every `session.updated`.

## Bridge use

Only `ctx`, `session`, `stake`, `state`, `action`, `settle` and the `session.updated` event
(plus `host.ready` inside `bridge.js`). No `fetch`, no cookies/storage, no `state.private`.

## Tests

```sh
node --import tsx --test test/miniapps/roulette.test.ts
node --check miniapps/roulette/app.js
```
