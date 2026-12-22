// Slots mini-app: DOM + host-bridge wiring only. All rules live in game.js.
import { connect } from "./bridge.js";
import {
  DEFAULT_MAX_STAKE,
  MAX_SPIN_STAKE,
  canSpin,
  payoutFor,
  spinReels,
  stakedIn,
  totalWinnings,
} from "./game.js";

const GLYPHS = { seven: "7", bell: "🔔", cherry: "🍒", lemon: "🍋" };
const LABELS = { seven: "Seven", bell: "Bell", cherry: "Cherry", lemon: "Lemon" };

const els = {
  subtitle: document.getElementById("subtitle"),
  viewer: document.getElementById("viewer"),
  reels: document.getElementById("reels"),
  spinResult: document.getElementById("spin-result"),
  stats: document.getElementById("stats"),
  controls: document.getElementById("controls"),
  message: document.getElementById("message"),
  history: document.getElementById("history"),
};

let host = null;
let ctx = null;
let session = null;
let selectedStake = 1;
let busy = false;
let settling = false;
let error = "";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function applyTheme() {
  const mode = ctx?.theme?.mode === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = mode;
}

function effectiveMaxStake() {
  if (Number.isInteger(session?.maxStake) && session.maxStake > 0) return session.maxStake;
  if (Number.isInteger(ctx?.limits?.maxStake) && ctx.limits.maxStake > 0) {
    return ctx.limits.maxStake;
  }
  return DEFAULT_MAX_STAKE;
}

function memberName(userId) {
  const member = Array.isArray(ctx?.members)
    ? ctx.members.find((entry) => entry.id === userId)
    : null;
  if (member?.displayName) return member.displayName;
  const player = Array.isArray(session?.players)
    ? session.players.find((entry) => entry.userId === userId)
    : null;
  if (player) return `Player ${userId}`;
  return `Player ${userId}`;
}

function isSpinAction(action) {
  return Boolean(
    action &&
      typeof action === "object" &&
      action.type === "spin" &&
      action.payload &&
      typeof action.payload === "object" &&
      !Array.isArray(action.payload),
  );
}

function spinPayout(payload) {
  if (Number.isInteger(payload.payout) && payload.payout >= 0) return payload.payout;
  if (Array.isArray(payload.reels) && Number.isInteger(payload.stake)) {
    return payoutFor(payload.reels, payload.stake);
  }
  return 0;
}

function readableError(err) {
  const code = err && typeof err === "object" ? err.code : undefined;
  const messages = {
    insufficient_tokens: "Not enough tokens for that stake.",
    stake_limit: "Stake limit reached for this session.",
    session_closed: "This session has closed.",
    not_in_session: "Join the session before playing.",
    already_settled: "This session is already settled.",
    not_owner: "Only the session owner can cash out.",
    payout_exceeds_limit: "Payout exceeds the session limit.",
    payout_exceeds_pot: "Payout exceeds the session limit.",
    rate_limited: "Too many actions; wait a moment and try again.",
    timeout: "The host did not respond; try again.",
  };
  if (code && messages[code]) return messages[code];
  if (err && typeof err === "object" && typeof err.message === "string" && err.message) {
    return err.message;
  }
  return "Something went wrong.";
}

function renderReels(spin) {
  clear(els.reels);
  const reels = spin && Array.isArray(spin.payload.reels) ? spin.payload.reels : null;
  for (let index = 0; index < 3; index += 1) {
    const symbol = reels && reels.length === 3 ? reels[index] : null;
    const cell = el("div", symbol ? "reel" : "reel reel--empty");
    cell.textContent = symbol ? (GLYPHS[symbol] ?? "?") : "–";
    cell.setAttribute("aria-label", symbol ? LABELS[symbol] ?? String(symbol) : "Empty reel");
    if (symbol) cell.dataset.symbol = symbol;
    els.reels.append(cell);
  }
}

function renderStats(actions, spins, maxStake, staked, winnings) {
  clear(els.stats);
  const remaining = Math.max(0, maxStake - staked);
  const rows = [
    ["Status", session.status],
    ["Pot", String(session.pot ?? 0)],
    ["Staked", `${staked} / ${maxStake}`],
    ["Remaining stake", String(remaining)],
    ["Spins", String(spins.length)],
  ];
  for (const [label, value] of rows) {
    const item = el("div", "stat");
    item.append(el("span", "stat-label", label), el("span", "stat-value", value));
    els.stats.append(item);
  }
  const win = el("div", `stat stat--win${winnings > 0 ? " stat--positive" : ""}`);
  win.append(
    el("span", "stat-label", "Winnings"),
    el("span", "stat-value", String(winnings)),
  );
  els.stats.append(win);
}

