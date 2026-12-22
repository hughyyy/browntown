// Liar's Dice — DOM + host bridge only. All rules live in ./game.js.
import { connect } from "./bridge.js";
import { allReady, isValidBid, reduceActions } from "./game.js";

const DIE_FACES = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
const ERROR_MESSAGES = {
  insufficient_tokens: "Not enough tokens to buy in.",
  stake_limit: "Stake limit reached for this session.",
  session_closed: "This session is closed.",
  not_in_session: "Join the session from the card first.",
  not_owner: "Only the session owner can do that.",
  forbidden: "Your mini-app permissions do not allow that.",
  already_settled: "This session is already settled.",
  rate_limited: "Too many actions — slow down a moment.",
};

const host = await connect();
const ctx = await host.call("ctx");
let current = await host.call("session");

const names = new Map();
for (const member of ctx.members ?? []) names.set(member.id, member.displayName);
try {
  const fresh = await host.call("members");
  for (const member of fresh.members ?? []) names.set(member.id, member.displayName);
} catch {
  // ctx.members is already a usable member list.
}

const root = document.getElementById("root");
const titleEl = document.getElementById("title");
const whoEl = document.getElementById("who");
titleEl.textContent = "Liar's Dice";
whoEl.textContent = ctx.viewer?.displayName ? `Playing as ${ctx.viewer.displayName}` : "";

if (ctx.theme?.mode === "dark" || ctx.theme?.mode === "light") {
  document.documentElement.dataset.theme = ctx.theme.mode;
}

const inFlight = new Set();
const failedAuto = new Set();
let notice = null;
let bidDraft = { key: "", quantity: "", face: "1" };
let settleDone = false;

function displayName(userId) {
  return names.get(userId) ?? `Player ${userId}`;
}

function errorText(error) {
  if (!error) return "Something went wrong.";
  if (error.code && ERROR_MESSAGES[error.code]) return ERROR_MESSAGES[error.code];
  return error.message ?? "Something went wrong.";
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === "") continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.append(child);
    else node.append(document.createTextNode(String(child)));
  }
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null) continue;
    if (key === "class") node.className = String(value);
    else if (key === "text") node.textContent = String(value);
    else if (key === "disabled") node.disabled = Boolean(value);
    else if (key === "selected") node.selected = Boolean(value);
    else if (key === "value") node.value = String(value);
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else node.setAttribute(key, String(value));
  }
  appendChildren(node, children);
  return node;
}

function dieGlyph(die) {
  const glyph = DIE_FACES[die - 1] ?? String(die);
  return el("span", {
    class: "die",
    title: `Die ${die}`,
    "aria-label": `Die ${die}`,
    text: glyph,
  });
}

function rollDice(count) {
  const dice = [];
  // 2^32 is not a multiple of 6; reject the last four values to stay uniform.
  const limit = 4294967292;
  while (dice.length < count) {
    const words = new Uint32Array(Math.max(1, count - dice.length));
    crypto.getRandomValues(words);
    for (const word of words) {
      if (word < limit) {
        dice.push((word % 6) + 1);
        if (dice.length === count) break;
      }
    }
  }
  return dice;
}

function readPrivateDice(sessionView, expectedCount) {
  const blob = sessionView.privateBlob;
  if (!blob || typeof blob !== "object" || !Array.isArray(blob.dice)) return null;
  if (expectedCount !== undefined && blob.dice.length !== expectedCount) return null;
  for (const die of blob.dice) {
    if (!Number.isInteger(die) || die < 1 || die > 6) return null;
  }
  return [...blob.dice];
}

function statusLabel(sessionView, state) {
  if (sessionView.status !== "open") {
    return sessionView.status === "settled" ? "Settled" : "Closed";
  }
  switch (state.phase) {
    case "rounds":
      return `Round ${state.round} — rolling`;
    case "bidding":
      return `Round ${state.round} — bidding`;
    case "reveal":
      return `Round ${state.round} — reveal`;
    case "game-over":
      return "Game over";
    default:
      return "Lobby";
  }
}

