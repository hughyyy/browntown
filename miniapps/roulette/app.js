// Roulette mini-app UI + host bridge wiring (FR-72, docs/09-miniapps.md §14.8).
// All betting, payout and phase rules live in game.js.
import { connect } from "./bridge.js";
import {
  ROUND,
  SPIN_MS,
  WHEEL_ORDER,
  colorOf,
  computePayouts,
  createBettingState,
  createResultState,
  createSpinningState,
  deriveGame,
  parseGameState,
  wheelAngle,
  winningNumberFromActions,
} from "./game.js";

const host = await connect();
const ctx = await host.call("ctx");
let session = await host.call("session");

const viewerId = ctx.viewer.id;
const memberNames = new Map();
for (const member of ctx.members ?? []) memberNames.set(member.id, member.displayName);
if (ctx.viewer.displayName) memberNames.set(viewerId, ctx.viewer.displayName);

const ui = { kind: "red", number: 7, amount: "1" };
let inlineError = "";
let placing = false;
let spinInFlight = false;
let initInFlight = false;
let settleInFlight = false;
let settleStarted = false;
let resultStateSent = false;
let lastPhase = null;
let wheelKey = "";

function nameOf(userId) {
  return memberNames.get(userId) ?? `Player ${userId}`;
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}

function isOwner() {
  return session.ownerId === viewerId;
}

function isPlayer() {
  return (session.players ?? []).some((player) => player.userId === viewerId);
}

function playerStaked(userId) {
  return (session.players ?? []).find((player) => player.userId === userId)?.staked ?? 0;
}

function currentActions() {
  return Array.isArray(session.actions) ? session.actions : [];
}

function errText(error) {
  if (!error) return "Something went wrong";
  const message = error.message ? String(error.message) : String(error);
  return error.code ? `${message} (${error.code})` : message;
}

function showError(error) {
  inlineError = errText(error);
  renderError();
}

function clearError() {
  inlineError = "";
  renderError();
}

function renderError() {
  const el = document.getElementById("error");
  if (!el) return;
  el.hidden = inlineError === "";
  el.textContent = inlineError;
}

function applyTheme() {
  const mode = ctx.theme && ctx.theme.mode === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", mode);
}

function buildWheel() {
  const rotor = document.getElementById("wheel-rotor");
  if (!rotor) return;
  const step = (Math.PI * 2) / WHEEL_ORDER.length;
  const outer = 94;
  const inner = 30;
  const point = (angle, radius) => [Math.cos(angle) * radius, Math.sin(angle) * radius];
  const parts = [];
  WHEEL_ORDER.forEach((number, index) => {
    const center = index * step - Math.PI / 2;
    const a0 = center - step / 2;
    const a1 = center + step / 2;
    const [x0, y0] = point(a0, outer);
    const [x1, y1] = point(a1, outer);
    const [x2, y2] = point(a1, inner);
    const [x3, y3] = point(a0, inner);
    const d = [
      `M ${x3.toFixed(2)} ${y3.toFixed(2)}`,
      `L ${x0.toFixed(2)} ${y0.toFixed(2)}`,
      `A ${outer} ${outer} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`,
      `L ${x2.toFixed(2)} ${y2.toFixed(2)}`,
      `A ${inner} ${inner} 0 0 0 ${x3.toFixed(2)} ${y3.toFixed(2)}`,
      "Z",
    ].join(" ");
    const color = colorOf(number);
    parts.push(`<path d="${d}" class="pocket pocket-${color}"></path>`);
    const [tx, ty] = point(center, 65);
    parts.push(
      `<text x="${tx.toFixed(2)}" y="${ty.toFixed(2)}" class="pocket-num" text-anchor="middle" dominant-baseline="central">${number}</text>`,
    );
  });
  rotor.innerHTML = parts.join("");
}

function updateWheel(game) {
  const rotor = document.getElementById("wheel-rotor");
  if (!rotor) return;
  if (game.number !== null && (game.phase === "spinning" || game.phase === "result")) {
    const spinKey = `${game.spinSeq ?? "spin"}:${game.number}`;
    if (game.phase === "spinning") {
      if (wheelKey !== `spin:${spinKey}`) {
        rotor.style.transition = `transform ${SPIN_MS}ms cubic-bezier(0.12, 0.72, 0.18, 1)`;
        rotor.style.transform = `rotate(${wheelAngle(game.number)}deg)`;
        wheelKey = `spin:${spinKey}`;
      }
    } else if (wheelKey === `spin:${spinKey}`) {
      wheelKey = `result:${spinKey}`;
    } else if (wheelKey !== `result:${spinKey}`) {
      rotor.style.transition = "none";
      rotor.style.transform = `rotate(${wheelAngle(game.number)}deg)`;
      wheelKey = `result:${spinKey}`;
    }
  } else if (game.phase === "betting" || game.phase === null) {
    if (wheelKey !== "bet") {
      rotor.style.transition = "none";
      rotor.style.transform = "rotate(0deg)";
      wheelKey = "bet";
    }
  }
}

