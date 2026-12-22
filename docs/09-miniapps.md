# 09 — Mini-app framework: specification

Status: **specified, not built** (2026-12-22). Decided shape: `D-66`. Requirements `FR-64`…
`FR-71`, `NFR-19`/`NFR-20`. Builder guide: `miniapps/README.md`; starter files:
`miniapps/_template/`. `docs/08-minigames-and-fun.md` holds the fun-feature catalogue and
the open questions (`O-39`, `O-42`).

## 1. Purpose and scope

A friend writes a small static web app (coin duel, roulette, poker board, race…), an admin
installs it, and any channel can launch it for a live session: the app sees who is in the
channel, takes token stakes into a server-held escrow, and reports a settlement. The chat
relays its small state messages and shows a session card and a result line.

**In v1:** static bundles only (no server-side app code, no build step required), sandboxed
iframe, versioned postMessage bridge, server-enforced escrow, owner-declared settlement with
a public audit trail, admin kill switch.

**Out of v1:** server-run game engines for provably fair play, private per-player app state
(`state.private`), app access to message bodies or other channels, paid apps, native hosts.

## 2. Vocabulary

| Term | Meaning |
|------|---------|
| **Mini-app** | One installed bundle: a manifest plus static files, identified by `id`. |
| **Session** | One launch of a mini-app in one conversation; holds players, stakes, pot, state and outcome. |
| **Host** | The BrownTown client: renders the iframe, owns the session panel, relays bridge calls to the server. |
| **Bridge** | The versioned postMessage protocol between an app iframe and the host. |
| **Escrow / pot** | Tokens moved out of players' balances into `game_stakes` for a session; the pot is their sum. |
| **Stake** | One player's escrowed amount in a session. |
| **Settlement** | The owner's declaration of payouts that ends a session; validated server-side, paid to balances. |

## 3. App package and manifest

An app is a directory with `manifest.json` at its root and its static assets:

```
<id>/
  manifest.json
  index.html        # entry
  app.js
  style.css
  icon.svg          # 64×64 suggested
```

```jsonc
{
  "id": "coin-duel",              // ^[a-z0-9][a-z0-9-]{1,31}$
  "name": "Coin Duel",            // ≤40 chars, shown in the launcher and session card
  "version": "0.1.0",             // semver
  "description": "Two players, one coin.",   // ≤160 chars
  "entry": "index.html",          // relative path, must stay inside the bundle
  "icon": "icon.svg",             // optional, png/svg/webp
  "players": { "min": 2, "max": 2 },   // 1 ≤ min ≤ max ≤ 10
  "permissions": ["members", "stake", "settle"],
  "maxStake": 20                  // optional, default 20, capped at 50
}
```

Validation on install (all fields checked, unknown fields rejected):

| Rule | Value |
|------|-------|
| Bundle | zip only, ≤2 MB uncompressed, ≤50 files, no symlinks, no path traversal; allowed file types: `.html .js .mjs .css .json .svg .png .jpg .webp .woff2 .txt` |
| `permissions` | subset of `members`, `stake`, `settle`, `storage`, `state`; each enables the matching bridge methods |
| `players` | integer bounds; `max` ≤ number of channel members at launch is enforced at session time |
| `id` | unique; re-upload replaces the bundle only while no session is open |

Built-in apps live in the repo under `miniapps/<id>/` and are installed by the deploy;
uploaded apps live under `data/miniapps/<id>/`.

## 4. Serving, sandbox and headers

- The host loads `<iframe src="/miniapps/<id>/<entry>?session=<sessionId>" sandbox="allow-scripts">`.
  **No `allow-same-origin`**, so the app has an opaque origin: it cannot read our cookies,
  `localStorage`, or the parent DOM.
- Static responses: `Content-Type` by extension, `X-Content-Type-Options: nosniff`,
  `Cache-Control: private, max-age=300` (no-cache on manifest), and for the entry HTML a CSP
  `default-src 'self' data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'`.
  `connect-src 'none'` means an app cannot call `fetch` at all — every server interaction
  goes through the bridge.
- No service workers, no popups, no top navigation (`sandbox` without `allow-top-navigation`).
- The app never receives the session token or any cookie.

## 5. Lifecycle

1. **Launch** — a member picks an enabled app in the launcher (composer "+" menu). Host:
   `POST /api/miniapps/:id/sessions {conversationId}` → server creates the session
   (`status='open'`), posts a session message in the conversation (rendered as a card: app
   name, icon, "Open", "Join", player count, pot), and returns `{session}`.