function draftKey(state) {
  const bid = state.bid;
  return `${state.round}:${state.turn}:${bid?.userId ?? "none"}:${bid?.quantity ?? 0}:${bid?.face ?? 0}`;
}

function draftFor(state) {
  const key = draftKey(state);
  if (bidDraft.key !== key) {
    bidDraft = {
      key,
      quantity: String(state.bid ? state.bid.quantity : 1),
      face: state.bid ? String(state.bid.face) : "1",
    };
  }
  return bidDraft;
}

async function reloadSession() {
  try {
    const fresh = await host.call("session");
    if (fresh && Array.isArray(fresh.players) && Array.isArray(fresh.actions)) {
      current = fresh;
      render();
    }
  } catch {
    // The next session.updated event (or user action) will catch up.
  }
}

async function withBusy(key, fn) {
  if (inFlight.has(key)) return;
  inFlight.add(key);
  notice = null;
  render();
  try {
    await fn();
  } catch (error) {
    notice = { kind: "error", text: errorText(error) };
  } finally {
    inFlight.delete(key);
    render();
  }
}

function onSessionUpdated(next) {
  if (!next || typeof next !== "object") return;
  if (!Array.isArray(next.players) || !Array.isArray(next.actions)) {
    void reloadSession();
    return;
  }
  current = next;
  render();
}

async function runAuto(sessionView, state) {
  if (sessionView.status !== "open") return;
  const viewerId = ctx.viewer.id;
  if (!state.players.includes(viewerId) || !state.alive.includes(viewerId)) return;

  if (state.phase === "rounds" && !state.ready[viewerId]) {
    const key = `ready:${state.round}:${viewerId}`;
    if (inFlight.has(key) || failedAuto.has(key)) return;
    inFlight.add(key);
    try {
      notice = null;
      const count = state.diceCount[viewerId];
      const dice = rollDice(count);
      await host.call("state.private", { blob: { dice } });
      await host.call("action", { type: "ready", payload: { count } });
    } catch (error) {
      failedAuto.add(key);
      notice = { kind: "error", text: errorText(error) };
      render();
    } finally {
      inFlight.delete(key);
    }
    return;
  }

  if (state.phase === "reveal" && state.reveals[viewerId] === undefined) {
    const key = `reveal:${state.round}:${viewerId}`;
    if (inFlight.has(key) || failedAuto.has(key)) return;
    inFlight.add(key);
    try {
      notice = null;
      let dice = readPrivateDice(sessionView, state.diceCount[viewerId]);
      if (dice === null) {
        dice = rollDice(state.diceCount[viewerId]);
        await host.call("state.private", { blob: { dice } });
      }
      await host.call("action", { type: "reveal", payload: { dice } });
    } catch (error) {
      failedAuto.add(key);
      notice = { kind: "error", text: errorText(error) };
      render();
    } finally {
      inFlight.delete(key);
    }
  }
}

function renderOutcome(outcome) {
  const bid = outcome.bid;
  const verdict = outcome.bidStands
    ? `Bid stands (${outcome.total} × ${bid.face} on the table) — ${displayName(outcome.challengerId)} loses a die.`
    : `Bid fails (${outcome.total} × ${bid.face} on the table) — ${displayName(outcome.bidderId)} loses a die.`;
  const followUp = outcome.eliminated !== null
    ? ` ${displayName(outcome.eliminated)} is out.`
    : ` ${displayName(outcome.loserId)} has ${outcome.loserDice} ${outcome.loserDice === 1 ? "die" : "dice"} left.`;
  return el("section", { class: `panel outcome ${outcome.bidStands ? "stand" : "fail"}` }, [
    el("h2", {}, `Round ${outcome.round} result`),
    el("p", {}, `${displayName(outcome.bidderId)} bid ${bid.quantity} × ${bid.face}; ${displayName(outcome.challengerId)} challenged.`),
    el("p", {}, [el("strong", {}, verdict), followUp]),
  ]);
}