function phaseCopy(game, now) {
  if (session.status === "settled") {
    return { label: "Settled", detail: "Session settled." };
  }
  if (session.status === "cancelled") {
    return { label: "Cancelled", detail: "Session cancelled — stakes refunded." };
  }
  if (session.status === "abandoned") {
    return { label: "Abandoned", detail: "Session abandoned — stakes refunded." };
  }
  const remaining = game.endsAt === null ? 0 : Math.max(0, Math.ceil((game.endsAt - now) / 1000));
  if (game.phase === null) {
    return { label: "Waiting", detail: "Waiting for the host to open betting…" };
  }
  if (game.phase === "betting") {
    return remaining > 0
      ? { label: "Betting", detail: `Betting closes in ${remaining}s` }
      : { label: "Betting closed", detail: "Waiting for the spin…" };
  }
  if (game.phase === "spinning") {
    return { label: "Spinning", detail: `Spinning… ${remaining}s` };
  }
  return {
    label: "Result",
    detail: remaining > 0 ? `Result — closes in ${remaining}s` : "Round over",
  };
}

function renderStatus(game, now) {
  const status = document.getElementById("status");
  if (!status) return;
  const copy = phaseCopy(game, now);
  const phaseClass = session.status === "open" && game.phase ? game.phase : "idle";
  const staked = playerStaked(viewerId);
  const maxStake = session.maxStake ?? 0;
  status.innerHTML = `
    <div class="phase-row">
      <span id="phase-label" class="phase-badge phase-${esc(phaseClass)}">${esc(copy.label)}</span>
      <span id="countdown" class="muted">${esc(copy.detail)}</span>
    </div>
    <p class="meta">Pot <strong>${session.pot ?? 0}</strong> · Players <strong>${(session.players ?? []).length}</strong> · Your stake <strong>${staked}/${maxStake}</strong></p>
  `;
}

function syncClock(game, now) {
  const copy = phaseCopy(game, now);
  const label = document.getElementById("phase-label");
  if (label) label.textContent = copy.label;
  const countdown = document.getElementById("countdown");
  if (countdown) countdown.textContent = copy.detail;
  if (session.status === "open" && game.phase === "betting" && game.endsAt !== null && now >= game.endsAt) {
    const controls = document.getElementById("controls");
    if (controls) {
      controls.querySelectorAll("[data-kind], #bet-number, #bet-amount, #place-btn").forEach((el) => {
        el.disabled = true;
      });
    }
  }
}

function renderResult(game) {
  const el = document.getElementById("result");
  if (!el) return;
  if (session.status === "cancelled" || session.status === "abandoned") {
    el.hidden = false;
    el.innerHTML = `<p class="notice">${
      session.status === "cancelled"
        ? "Session cancelled — all stakes were refunded."
        : "Session abandoned — all stakes were refunded."
    }</p>`;
    return;
  }
  const showResult = game.phase === "result" || session.status === "settled";
  if (!showResult) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const number = game.number ?? winningNumberFromActions(currentActions());
  if (number === null) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const color = colorOf(number);
  const payouts = Array.isArray(session.payouts)
    ? session.payouts
    : computePayouts(game.bets, number);
  const winners = payouts.length > 0
    ? payouts.map((payout) => `${esc(nameOf(payout.userId))} <strong>+${payout.amount}</strong>`).join(", ")
    : "No winning bets";
  el.hidden = false;
  el.innerHTML = `
    <h2>Winning number <span class="result-num num-${color}">${number}</span> <span class="color-tag">${color}</span></h2>
    <p class="winners">${winners}</p>
  `;
}

function betText(bet) {
  if (bet.kind === "red") return "Red · 2×";
  if (bet.kind === "black") return "Black · 2×";
  return `Number ${bet.number} · 10×`;
}

function renderBets(game) {
  const el = document.getElementById("bets");
  if (!el) return;
  const bets = game.bets ?? [];
  if (bets.length === 0) {
    el.innerHTML = `<h2>Bets — round ${ROUND}</h2><p class="muted">No bets yet.</p>`;
    return;
  }
  const rows = bets.map((bet) => `
    <li>
      <span class="who">${esc(nameOf(bet.userId))}</span>
      <span class="what">${esc(betText(bet))}</span>
      <span class="amt">${bet.amount}</span>
    </li>
  `).join("");
  el.innerHTML = `
    <h2>Bets — round ${ROUND}</h2>
    <ul class="bet-list">${rows}</ul>
    <p class="muted">Pot ${session.pot ?? 0} · ${(session.players ?? []).length} player(s)</p>
  `;
}

