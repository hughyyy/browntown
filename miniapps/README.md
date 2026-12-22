# Build a BrownTown mini-app

A mini-app is a small static web app that runs inside a BrownTown conversation, can see
who is in the channel, takes token stakes and reports a result. Examples: coin duel, dice
roll, roulette table, a race, a poker board.

The full contract is [`docs/09-miniapps.md`](../docs/09-miniapps.md). This guide is the
practical path for a person or an agent writing one.

## 1. What you get

- The member list of the channel: ids, display names, flairs, avatar URLs, presence.
- Public token balances, your own stake/escrow calls, a server-enforced pot, one settlement.
- A tiny per-app per-channel key/value store for high scores or settings.
- A session card in the chat and a result line when the game settles.

What you **do not** get: cookies, message bodies, other channels, network access of any
kind (`fetch` is blocked by CSP), or the token ledger itself.

## 2. The bundle

```
my-game/
  manifest.json     # required, schema below
  index.html        # entry, loads app.js
  app.js
  style.css
  icon.svg          # optional 64×64
  bridge.js         # copy from _template (or write your own 40-line version)
```

Copy `_template/` to start. Rules enforced at install: zip ≤2 MB, ≤50 files, allowed
types only (`.html .js .mjs .css .json .svg .png .jpg .webp .woff2 .txt`), no symlinks.

### manifest.json

```json
{
  "id": "coin-duel",
  "name": "Coin Duel",
  "version": "0.1.0",
  "description": "Two players, one coin, winner takes the pot.",
  "entry": "index.html",
  "icon": "icon.svg",
  "players": { "min": 2, "max": 2 },
  "permissions": ["members", "stake", "settle"],
  "maxStake": 20
}
```

- `id`: lowercase letters, digits, dashes (2–32 chars), must match your folder name.
- `players`: how many people can join the session (1–10).
- `permissions`: any of `members`, `stake`, `settle`, `storage`, `state`. Ask for the
  minimum — a game with no betting does not ask for `stake`.
- `maxStake`: most a single stake call may move (default 20, hard cap 50).

## 3. How a session runs

1. Someone launches the app in a channel → the server opens a session and posts a card in
   the thread with **Join** and **Open**.
2. Players join. The host renders your app in a sandboxed iframe; your app calls `ctx` to
   learn who is playing and what the limits are.
3. Players stake through `stake(amount)` — tokens leave their balance into escrow.
4. You play. Share small state with the other players' views via `state(blob)` (≤ 4 KB JSON,
   last write wins, everyone gets `session.updated`).
5. The session owner's client calls `settle(payouts)` — the server checks the math, credits
   the winners and the chat posts the result.

The iframe may be reloaded at any time. On load, call `ctx` and `session`, then read the
latest state from `session.updated` / the `session` result.

## 4. The bridge in one page

All messages are JSON `postMessage` frames; `bridge.js` wraps them:

```js
import { connect } from "./bridge.js";
const host = await connect();                      // resolves after host.ready

const ctx = await host.call("ctx");
// { sessionId, appId, conversation:{id,name,kind},
//   viewer:{id,displayName,flair,avatarUrl},
//   members:[{id,displayName,flair,avatarUrl,presence}],
//   theme:{mode,palette}, day:"2026-12-22", limits:{maxStake:20} }

const { balance } = await host.call("balance");    // own balance
const { staked } = await host.call("stake", { amount: 5 });  // escrow 5 tokens
await host.call("state", { blob: { turn: 2, board: [1, 2, 3] } });
await host.call("settle", { payouts: [{ userId: winnerId, amount: 10 }] });
host.on("session.updated", (s) => { /* players, pot, blob */ });
```

| Call | Permission | What it does |
|------|------------|--------------|
| `ctx` | — | viewer, members, theme, day, limits |
| `members` | `members` | fresh member list |
| `balance {userId?}` | `members` | balance of yourself or a member |
| `session` | — | session status, players, stakes, pot, state blob |
| `stake {amount}` | `stake` | integer 1…maxStake → escrow |
| `state {blob}` | `state` | store ≤4 KB and broadcast |
| `settle {payouts:[{userId, amount}]}` | `settle` | owner only; finish and pay |
| `storage.get {key}` / `storage.set {key, value}` | `storage` | 8 KB per key, 32 keys per channel |
| `close` | — | close the panel for yourself |