function renderLobby(sessionView, state, { viewerId, owner, playerRow }) {
  const panel = el("section", { class: "panel" }, [el("h2", {}, "Lobby")]);
  panel.append(el("p", { class: "muted" }, "Each player buys in with 1 token. The owner starts once at least two players are bought in."));

  const list = el("ul", { class: "players" });
  const players = sessionView.players ?? [];
  if (players.length === 0) {
    list.append(el("li", { class: "muted" }, "No players joined yet — use Join on the session card."));
  }
  for (const player of players) {
    const tags = [];
    if (player.userId === sessionView.ownerId) tags.push(el("span", { class: "tag owner" }, "owner"));
    if (player.userId === viewerId) tags.push(el("span", { class: "tag you" }, "you"));
    list.append(el("li", { class: "player-row" }, [
      el("span", { class: "player-name" }, displayName(player.userId)),
      el("span", { class: "tags" }, tags),
      el("span", { class: `stake-pill${player.staked >= 1 ? " bought-in" : ""}` },
        player.staked >= 1 ? `bought in · ${player.staked}` : "not bought in"),
    ]));
  }
  panel.append(list);

  if (playerRow && playerRow.staked < 1) {
    const busy = inFlight.has("stake");
    panel.append(el("div", { class: "actions" }, [
      el("button", {
        class: "primary",
        disabled: busy,
        onclick: () => withBusy("stake", async () => {
          await host.call("stake", { amount: 1 });
          await reloadSession();
        }),
      }, busy ? "Buying in…" : "Buy in (1 token)"),
    ]));
  } else if (playerRow) {
    panel.append(el("p", { class: "ok" }, "You're bought in."));
  }

  if (owner) {
    const stakedCount = players.filter((player) => player.staked >= 1).length;
    const canStart = stakedCount >= 2;
    const busy = inFlight.has("start");
    const actions = el("div", { class: "actions" }, [
      el("button", {
        class: "primary",
        disabled: !canStart || busy,
        onclick: () => withBusy("start", async () => {
          await host.call("action", { type: "start" });
          await reloadSession();
        }),
      }, busy ? "Starting…" : "Start game"),
    ]);
    if (!canStart) {
      const missing = 2 - stakedCount;
      actions.append(el("span", { class: "muted" }, `Need ${missing} more bought-in player${missing === 1 ? "" : "s"}.`));
    }
    panel.append(actions);
  }
  return panel;
}

function renderTurnPanel(sessionView, state, { viewerId }) {
  if (state.phase === "bidding") {
    const panel = el("section", { class: "panel turn" });
    panel.append(el("p", { class: "turn-line" }, [
      el("strong", {}, state.turn === viewerId ? "Your turn" : `${displayName(state.turn)}'s turn`),
    ]));
    if (state.bid) {
      panel.append(el("p", { class: "bid-line" }, [
        "Current bid: ",
        el("strong", {}, `${state.bid.quantity} × ${state.bid.face}`),
        ` by ${displayName(state.bid.userId)}`,
      ]));
    } else {
      panel.append(el("p", { class: "muted" }, "No bid yet — open with quantity ≥ 1 and face 1–6."));
    }
    return panel;
  }
  if (state.phase === "reveal") {
    const panel = el("section", { class: "panel turn" });
    if (state.bid) {
      panel.append(el("p", { class: "turn-line" }, [
        el("strong", {}, "Reveal"),
        ` — ${displayName(state.challenger)} challenged ${displayName(state.bid.userId)}'s bid of ${state.bid.quantity} × ${state.bid.face}.`,
      ]));
    }
    panel.append(el("p", { class: "muted" }, "Every alive player reveals their dice; the result is decided once all are in."));
    return panel;
  }
  if (state.phase === "rounds") {
    const readyCount = state.alive.filter((id) => state.ready[id]).length;
    return el("section", { class: "panel turn" }, [
      el("p", { class: "turn-line" }, [
        el("strong", {}, `Round ${state.round}`),
        ` — roll and ready (${readyCount}/${state.alive.length} ready).`,
      ]),
    ]);
  }
  return el("section", { class: "panel turn" });
}