2. **Join** — members press Join on the card (or the host joins the opener automatically
   when `players.min` allows). `POST /api/miniapps/sessions/:id/join`. Join is allowed while
   `status='open'` and players < `max`.
3. **Stake** — each player stakes via the app's `stake` bridge call (host relays
   `POST …/stake`). Stakes move balance → escrow in the ledger. A player with no stake may
   still play if the app allows zero stakes; settlement only pays staked players.
4. **Play** — the app runs in the players' iframes. State relays between participants go
   through `state` (a ≤4 KB JSON blob posted by the owner or the current turn player,
   broadcast to session participants as `miniapp.session.updated`). The app is responsible
   for turn rules and for agreeing on the state; the server only stores/relays it.
5. **Settle** — the session owner's host calls `settle(payouts)`; the server validates,
   credits balances, marks the session `settled`, and posts a result line in the
   conversation. On success the host closes the session panel for everyone.
6. **Cancel** — the owner or an admin may cancel while unsettled: all stakes refunded,
   status `cancelled`. After settlement only an admin ledger adjustment can reverse.

States: `open` → `settled` | `cancelled` | `abandoned` (no activity for 24 h: refunded).

## 6. Bridge protocol v1

Messages are JSON over `window.postMessage`. Every message has an envelope:

```jsonc
// host → app (request) and app → host (response)
{ "v": 1, "id": "r7", "kind": "req", "method": "stake", "params": { "amount": 5 } }
{ "v": 1, "id": "r7", "kind": "res", "ok": true, "result": { "staked": 5, "balance": 45 } }
{ "v": 1, "id": "r7", "kind": "res", "ok": false, "error": { "code": "insufficient_tokens", "message": "Not enough tokens" } }
// host → app (event, no id)
{ "v": 1, "kind": "event", "event": "session.updated", "data": { … } }
```