function renderControls(actions, joined, isOwner, open, maxStake, staked, winnings) {
  clear(els.controls);
  const remaining = Math.max(0, maxStake - staked);

  if (session.status === "settled") {
    const payouts = Array.isArray(session.payouts) ? session.payouts : [];
    const paid = payouts.reduce(
      (total, payout) =>
        total + (Number.isInteger(payout?.amount) && payout.amount > 0 ? payout.amount : 0),
      0,
    );
    const minted = Number.isInteger(session.minted) && session.minted > 0 ? session.minted : 0;
    const text =
      payouts.length === 0
        ? "Session settled — no payout."
        : `Session settled — paid ${paid} token(s)${minted > 0 ? ` (${minted} minted)` : ""}.`;
    els.controls.append(el("p", "notice notice--done", text));
    if (payouts.length > 0) {
      const list = el("ul", "payout-list");
      for (const payout of payouts) {
        const amount = Number.isInteger(payout?.amount) ? payout.amount : 0;
        list.append(el("li", "", `${memberName(payout.userId)}: +${amount}`));
      }
      els.controls.append(list);
    }
    return;
  }

  if (!open) {
    const label =
      session.status === "cancelled"
        ? "Session cancelled — stakes refunded."
        : session.status === "abandoned"
          ? "Session abandoned — stakes refunded."
          : "Session closed.";
    els.controls.append(el("p", "notice", label));
    return;
  }

  if (!joined) {
    els.controls.append(
      el(
        "p",
        "notice notice--spectator",
        "Watching read-only. Join the session from the chat to play.",
      ),
    );
    return;
  }

  const summary = el(
    "p",
    "control-summary",
    `Staked ${staked} of ${maxStake} tokens · ${remaining} remaining this session.`,
  );
  els.controls.append(summary);

  const stakeRow = el("div", "control-row");
  const label = el("label", "control-label", "Stake per spin");
  label.htmlFor = "stake-select";
  const select = el("select", "select");
  select.id = "stake-select";
  for (let amount = 1; amount <= MAX_SPIN_STAKE; amount += 1) {
    const option = el("option", "", `${amount} token${amount === 1 ? "" : "s"}`);
    option.value = String(amount);
    option.disabled = !canSpin(actions, amount, maxStake);
    option.selected = amount === selectedStake;
    select.append(option);
  }
  select.disabled = busy || settling;
  select.addEventListener("change", () => {
    selectedStake = Number(select.value);
    render();
  });
  stakeRow.append(label, select);
  els.controls.append(stakeRow);

  const actionRow = el("div", "control-row control-row--actions");

  const spinButton = el(
    "button",
    "button button--primary",
    busy ? "Spinning…" : `Spin ${selectedStake}`,
  );
  spinButton.type = "button";
  spinButton.disabled =
    busy || settling || !canSpin(actions, selectedStake, maxStake) || remaining < 1;
  spinButton.addEventListener("click", () => {
    void onSpin();
  });
  actionRow.append(spinButton);

  if (isOwner) {
    const cashButton = el(
      "button",
      "button button--cash",
      settling ? "Cashing out…" : `Cash out (${winnings})`,
    );
    cashButton.type = "button";
    cashButton.disabled = busy || settling;
    cashButton.addEventListener("click", () => {
      void settleNow();
    });
    actionRow.append(cashButton);
  } else {
    actionRow.append(el("p", "control-note", "Only the session owner can cash out."));
  }

  els.controls.append(actionRow);

  if (remaining < 1) {
    els.controls.append(el("p", "control-note", "Stake cap reached — cash out to finish."));
  }
}

function renderHistory(spins) {
  clear(els.history);
  if (spins.length === 0) {
    els.history.append(el("li", "history-empty", "No spins yet."));
    return;
  }
  for (const spin of spins) {
    const payload = spin.payload;
    const reels = Array.isArray(payload.reels) ? payload.reels : [];
    const reelText = reels.map((symbol) => GLYPHS[symbol] ?? "?").join(" ");
    const stake = Number.isInteger(payload.stake) ? payload.stake : 0;
    const payout = spinPayout(payload);
    const item = el("li", "history-item");
    const seq = Number.isInteger(spin.seq) ? `#${spin.seq} ` : "";
    item.append(
      el("span", "history-meta", `${seq}${memberName(spin.userId)}`),
      el("span", "history-reels", reelText),
      el("span", "history-payout", `stake ${stake} → ${payout}`),
    );
    if (payout > 0) item.classList.add("history-item--win");
    els.history.append(item);
  }
  els.history.scrollTop = els.history.scrollHeight;
}