function renderPlayers(sessionView, state, { viewerId }) {
  const panel = el("section", { class: "panel" }, [el("h2", {}, "Players")]);
  const list = el("ul", { class: "players" });
  for (const id of state.players) {
    const alive = state.alive.includes(id);
    const dice = state.diceCount[id] ?? 0;
    const tags = [];
    if (id === sessionView.ownerId) tags.push(el("span", { class: "tag owner" }, "owner"));
    if (id === viewerId) tags.push(el("span", { class: "tag you" }, "you"));
    if (!alive) tags.push(el("span", { class: "tag out" }, "out"));
    if (state.phase === "bidding" && id === state.turn) tags.push(el("span", { class: "tag turn" }, "turn"));
    if (state.phase === "bidding" && state.bid && id === state.bid.userId) tags.push(el("span", { class: "tag bidder" }, "bidder"));
    if (state.phase === "reveal" && id === state.challenger) tags.push(el("span", { class: "tag challenger" }, "challenger"));

    let suffix = "";
    if (state.phase === "rounds" && alive) suffix = state.ready[id] ? " ✓ ready" : " …";
    const row = el("li", {
      class: `player-row${alive ? "" : " eliminated"}${id === state.turn ? " active" : ""}`,
    }, [
      el("span", { class: "player-name" }, displayName(id)),
      el("span", { class: "tags" }, tags),
      el("span", { class: "dice-count" }, `${dice} ${dice === 1 ? "die" : "dice"}${suffix}`),
    ]);
    const revealed = state.reveals[id];
    if (Array.isArray(revealed)) {
      row.append(el("span", {
        class: "dice public-dice",
        "aria-label": `${displayName(id)} revealed ${revealed.join(", ")}`,
      }, revealed.map(dieGlyph)));
    }
    list.append(row);
  }
  panel.append(list);
  return panel;
}

function renderOwnDice(sessionView, state, { viewerId }) {
  const panel = el("section", { class: "panel own-dice" }, [el("h2", {}, "Your dice")]);
  if (!state.alive.includes(viewerId)) {
    panel.append(el("p", { class: "muted" }, "You are out of dice — watching the rest of the game."));
    return panel;
  }
  const count = state.diceCount[viewerId] ?? 0;
  const visible = state.phase === "bidding" || state.phase === "reveal" ||
    state.phase === "game-over" || (state.phase === "rounds" && state.ready[viewerId]);
  const dice = readPrivateDice(sessionView, count);
  if (!visible) {
    panel.append(el("p", { class: "muted" }, state.phase === "rounds" ? "Rolling your dice…" : "No dice yet."));
  } else if (dice && dice.length > 0) {
    panel.append(el("div", { class: "dice own" }, dice.map(dieGlyph)));
    panel.append(el("p", { class: "muted" }, "Only you can see these until the reveal."));
  } else {
    panel.append(el("p", { class: "muted" }, "No private dice stored."));
  }
  if (state.phase === "rounds") {
    const key = `ready:${state.round}:${viewerId}`;
    if (failedAuto.has(key)) {
      panel.append(el("button", {
        class: "secondary",
        onclick: () => {
          failedAuto.delete(key);
          render();
        },
      }, "Retry rolling"));
    }
  }
  return panel;
}

function renderRoundsActions(state, { owner }) {
  if (!owner) {
    return el("section", { class: "panel" }, [
      el("p", { class: "muted" }, "Waiting for the owner to open bidding once everyone is ready."),
    ]);
  }
  const ready = allReady(state);
  const busy = inFlight.has("round");
  return el("section", { class: "panel" }, [
    el("div", { class: "actions" }, [
      el("button", {
        class: "primary",
        disabled: !ready || busy,
        onclick: () => withBusy("round", async () => {
          await host.call("action", { type: "round", payload: { round: state.round } });
          await reloadSession();
        }),
      }, busy ? "Opening…" : `Open bidding for round ${state.round}`),
      el("span", { class: "muted" }, ready ? "All players are ready." : "Waiting for every player to roll and ready."),
    ]),
  ]);
}