- The app starts by calling `ctx` (or waiting for the host's `ready` event). Requests time
  out after 5 s (`timeout`). Unknown methods answer `{code:"unknown_method"}`.
- **App → host methods** (permission needed in brackets):

| Method | Params | Result |
|--------|--------|--------|
| `ctx` | — | `{sessionId, appId, conversation:{id,name,kind}, viewer:{id,displayName,flair,avatarUrl}, members:[{id,displayName,flair,avatarUrl,presence}], theme:{mode,palette}, day:"YYYY-MM-DD", limits:{maxStake}}` |
| `members` `[members]` | — | `{members:[…]}` fresh list of conversation members (person accounts only; agents included with `kind:"agent"`) |
| `balance` `[members]` | `{userId?}` | `{userId, balance}` — self or public balance of a member |
| `session` | — | `{id, status, ownerId, players:[{userId, staked}], pot, maxStake}` |
| `stake` `[stake]` | `{amount}` | `{staked, balance}` — integer 1…maxStake; moves tokens to escrow (ledger `game_stake`) |
| `state` `[state]` | `{blob}` (≤4 KB) | `{version}` — store + broadcast; owner or a staked player only |
| `settle` `[settle]` | `{payouts:[{userId, amount}]}` | `{ok:true}` — owner only; server enforces §8 |
| `storage.get` `[storage]` | `{key}` | `{value: unknown \| null}` |
| `storage.set` `[storage]` | `{key, value}` | `{ok:true}` — key ≤64 chars, value ≤8 KB, ≤32 keys per app per channel |
| `close` | — | closes the panel for this viewer only |

- **Host → app events**: `host.ready` (bridge up), `session.updated` (session/player/pot/state
  changed — includes `stateVersion` and the relayed `blob`), `members.changed`,
  `theme.changed`.
- Apps must tolerate reconnect: on load they call `ctx`, `session`, and read the latest
  `state`.
- The host validates every inbound message: known method, correct types, size limits, and
  maps errors to the `{code, message}` shape above. Nothing from the bridge is forwarded
  verbatim to the server.

## 7. Server HTTP API

All require a session cookie and the origin guard. Membership is checked on the conversation.

| Method | Path | Auth | Body → Answer |
|--------|------|------|---------------|
| GET | `/api/miniapps` | user | `{apps:[{id,name,version,description,icon,players,permissions,maxStake,enabled}]}` |
| POST | `/api/miniapps/:id/sessions` | member | `{conversationId}` → 201 `{session}` (also posts the session card message) |
| GET | `/api/miniapps/sessions/:id` | member | `{session:{id,appId,conversationId,status,ownerId,players:[{userId,staked}],pot,maxStake,stateVersion,stateBlob,createdAt,settledAt}}` |
| POST | `/api/miniapps/sessions/:id/join` | member | `{}` → `{session}` |
| POST | `/api/miniapps/sessions/:id/stake` | joined player | `{amount}` → `{staked, balance, pot}`; errors `insufficient_tokens` 409, `stake_limit` 409, `session_closed` 409, `not_in_session` 403 |
| POST | `/api/miniapps/sessions/:id/state` | owner or staked player | `{blob}` ≤4 KB → `{version}`; WS `miniapp.session.updated` |
| POST | `/api/miniapps/sessions/:id/settle` | owner | `{payouts:[{userId, amount}]}` → `{session}`; errors `invalid_payout` 400, `payout_exceeds_pot` 409, `not_owner` 403, `already_settled` 409 |
| POST | `/api/miniapps/sessions/:id/cancel` | owner or admin | `{}` → `{session}` (refunds every stake) |
| GET | `/miniapps/:id/*` | any (static) | bundle file with the headers of §4 |
| GET | `/api/admin/miniapps` | admin | installed apps with storage usage and open sessions |
| POST | `/api/admin/miniapps` | admin | multipart zip → validated manifest, installed disabled |
| PATCH | `/api/admin/miniapps/:id` | admin | `{enabled?, channelIds?}` — enabled globally or restricted to listed channels |
| DELETE | `/api/admin/miniapps/:id` | admin | refused while a session is open |
| GET | `/api/admin/miniapps/sessions?limit=` | admin | recent sessions incl. outcome and payouts |

WebSocket frame (server → client): `{ "t": "miniapp.session.updated", "conversationId": N,
"sessionId": M, "stateVersion": V }` — a ping to refetch `GET /api/miniapps/sessions/:id`.

## 8. Tokens, escrow and settlement

Ledger reasons added in the governance ledger: `game_stake` (negative), `game_payout`
(positive), `game_refund` (positive). `spend()` is reused for stakes.

- **Stake** — one row in `game_stakes(session_id, user_id, amount)` added per call (a player
  may stake once; a second call adds to their stake), and one `game_stake` ledger row.
  Caps: `amount` ≤ `manifest.maxStake`; per-user day total across game stakes ≤
  `governance_settings.game_daily_stake_cap` (default **50**); session pot ≤ 10 × maxStake.
- **Settle** — body `payouts`: each `{userId, amount}` with integer `amount ≥ 0`; every
  payee must be in `game_players`; total ≤ pot; one shot (`status='open'` guard, single
  transaction); each payee gets a `game_payout` ledger row; the remainder stays uncredited
  and is logged (`pot - paid`). Settlement is recorded on the session (`payouts_json`,
  `settled_at`, `settled_by`).
- **Cancel / abandon** — every stake gets a `game_refund` row; session `cancelled` (or
  `abandoned` after 24 h idle).
- **Corrections** — an admin adjustment is a separate `admin_adjust` ledger row with an
  audit entry; the session record is never rewritten.
- **Trust (accepted `D-66`)**: results are declared by the session owner's client because
  the game runs in the browser. Every stake, state version and payout is public in the
  session card/result line and the console log; an admin can correct a settlement. Stakes
  are play money with no cash-out. Sport is expected.

Data model:

```sql
CREATE TABLE miniapps (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL,
  description TEXT, entry TEXT NOT NULL, icon TEXT, manifest_json TEXT NOT NULL,
  max_stake INTEGER NOT NULL DEFAULT 20, enabled INTEGER NOT NULL DEFAULT 0,
  storage_bytes INTEGER NOT NULL DEFAULT 0, installed_by INTEGER REFERENCES users(id),
  installed_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE miniapp_channels (app_id TEXT REFERENCES miniapps(id) ON DELETE CASCADE,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
  PRIMARY KEY (app_id, conversation_id));
CREATE TABLE game_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL REFERENCES miniapps(id),
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id), status TEXT NOT NULL
    CHECK (status IN ('open','settled','cancelled','abandoned')),
  state_blob TEXT, state_version INTEGER NOT NULL DEFAULT 0,
  pot INTEGER NOT NULL DEFAULT 0, max_stake INTEGER NOT NULL,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  payouts_json TEXT, settled_at INTEGER, created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE game_players (session_id INTEGER REFERENCES game_sessions(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id), staked INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL, PRIMARY KEY (session_id, user_id));
CREATE TABLE game_stakes (session_id INTEGER NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id), amount INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE miniapp_kv (app_id TEXT NOT NULL, conversation_id INTEGER NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, conversation_id, key));
```

## 9. Security and trust

- Untrusted code boundary: sandbox without same-origin, CSP with `connect-src 'none'`, no
  cookies, no storage access to the host origin.
- Bundle validation on upload: zip limits above, manifest schema, file-type allowlist, no
  symlinks/traversal; the extracted directory is served read-only.
- Host bridge validates types and caps; the server re-validates everything (amounts,
  membership, owner, state size).
- The app sees the **member list** (names, flair, avatars, presence) and public balances —
  never message bodies, never other channels, never private ledger reasons.
- Admin kill switch: disabling an app cancels nothing but blocks new sessions; the console
  "Cancel" button ends open sessions with a full refund.
- Everything emits operator events: `miniapp.installed`, `miniapp.session_opened`,
  `miniapp.joined`, `miniapp.staked`, `miniapp.settled`, `miniapp.cancelled`,
  `miniapp.state`, `miniapp.settlement_failed`.

## 10. Console: Mini-apps section

List (name, id, version, enabled, storage, open sessions), install (zip upload), enable /
disable, per-channel allow-list, recent sessions with stake/payout and outcome, a "Cancel
session" action (refund), delete, and the settlement log. Admin actions go to `admin_audit`.

## 11. Built-in fun batch (FR-71, independent of the framework)

| Item | Rule | Default cost |
|------|------|--------------|
| Coin flip / dice roll | `/flip [1-50]` or `/roll [d6] [1-50]` — a stake is escrowed and paid back double on win, zero on loss, 50/50 or uniform; result posted as a bot-style message | stake ≥ 1; max 50 |
| Token drop | `POST /api/conversations/:id/drops {amount 5..50}` debits the dropper and posts a claim card; the first member to claim within 60 s receives it (one claim each, atomic `UPDATE … WHERE claimed_by IS NULL`) | amount + 1 |
| Prediction bets on polls | On any open yes/no poll, `POST /api/polls/:id/bets {optionId, amount}` escrows; when the poll closes, the pot divides pro-rata among winners of the winning option (remainder to the highest stake, tie broken by earliest bet); refunds if no winner or a tie | stake |
| Emoji rain | `POST /api/messages/:id/rain` — spends 2 tokens, broadcasts a client-only confetti frame to the conversation | 2 |
| Temporary display name | Action `set_member_display_name {userId, name ≤32, durationHours 8}` — override in `display_overrides`, auto-revert sweep (same pattern as flair) | 5 |

Each maps to new `governance_settings` rows where it has a price, uses the existing ledger,
and emits events (`fun.flip`, `fun.drop_created`, `fun.drop_claimed`, `poll.bet_placed`,
`fun.rain`, …).

## 12. Developer workflow

1. Copy `miniapps/_template/` to `miniapps/<your-id>/`; edit `manifest.json` and `app.js`.
2. Open `miniapps/_dev/harness.html` (provided when the framework ships) to run against a
   fake host (`ctx`, fake members/balances, stubs for `stake`/`settle`).
3. Test through the real server (`npm run dev:server`, admin upload, launch in a channel).
4. Submit: zip the folder for admin install, or open a PR adding it under `miniapps/<id>/`
   (built-ins are loaded on deploy). Required: `miniapps/README.md` checks in §13 accepted.

## 13. Acceptance for the implementation

- Upload rejects oversize zips, symlinks, traversal paths and unknown manifest fields.
- An installed app's iframe cannot read `document.cookie` of the host or call `fetch`
  (verified in a browser).
- Launch → join → stake → settle end to end on the host: balances move 5 out and back
  correctly, ledger shows `game_stake` and `game_payout`, card and result line appear in the
  chat, console log carries the events.
- Settlement guards: double settle refused, payout > pot refused, non-owner refused, payee
  outside the session refused, cancel refunds every stake, abandon after 24 h refunds.
- `storage` quota enforced; `state` >4 KB refused; disabled app returns 403 on launch.
- Built-in batch: `/flip` win and loss totals, drop single-claim under concurrent claims,
  poll bet pro-rata split with remainder, rain debits once, display-name override reverts.