function renderControls(game, now) {
  const el = document.getElementById("controls");
  if (!el) return;
  if (session.status !== "open") {
    el.innerHTML = `<p class="notice">Session ${esc(session.status)} — betting is closed.</p>`;
    return;
  }
  if (game.phase === null) {
    el.innerHTML = `<p class="notice">Waiting for the host to open the betting window…</p>`;
    return;
  }
  if (!isPlayer()) {
    el.innerHTML = `<p class="notice spectator">You are watching this round. Join from the session panel to place bets.</p>`;
    return;
  }
  if (game.phase === "betting") {
    const staked = playerStaked(viewerId);
    const maxStake = session.maxStake ?? 0;
    const remaining = Math.max(0, maxStake - staked);
    const closed = game.endsAt !== null && now >= game.endsAt;
    const disabled = placing || closed || remaining <= 0;
    const numberOptions = Array.from({ length: 37 }, (_, number) => {
      const selected = number === ui.number ? " selected" : "";
      return `<option value="${number}"${selected}>${number} ${colorOf(number)}</option>`;
    }).join("");
    el.innerHTML = `
      <div class="bet-form">
        <div class="kinds" role="group" aria-label="Bet type">
          <button type="button" class="kind-btn kind-red ${ui.kind === "red" ? "active" : ""}" data-kind="red" ${disabled ? "disabled" : ""}>Red <small>2×</small></button>
          <button type="button" class="kind-btn kind-black ${ui.kind === "black" ? "active" : ""}" data-kind="black" ${disabled ? "disabled" : ""}>Black <small>2×</small></button>
          <button type="button" class="kind-btn kind-number ${ui.kind === "number" ? "active" : ""}" data-kind="number" ${disabled ? "disabled" : ""}>Number <small>10×</small></button>
        </div>
        <div class="fields">
          ${ui.kind === "number" ? `<label>Number <select id="bet-number" ${disabled ? "disabled" : ""}>${numberOptions}</select></label>` : ""}
          <label>Amount <input id="bet-amount" type="number" inputmode="numeric" min="1" max="${remaining}" step="1" value="${esc(ui.amount)}" ${disabled ? "disabled" : ""}></label>
          <button type="button" id="place-btn" class="primary" ${disabled ? "disabled" : ""}>${placing ? "Placing…" : "Place bet"}</button>
        </div>
        <p class="muted">Staked ${staked}/${maxStake} · ${remaining} left · whole tokens 1–${Math.max(1, remaining)}</p>
        ${closed ? `<p class="notice">Betting closed — waiting for the spin…</p>` : ""}
        ${isOwner()
          ? `<button type="button" id="spin-btn" class="secondary" ${spinInFlight ? "disabled" : ""}>${spinInFlight ? "Spinning…" : "Spin now"}</button>`
          : `<p class="muted">The host spins when the countdown ends, or early.</p>`}
      </div>
    `;
    attachControlHandlers(el);
    return;
  }
  if (game.phase === "spinning") {
    el.innerHTML = `<p class="notice">The wheel is spinning…</p>`;
    return;
  }
  el.innerHTML = `<p class="notice">Round complete${game.number !== null ? ` — winning number ${game.number}` : ""}.</p>`;
}

function attachControlHandlers(el) {
  el.querySelectorAll("[data-kind]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.disabled) return;
      ui.kind = button.dataset.kind;
      render();
    });
  });
  const numberSelect = el.querySelector("#bet-number");
  if (numberSelect) {
    numberSelect.addEventListener("change", () => {
      ui.number = Number(numberSelect.value);
    });
  }
  const amountInput = el.querySelector("#bet-amount");
  if (amountInput) {
    amountInput.addEventListener("input", () => {
      ui.amount = amountInput.value;
    });
  }
  const placeButton = el.querySelector("#place-btn");
  if (placeButton) {
    placeButton.addEventListener("click", () => {
      void placeBet();
    });
  }
  const spinButton = el.querySelector("#spin-btn");
  if (spinButton) {
    spinButton.addEventListener("click", () => {
      void ownerSpin();
    });
  }
}

function pickNumber() {
  const buffer = new Uint8Array(1);
  const limit = 256 - (256 % 37);
  let value;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0];
  } while (value >= limit);
  return value % 37;
}