function renderBidControls(state) {
  const bid = state.bid;
  const draft = draftFor(state);
  const quantityInput = el("input", {
    type: "number",
    min: "1",
    step: "1",
    inputmode: "numeric",
    id: "bid-quantity",
    "aria-label": "Quantity",
    value: draft.quantity,
  });
  const faceSelect = el("select", { id: "bid-face", "aria-label": "Face" });
  for (let face = 1; face <= 6; face += 1) {
    const option = el("option", { value: String(face) }, String(face));
    if (String(face) === draft.face) option.selected = true;
    faceSelect.append(option);
  }
  const rememberDraft = () => {
    bidDraft = { key: draftKey(state), quantity: quantityInput.value, face: faceSelect.value };
  };
  quantityInput.addEventListener("input", rememberDraft);
  faceSelect.addEventListener("change", rememberDraft);

  const panel = el("section", { class: "panel bid-controls" }, [el("h2", {}, "Your turn")]);
  panel.append(el("div", { class: "bid-form" }, [
    el("label", {}, "Quantity", quantityInput),
    el("label", {}, "Face", faceSelect),
  ]));
  const actions = el("div", { class: "actions" });
  const bidBusy = inFlight.has("bid");
  actions.append(el("button", {
    class: "primary",
    disabled: bidBusy,
    onclick: () => {
      void (async () => {
        const quantity = Number(quantityInput.value);
        const face = Number(faceSelect.value);
        const payload = { quantity, face };
        if (!isValidBid(bid, payload)) {
          notice = {
            kind: "error",
            text: bid
              ? "Raise the quantity, or keep the quantity and raise the face (1–6)."
              : "Opening bid needs quantity ≥ 1 and face 1–6.",
          };
          render();
          return;
        }
        await withBusy("bid", async () => {
          await host.call("action", { type: "bid", payload });
          bidDraft = { key: "", quantity: "", face: "1" };
          await reloadSession();
        });
      })();
    },
  }, bidBusy ? "Bidding…" : "Place bid"));
  if (bid) {
    const challengeBusy = inFlight.has("challenge");
    actions.append(el("button", {
      class: "danger",
      disabled: challengeBusy,
      onclick: () => withBusy("challenge", async () => {
        await host.call("action", { type: "challenge" });
        await reloadSession();
      }),
    }, challengeBusy ? "Challenging…" : `Challenge ${displayName(bid.userId)}'s bid`));
  }
  panel.append(actions);
  panel.append(el("p", { class: "muted" },
    bid
      ? `Must beat ${bid.quantity} × ${bid.face}: higher quantity, or the same quantity with a higher face.`
      : "Opening bid: quantity ≥ 1, face 1–6."));
  return panel;
}

function renderRevealNote(state, { viewerId }) {
  const panel = el("section", { class: "panel" }, [el("h2", {}, "Reveal")]);
  if (!state.players.includes(viewerId)) {
    panel.append(el("p", { class: "muted" }, "Watching the reveal."));
  } else if (!state.alive.includes(viewerId)) {
    panel.append(el("p", { class: "muted" }, "You are out — watching the reveal."));
  } else if (state.reveals[viewerId] !== undefined) {
    panel.append(el("p", { class: "muted" }, "Your dice are revealed. Waiting for everyone else…"));
  } else {
    panel.append(el("p", { class: "muted" }, "Revealing your dice…"));
    const key = `reveal:${state.round}:${viewerId}`;
    if (failedAuto.has(key)) {
      panel.append(el("button", {
        class: "secondary",
        onclick: () => {
          failedAuto.delete(key);
          render();
        },
      }, "Retry reveal"));
    }
  }
  const waiting = state.alive.filter((id) => state.reveals[id] === undefined);
  if (waiting.length > 0) {
    panel.append(el("p", { class: "muted" }, `Waiting on ${waiting.map(displayName).join(", ")}.`));
  }
  return panel;
}