Errors come back as `{ code, message }` — common codes: `insufficient_tokens`,
`stake_limit`, `session_closed`, `not_owner`, `invalid_payout`, `payout_exceeds_pot`,
`not_in_session`, `forbidden` (permission not granted).

### Settlement rules (server-enforced)

- Payouts are non-negative integers; total ≤ pot; every payee joined the session.
- One settlement per session; the server refuses a second.
- The leftover (pot − paid) is not credited to anyone.
- Cancel by the owner or an admin refunds every stake in full.
- Results are declared by the owner's browser: play fair, everything is public in the chat
  and the console log, and an admin can correct a settlement afterwards.

## 5. Example: Coin Duel in 50 lines

```js
import { connect } from "./bridge.js";
const host = await connect();
const me = (await host.call("ctx")).viewer;

host.on("session.updated", (s) => {
  if (s.status === "open") render(s);
  if (s.status === "settled") show("Settled");
});

const session = await host.call("session");
const other = session.players.find((p) => p.userId !== me.id);
if (!other) { show("Waiting for an opponent…"); }
else if (session.ownerId === me.id) {
  await host.call("stake", { amount: 5 });
  const win = Math.random() < 0.5;                       // the coin lives on the owner's screen
  await host.call("settle", { payouts: win
    ? [{ userId: me.id, amount: 10 }]
    : [{ userId: other.userId, amount: 10 }] });
} else {
  await host.call("stake", { amount: 5 });
  show("Coin flip…");
}
```

Design tips:

- Keep all game rules in your app; only send a compact `blob` of state.
- Only the owner should call `settle`; guard against double clicks.
- Decide what happens if a player never stakes (settle pays staked players only, or cancel).
- Do not store secrets in `storage` — every member can read the channel's values.
- Keep the UI small-screen friendly (390 px wide, any theme: use `--fg`, `--surface` style
  colours passed in `ctx.theme` or plain neutral CSS).

## 6. Testing before you ship

1. **Harness**: open `miniapps/_dev/harness.html?app=../<your-id>/index.html` over HTTP to
   run your app against a fake host — 3 mock members, balance 50, in-memory storage, and
   buttons to push `session.updated` and drive stake/settle responses. No server needed.
2. **Local server**: `npm run dev:server` + `npm run dev:client`, sign in as admin, upload
   the zip under Admin → Mini-apps, enable it, launch it in a group, and play through
   launch → join → stake → settle. Check the database rows and the console log events.
3. **Checklist**

- [ ] Manifest validates; `id` matches the folder; permissions are minimal.
- [ ] No `fetch`/XHR/WebSocket calls (blocked) and no reliance on cookies or localStorage.
- [ ] Works at 390 px and 1440 px, in light and dark themes.
- [ ] `stake` errors (insufficient tokens, limit, closed session) show a readable message.
- [ ] `settle` is called exactly once, by the owner, with integer payouts ≤ pot.
- [ ] Reloading the iframe mid-game resumes from `session` + state.
- [ ] No `console.log` of member data beyond what the UI shows.

## 7. Submitting

- **Built-in / repo app**: add the folder under `miniapps/<id>/` and open a PR (or commit on
  a branch); the host deploy loads it on the next auto-deploy.
- **One-off app**: zip the folder and upload it in Admin → Mini-apps; it installs disabled
  until an admin enables it.

## 8. Notes for agents working on this repo

- Contract first: `docs/09-miniapps.md` is the source of truth; if the implementation and
  the spec disagree, fix the spec in the same change.
- Never serve an app with `allow-same-origin`; never give an app a token, a cookie, message
  bodies or another channel's data.
- Token changes go through the ledger (`src/server/tokens/ledger.ts` reason list) inside a
  transaction; a stake/payout/cancel must be idempotent and pass the guards in §13 of the
  spec.
- New event names go into `SERVER_EVENTS` in `src/server/observability/events.ts`; never log
  a token or a member's private data.
- Run `npx tsc -p tsconfig.server.json --noEmit`, the relevant `node --import tsx --test`
  files, and `vue-tsc` for client changes; the orchestrator runs the full gate.
