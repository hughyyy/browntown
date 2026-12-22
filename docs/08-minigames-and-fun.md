# 08 — Fun features and the mini-app framework (proposal)

Follow-on from the governance batch (`docs/06-governance.md`): what else is worth voting on
and spending tokens on, and how friends can build their own games that plug into the chat.
Nothing here is built; each item is marked with a rough size (S / M / L) and whether it needs
the mini-app framework. The framework shape was accepted as `D-66` and is specified in
[`09-miniapps.md`](09-miniapps.md); the builder guide is `miniapps/README.md`.

## 1. Quick wins (no framework needed)

All of these reuse what exists: the action catalogue (`actions`/`action_proposals`), polls,
the token ledger, events and the console. Costs are defaults, adjustable in Governance
settings.

| Idea | How it works | Cost | Size |
|------|--------------|------|------|
| **Coin flip / dice roll** | `/flip [bet]` or a "Roll" button in the composer: a 1-token stake on a coin or d6, a bot message announces the result. A tiny built-in action, no app needed. | 1 | S |
| **Token drop** | Someone drops 10–50 tokens into the channel as a "treasure"; the first member to tap Claim within a minute takes it (one claim per user, outcome public). | drop amount + 1 | S |
| **Prediction bet on a poll** | On any open yes/no poll, a "Bet" button: pick an outcome and stake N tokens. When the poll closes, the pot splits proportionally among correct bets (pro-rata, no house cut). Ties/no votes refund. Reuses polls + escrow. | stake | M |
| **Emoji rain / confetti on a message** | Spend 2 tokens to trigger a client-side burst on a message for everyone in the room. Pure fun, no state. | 2 | S |
| **Temporary display name** | Action `set_member_display_name {userId, name, durationHours=8}`: display name overridden for 8 h, then reverts. Same mechanism as flair overwrite. | 5 | S |
| **Slow mode** | Action `set_channel_slowmode {channelId, seconds, durationHours}`: one message per user per N seconds for a period; vote to annoy or to calm. | 5 | M |
| **Channel emoji slot** | Action `add_channel_emoji`: upload a tiny image that becomes a custom reaction usable in that channel. Vote to approve. | 5 | M |
| **Rename a channel for a day** | Action `set_channel_name {channelId, name, durationHours=24}`; the original returns at expiry. | 5 | S |
| **Lottery ticket** | Buy a 5-token ticket for the daily draw; at UTC midnight one ticket holder takes the pot (server-side, no framework). | 5 | S |
| **Highlight / star a message** | Like a pin but cosmetic and unlimited (no cost or 1 token): highlighted messages get a glow in the room. | 1 | S |
| **"Theme prank"** | Action `set_member_theme {userId, theme, durationHours=8}` — sets another user's palette for 8 h. Opt-out in settings. | 5 | S |
| **Vote to change the group icon** | Upload candidate images as poll options, the winning image becomes the group avatar. Small extension of polls. | 5 | M |

My picks for the next batch, cheapest fun-per-line: **coin flip/dice + token drop + prediction
bets on polls + emoji rain + temporary display name** (all small, four reuse governance
directly).

## 2. Mini-app framework — games built by friends

Goal: anyone can write a small static web app; it embeds in the chat, sees who is in the
channel, takes wagers and reports a result, without being trusted with cookies, keys or the
token ledger.

### 2.1 What an app is

A folder with a manifest and static assets, installed by an admin:

```
miniapps/
  coin-duel/
    manifest.json
    index.html
    app.js
    style.css
```

```jsonc
// manifest.json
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

Apps are served from our origin under `/miniapps/<id>/` and rendered inside
`sandbox="allow-scripts"` (no `allow-same-origin`), so the app gets an opaque origin: no
cookies, no localStorage of ours, no DOM access to the chat. Everything it wants from the app
comes over `postMessage` through a host bridge.

Installation: an admin uploads a zip (size cap, e.g. 2 MB, no symlinks) on the console
"Mini-apps" page, sees the manifest, enables it per channel or everywhere. Keeping apps in
the repo under `miniapps/` is also supported for the built-ins.

### 2.2 Lifecycle

1. **Launch** — a member opens the launcher (button in the composer "+" menu), picks an
   enabled app; the client calls `POST /api/miniapps/:id/sessions {conversationId}`.
   The server creates a `game_session` (`open`), and posts a session card message in the
   thread ("🎲 Coin Duel — 1/2 players — Join / Open").
2. **Join** — other members press Join (or the app's UI does so via the bridge). The server
   adds them to `game_players`.
3. **Stake** — each player's stake moves from their daily balance into the session escrow
   through the ledger (reason `game_stake`, negative delta); balances drop immediately and
   the card shows the pot.
4. **Play** — the app runs entirely in the iframes of the players (and spectators see a
   read-only view). Turn state is the app's business; the host relays small JSON messages
   through the server (`game.updated`) when the app wants players' views to agree.
5. **Settle** — the session owner's client calls `settle(payouts)`; the server checks the
   invariants below, writes `transfer_in`-style credits (reason `game_payout`), marks the
   session `settled`, and posts the result line in chat ("Ada won 40 from Bob").
6. **Cancel** — the owner (or an admin) can cancel before settlement: every stake is
   refunded in full; after settlement only an admin adjustment can reverse.

### 2.3 Bridge API (host ↔ app)

Versioned postMessage protocol: `{v:1, id, kind:"req"|"res"|"event", method, params|result}`.

| Method (app → host) | Returns | Notes |
|---------------------|---------|-------|
| `ctx` | `{sessionId, appId, conversation:{id,name}, viewer, members, theme, day}` | `viewer` has `{id, displayName, flair, avatarUrl}`; `members` carries the channel member list (id, displayName, flair, avatarUrl, presence) |
| `members` | same list, fresh | requires `members` permission |
| `balance` | `{userId, balance}` for viewer or public balance of a member | never the ledger |
| `stake` | `{staked, balance}` | requires `stake`; server enforces `maxStake`, balance, session state |
| `settle` | `{ok}` | requires `settle`; only the session owner's client; payouts validated server-side |
| `storage.get/set(key, value)` | per app × channel KV, 8 KB per key, 32 keys | small persistent state (high scores) |
| `on(event, handler)` | events: `members.changed`, `session.updated`, `theme.changed` | host → app |
| `close()` | closes the panel for this viewer | |

Host → app events flow from new WS frames (`miniapp.session.updated`) and the existing
conversation store. Apps never receive message bodies, tokens, or other channels' data.

### 2.4 Server endpoints

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/miniapps` | enabled apps + manifests |
| POST | `/api/miniapps/:id/sessions` | launch in a conversation (members only) |
| GET | `/api/miniapps/sessions/:id` | session, players, stakes, pot |
| POST | `/api/miniapps/sessions/:id/join` | join |
| POST | `/api/miniapps/sessions/:id/stake` | escrow stake (ledger spend `game_stake`) |
| POST | `/api/miniapps/sessions/:id/state` | relay an app state blob (≤4 KB, owner or current turn player), broadcast `miniapp.session.updated` |
| POST | `/api/miniapps/sessions/:id/settle` | `{payouts: [{userId, amount}]}` owner only |
| POST | `/api/miniapps/sessions/:id/cancel` | refund all stakes |
| GET | `/miniapps/:id/...` | static bundle, sandbox headers |
| admin | `/api/admin/miniapps` | upload, enable, disable, delete, per-channel allow |

