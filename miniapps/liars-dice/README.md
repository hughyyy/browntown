# Liar's Dice

BrownTown built-in mini-app (`FR-73`, `docs/09-miniapps.md` §14.8). 2–6 players buy in
with 1 token each; the last player with dice takes the pot.

## Rules

- **Buy-in** — a joined player with `staked = 0` sees **Buy in (1 token)**, which calls
  `host.call("stake", { amount: 1 })` (`maxStake: 1`). The owner can **Start** once at
  least two players are bought in (`action { type: "start" }`).
- **Roster** — players who bought in when the game starts, in `session.players` (join)
  order. Each starts with **5 dice**.
- **Roll & ready** — each alive player rolls their remaining dice locally with
  `crypto.getRandomValues`, saves `{ dice: [...] }` through `state.private`, and posts
  `action { type: "ready", payload: { count } }`. Once every alive player is ready, the
  owner opens bidding with `action { type: "round", payload: { round: n } }`.
- **Bidding** — turn order is the roster order. The first bidder of round 1 is the first
  alive player; from round 2 the bidding starts with the next alive player after the
  previous round's loser. A player on turn either:
  - `bid { quantity, face }` — opening bid needs `quantity >= 1`, `face` 1–6; every later
    bid must raise: `quantity` greater, or the same `quantity` with a higher `face`; or
  - `challenge` — only when a bid exists.
- **Reveal** — after a challenge, every alive player posts
  `action { type: "reveal", payload: { dice } }` from their private dice. When all are
  revealed, the bid **stands** if the total count of the bid face across all alive dice
  is `>= quantity`; the challenger then loses a die. Otherwise the bid fails and the
  bidder loses a die.
- **Elimination & rounds** — a player at 0 dice is out. If more than one player remains,
  the next round starts (`round = n + 1`): survivors reroll their remaining dice and
  ready again. The phase list is `lobby`, `rounds`, `bidding`, `reveal`, `game-over`.
- **Winner & settle** — when one player remains the phase is `game-over`; the owner calls
  `host.call("settle", { payouts: [{ userId: winnerId, amount: session.pot }] })` once.

`game.js` holds the whole pure reducer (`applyAction(state, action, session)` and
`reduceActions(actions, session)`) with declarations in `game.d.ts`. `app.js` only wires
the DOM and the host bridge: it re-renders from `ctx`, `session` and the ordered action
log on every `session.updated`, and drives the local roll/ready/reveal steps.

## Trust model

Dice are rolled and stored on each player's own browser (`state.private`), so a player
can lie about their own dice when posting `ready`/`reveal` — the server never verifies
private values. This is accepted for a play-money game: every bid, challenge, reveal and
state transition is public in the session's ordered action log (visible in the UI and to
reducers on every client), and the owner's settlement is audited by the host. Cheating
is possible; sport is expected. The reducer validates every action deterministically so
all honest clients agree on the outcome given the same action log.

## Files

```
manifest.json   id liars-dice, 2–6 players, permissions members/stake/state/settle,
                maxStake 1, maxPayout 0 (pot-bound settlement)
index.html      entry
style.css       light/dark tokens; honours ctx.theme.mode via [data-theme]
app.js          DOM + bridge wiring (no game rules)
game.js         pure rules (ES module, no DOM)
game.d.ts       TypeScript declarations for game.js
bridge.js       reference host bridge copied from miniapps/_template/bridge.js;
                connect() is marked async (the template copy omits it while
                awaiting host.ready, which is a SyntaxError in browsers)
icon.svg        64×64 dice icon
README.md       this file
```

## Bridge calls used

`ctx`, `members`, `session`, `stake`, `state.private`, `action`, `settle`; event
`session.updated`. No `fetch`/XHR/WebSocket/localStorage; the iframe needs no cookies.

## Testing

```sh
node --import tsx --test test/miniapps/liars-dice.test.ts
node --check miniapps/liars-dice/app.js
```

Open `miniapps/_dev/harness.html?app=../liars-dice/index.html` over HTTP for a fake host
(stake/settle buttons, `session.updated` pushes), or run the server and launch the
built-in app from a channel.