async function placeBet() {
  if (placing) return;
  if (ui.kind !== "red" && ui.kind !== "black" && ui.kind !== "number") return;
  const now = Date.now();
  const game = deriveGame(currentActions(), session.stateBlob ?? null, now);
  if (session.status !== "open") {
    showError({ message: "This session is closed", code: "session_closed" });
    return;
  }
  if (!isPlayer()) {
    showError({ message: "Join the session before betting" });
    return;
  }
  if (game.phase !== "betting" || game.endsAt === null || now >= game.endsAt) {
    showError({ message: "Betting is closed for this round", code: "betting_closed" });
    return;
  }
  const amount = Number(ui.amount);
  if (!Number.isInteger(amount) || amount < 1) {
    showError({ message: "Enter a whole token amount of at least 1" });
    return;
  }
  const remaining = Math.max(0, (session.maxStake ?? 0) - playerStaked(viewerId));
  if (amount > remaining) {
    showError({
      message: `You can stake at most ${remaining} more token${remaining === 1 ? "" : "s"}`,
      code: "stake_limit",
    });
    return;
  }
  let payload;
  if (ui.kind === "number") {
    const number = Number(ui.number);
    if (!Number.isInteger(number) || number < 0 || number > 36) {
      showError({ message: "Pick a number from 0 to 36" });
      return;
    }
    payload = { kind: "number", number, amount };
  } else {
    payload = { kind: ui.kind, amount };
  }
  placing = true;
  clearError();
  render();
  try {
    await host.call("stake", { amount });
    await host.call("action", { type: "bet", payload });
  } catch (error) {
    showError(error);
  } finally {
    placing = false;
    render();
  }
}

async function ownerSpin() {
  if (!isOwner() || session.status !== "open" || spinInFlight) return;
  const game = deriveGame(currentActions(), session.stateBlob ?? null, Date.now());
  if (game.phase !== "betting" || game.spinSeq !== null) return;
  spinInFlight = true;
  clearError();
  render();
  const number = pickNumber();
  try {
    await host.call("action", { type: "spin", payload: { number } });
    await host.call("state", { blob: createSpinningState(Date.now(), number) });
  } catch (error) {
    showError(error);
  } finally {
    spinInFlight = false;
    render();
  }
}

function maybeOwnerStart(game) {
  if (!isOwner() || session.status !== "open") return;
  if (game.phase !== null) return;
  if (initInFlight) return;
  initInFlight = true;
  host.call("state", { blob: createBettingState(Date.now()) })
    .catch((error) => {
      showError(error);
    })
    .finally(() => {
      initInFlight = false;
    });
}

function maybeOwnerAutoSpin(game, now) {
  if (!isOwner() || session.status !== "open") return;
  if (game.phase !== "betting" || game.spinSeq !== null) return;
  if (game.endsAt === null || now < game.endsAt) return;
  void ownerSpin();
}

function maybeOwnerSettle(game) {
  if (!isOwner() || session.status !== "open") return;
  if (Array.isArray(session.payouts)) return;
  if (game.phase !== "result" || game.number === null) return;
  if (settleInFlight || settleStarted) return;
  settleStarted = true;
  settleInFlight = true;
  const number = game.number;
  const payouts = computePayouts(game.bets, number);
  void (async () => {
    try {
      const state = parseGameState(session.stateBlob);
      const stateAlreadyResult = state !== null && state.phase === "result";
      if (!resultStateSent && !stateAlreadyResult) {
        resultStateSent = true;
        try {
          // Store the result before settling: the server closes state writes once settled.
          await host.call("state", { blob: createResultState(Date.now(), number) });
        } catch {
          // Settlement still runs if the result state write is refused or times out.
        }
      }
      try {
        await host.call("settle", { payouts });
      } catch (error) {
        if (!error || (error.code !== "already_settled" && error.code !== "session_closed")) {
          showError(error);
        }
      }
    } finally {
      settleInFlight = false;
      render();
    }
  })();
}

function render() {
  const now = Date.now();
  const game = deriveGame(currentActions(), session.stateBlob ?? null, now);
  applyTheme();
  renderStatus(game, now);
  renderResult(game);
  renderControls(game, now);
  renderBets(game);
  renderError();
  updateWheel(game);
  lastPhase = game.phase;
  maybeOwnerStart(game);
  maybeOwnerAutoSpin(game, now);
  maybeOwnerSettle(game);
}

function tick() {
  const now = Date.now();
  const game = deriveGame(currentActions(), session.stateBlob ?? null, now);
  syncClock(game, now);
  updateWheel(game);
  if (game.phase !== lastPhase) {
    render();
    return;
  }
  maybeOwnerStart(game);
  maybeOwnerAutoSpin(game, now);
  maybeOwnerSettle(game);
}

host.on("session.updated", (next) => {
  if (!next || typeof next !== "object") return;
  session = next;
  render();
});

applyTheme();
buildWheel();
document.getElementById("channel-name").textContent = ctx.conversation?.name
  ? `#${ctx.conversation.name}`
  : "Live roulette";
document.getElementById("who").textContent = ctx.viewer.displayName ?? "";
render();
setInterval(tick, 250);