### 2.5 Token rules and trust

- Escrow is a server row, not a promise: `game_stakes(session_id, user_id, amount)`; the
  ledger records the spend at stake time. The pot is the sum of stakes.
- Settlement invariants, checked server-side: payouts are non-negative integers; the sum is
  **≤ pot** (remainder — a rake or an abandoned chip — is credited to nobody and logged);
  every payee is a staked player; no balance can go negative; settlement runs once
  (`status` guard) inside one transaction.
- **Trust:** the app's logic runs in the players' browsers, so the result is only as honest
  as the app and the person submitting it. For play-money among friends that is acceptable
  when every stake and payout is public in the thread and in the console log. An admin can
  correct a settlement (`admin_adjust` ledger row, audit trail).
- Caps: `maxStake` per manifest (default 20), one open session per app per channel, and a
  per-user daily game-stake cap (default 50 = one day's allowance).
- The console gains a Mini-apps section: enabled apps, recent sessions, settlement history,
  and a kill switch per app.

### 2.6 Developer kit

- `miniapps/_template/` — manifest + minimal app + `bridge.js` (typed wrapper for the
  postMessage protocol; no build step).
- `miniapps/_dev/harness.html` — opens the app in an iframe with a fake host: mock members,
  fake balances, a button to inject state, so a game can be played solo in a browser before
  it is installed.
- `sdk/bridge.d.ts` — the protocol types, generated from the server's TypeScript.
- A two-page guide (`miniapps/README.md`): manifest fields, bridge methods, the settlement
  contract, and a 30-line coin-flip example.

### 2.7 Why this shape works for poker, roulette and races

- **Coin flip / dice duel** — one `stake` + one `settle`; the server could even run the
  randomness itself if we add a `random` method later.
- **Poker** — long-lived session: players join and stake, the app keeps hands in its own
  memory and relays private views through `state` (per-player payloads would need a
  `state.private` method; otherwise it stays a single shared table like a video-call
  poker app with a trusted dealer).
- **Roulette** — players stake on numbers; the app spins (client-side RNG, public); one
  `settle` with the winning payouts.
- **Race** — players pick racers and wager; the race runs on the owner's screen and streams
  `state` updates; the finish order settles.

A poker game whose result must be provably fair to a suspicious friend would need a
server-run engine (not a browser app); the framework deliberately stays "trust the table,
everything is public" for v1.

## 3. Suggested order

1. **Built-in fun batch** (no framework): coin flip/dice, token drop, prediction bets on
   polls, emoji rain, temporary display name action. One wave, mostly server + small UI.
2. **Mini-app framework v1**: manifests + upload + sandboxed iframe + bridge (`ctx`,
   `members`, `balance`, `stake`, `settle`, `storage`) + session card + console section;
   ship the coin-duel template as the reference app.
3. **Friend-built games**: poker/roulette/race arrive through the framework; add
   `state.private` only if a game needs hidden information.

## 4. Open questions

| ID | Question | Recommendation |
|----|----------|----------------|
| O-39 | Which quick wins go in the first batch? | coin flip/dice, token drop, poll prediction bets, emoji rain, temp display name |
| O-40 | Settlement trust for games: owner-declared result with public logging and admin correction (v1) or a server-run engine for anything with stakes? | owner-declared for v1; revisit if friends stop trusting it |
| O-41 | Mini-app install: admin zip upload only, or also auto-load from a `miniapps/` folder in the repo? | zip upload in the console + built-ins in the repo |
| O-42 | Stake caps: `maxStake` per app (default 20) and a per-user daily game-stake cap (default 50)? | accept both defaults |
| O-43 | Do apps ever get message bodies or only the member list? | member list only in v1 |