function renderGameOver(sessionView, state, { viewerId }) {
  const winnerId = state.winner;
  const pot = sessionView.pot ?? 0;
  const panel = el("section", { class: "panel game-over" }, [
    el("h2", {}, `${displayName(winnerId)} wins!`),
    el("p", { class: "muted" }, `Last player standing takes the pot of ${pot} token${pot === 1 ? "" : "s"}.`),
  ]);
  if (sessionView.ownerId === viewerId) {
    const busy = inFlight.has("settle");
    const done = settleDone || sessionView.status === "settled";
    panel.append(el("div", { class: "actions" }, [
      el("button", {
        class: "primary",
        disabled: busy || done,
        onclick: () => {
          if (settleDone || inFlight.has("settle")) return;
          void withBusy("settle", async () => {
            await host.call("settle", {
              payouts: [{ userId: winnerId, amount: pot }],
            });
            settleDone = true;
          });
        },
      }, done ? "Pot awarded" : busy ? "Settling…" : `Award pot to ${displayName(winnerId)}`),
    ]));
  } else {
    panel.append(el("p", { class: "muted" }, "Waiting for the session owner to settle the pot."));
  }
  return panel;
}

function renderBoard(sessionView, state, { viewerId, owner, inGame }) {
  const fragment = document.createDocumentFragment();

  if (state.outcome && (state.phase === "rounds" || state.phase === "game-over")) {
    fragment.append(renderOutcome(state.outcome));
  }

  if (state.phase === "game-over") {
    fragment.append(renderGameOver(sessionView, state, { viewerId }));
  } else {
    fragment.append(renderTurnPanel(sessionView, state, { viewerId }));
  }

  fragment.append(renderPlayers(sessionView, state, { viewerId }));

  if (inGame) fragment.append(renderOwnDice(sessionView, state, { viewerId }));

  if (state.phase === "rounds") {
    fragment.append(renderRoundsActions(state, { owner }));
  } else if (state.phase === "bidding" && state.alive.includes(viewerId) && viewerId === state.turn) {
    fragment.append(renderBidControls(state));
  } else if (state.phase === "reveal") {
    fragment.append(renderRevealNote(state, { viewerId }));
  }

  return fragment;
}

function render() {
  if (!root) return;
  const sessionView = current;
  const state = reduceActions(sessionView.actions ?? [], sessionView);
  const viewerId = ctx.viewer.id;
  const owner = sessionView.ownerId === viewerId;
  const playerRow = (sessionView.players ?? []).find((player) => player.userId === viewerId) ?? null;
  const joined = Boolean(playerRow);
  const inGame = state.players.includes(viewerId);

  root.replaceChildren();

  root.append(el("section", { class: "panel status" }, [
    el("div", { class: "status-line" }, [
      el("span", { class: "chip" }, statusLabel(sessionView, state)),
      el("span", { class: "chip" }, `Pot ${sessionView.pot ?? 0}`),
      el("span", { class: "chip" }, `Players ${(sessionView.players ?? []).length}`),
    ]),
  ]));

  if (notice) {
    root.append(el("div", { class: `notice ${notice.kind}`, role: "alert" }, notice.text));
  }

  if (sessionView.status !== "open") {
    root.append(el("section", { class: "panel" }, [
      el("h2", {}, sessionView.status === "settled" ? "Settled" : "Session closed"),
      el("p", { class: "muted" }, `This session is ${sessionView.status}.`),
    ]));
    return;
  }

  if (!joined) {
    root.append(el("p", { class: "banner muted" },
      "You are watching this game. Use Join on the session card to take a seat."));
  } else if (!inGame && state.phase !== "lobby") {
    root.append(el("p", { class: "banner muted" },
      "You joined after the game started — watching read-only."));
  }

  if (state.phase === "lobby") {
    root.append(renderLobby(sessionView, state, { viewerId, owner, playerRow }));
  } else {
    root.append(renderBoard(sessionView, state, { viewerId, owner, inGame }));
  }

  void runAuto(sessionView, state);
}

host.on("session.updated", onSessionUpdated);
render();