function render() {
  if (!ctx || !session) return;

  applyTheme();

  const actions = Array.isArray(session.actions) ? session.actions : [];
  const spins = actions.filter(isSpinAction);
  const maxStake = effectiveMaxStake();
  const staked = stakedIn(actions);
  const winnings = totalWinnings(actions);
  const me = ctx.viewer.id;
  const joined = Array.isArray(session.players)
    ? session.players.some((player) => player.userId === me)
    : false;
  const isOwner = session.ownerId === me;
  const open = session.status === "open";

  const available = [];
  for (let amount = 1; amount <= MAX_SPIN_STAKE; amount += 1) {
    if (canSpin(actions, amount, maxStake)) available.push(amount);
  }
  if (open && joined && available.length > 0 && !available.includes(selectedStake)) {
    selectedStake = available[available.length - 1];
  }

  const conversationName = ctx.conversation?.name ? `${ctx.conversation.name} · ` : "";
  els.subtitle.textContent = `${conversationName}session #${session.id} · ${session.status}`;
  els.viewer.textContent = `${ctx.viewer.displayName} · ${
    joined ? (isOwner ? "player (owner)" : "player") : "spectator"
  }`;

  const latest = spins.length > 0 ? spins[spins.length - 1] : null;
  renderReels(latest);
  if (!latest) {
    els.spinResult.textContent = "No spins yet.";
  } else {
    const stake = Number.isInteger(latest.payload.stake) ? latest.payload.stake : 0;
    const payout = spinPayout(latest.payload);
    els.spinResult.textContent = `Last spin: stake ${stake} → payout ${payout}`;
  }

  renderStats(actions, spins, maxStake, staked, winnings);
  renderControls(actions, joined, isOwner, open, maxStake, staked, winnings);
  renderHistory(spins);

  els.message.textContent = error;
  els.message.hidden = error === "";
}

function isSessionView(data) {
  return Boolean(
    data &&
      typeof data === "object" &&
      typeof data.status === "string" &&
      Array.isArray(data.actions),
  );
}

async function refreshSession() {
  try {
    session = await host.call("session");
    render();
  } catch (err) {
    error = readableError(err);
    render();
  }
}

function onSessionUpdated(data) {
  if (isSessionView(data)) {
    session = data;
    render();
    return;
  }
  if (host) void refreshSession();
}

async function onSpin() {
  if (busy || settling || !ctx || !session) return;
  if (session.status !== "open") return;
  const joined =
    Array.isArray(session.players) && session.players.some((player) => player.userId === ctx.viewer.id);
  if (!joined) {
    error = "Join the session before playing.";
    render();
    return;
  }

  const actions = Array.isArray(session.actions) ? session.actions : [];
  const maxStake = effectiveMaxStake();
  const stake = selectedStake;
  if (!canSpin(actions, stake, maxStake)) {
    const remaining = Math.max(0, maxStake - stakedIn(actions));
    error =
      remaining < 1
        ? "Stake cap reached — cash out to finish."
        : `You can stake at most ${remaining} more token(s) this session.`;
    render();
    return;
  }

  busy = true;
  error = "";
  render();

  try {
    await host.call("stake", { amount: stake });
    const reels = spinReels();
    const payout = payoutFor(reels, stake);
    await host.call("action", {
      type: "spin",
      payload: { stake, reels, payout },
    });
    session = await host.call("session");
    error = "";
    render();

    const latestActions = Array.isArray(session.actions) ? session.actions : [];
    if (
      session.status === "open" &&
      session.ownerId === ctx.viewer.id &&
      !canSpin(latestActions, 1, maxStake)
    ) {
      await settleNow();
    }
  } catch (err) {
    error = readableError(err);
    if (session && session.status === "open") {
      try {
        session = await host.call("session");
      } catch {
        // Keep the last known view; the error is already visible.
      }
    }
  } finally {
    busy = false;
    render();
  }
}

async function settleNow() {
  if (settling || !ctx || !session) return;
  if (session.status !== "open") return;
  if (session.ownerId !== ctx.viewer.id) {
    error = "Only the session owner can cash out.";
    render();
    return;
  }

  settling = true;
  error = "";
  render();

  try {
    const actions = Array.isArray(session.actions) ? session.actions : [];
    const amount = totalWinnings(actions);
    const payouts = amount > 0 ? [{ userId: ctx.viewer.id, amount }] : [];
    await host.call("settle", { payouts });
    session = await host.call("session");
  } catch (err) {
    error = readableError(err);
    try {
      session = await host.call("session");
    } catch {
      // Keep the last known view; the error is already visible.
    }
  } finally {
    settling = false;
    render();
  }
}

async function main() {
  try {
    host = await connect();
    host.on("session.updated", onSessionUpdated);
    ctx = await host.call("ctx");
    applyTheme();
    session = await host.call("session");
    render();
  } catch (err) {
    error = readableError(err);
    els.subtitle.textContent = "Slots";
    els.reels.textContent = "";
    els.controls.textContent = "";
    els.message.textContent = error;
    els.message.hidden = false;
  }
}

void main();
