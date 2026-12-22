// Fake host for developing BrownTown mini-apps (docs/09-miniapps.md §6, §14.3).
// Not shipped to members: it implements the v1 postMessage bridge in memory so
// an app can be exercised without the server.

const appInput = document.getElementById("app-path");
const loadButton = document.getElementById("load-app");
const viewerSelect = document.getElementById("viewer-select");
const frame = document.getElementById("app-frame");
const logView = document.getElementById("bridge-log");
const clearLogButton = document.getElementById("clear-log");
const pushUpdated = document.getElementById("push-updated");
const refreshSnapshot = document.getElementById("refresh-session");
const joinViewerButton = document.getElementById("join-viewer");
const resetSessionButton = document.getElementById("reset-session");
const autoAnswer = document.getElementById("auto-answer");
const strictSandbox = document.getElementById("strict-sandbox");
const failStake = document.getElementById("fail-stake");
const failSettle = document.getElementById("fail-settle");
const pendingPanel = document.getElementById("pending-panel");
const pendingList = document.getElementById("pending-list");
const sessionPreview = document.getElementById("session-preview");

const MEMBERS = [
  { id: 101, displayName: "Alice", flair: "Host", avatarUrl: null, presence: "online" },
  { id: 102, displayName: "Bob", flair: null, avatarUrl: null, presence: "online" },
  { id: 103, displayName: "Cara", flair: "Lucky", avatarUrl: null, presence: "away" },
];

let viewerId = Number(viewerSelect.value) || 101;
const balances = new Map(MEMBERS.map((member) => [member.id, 50]));
const storage = new Map();
const privateBlobs = new Map();
const pending = new Map();

function freshSession() {
  return {
    id: 1,
    status: "open",
    ownerId: 101,
    players: [{ userId: 101, staked: 0 }],
    pot: 0,
    maxStake: 20,
    maxPayout: 100,
    stateVersion: 0,
    stateBlob: null,
    actions: [],
    payouts: null,
    minted: 0,
    createdAt: Date.now(),
    settledAt: null,
  };
}

let session = freshSession();

function memberById(id) {
  return MEMBERS.find((member) => member.id === id) ?? null;
}

function currentMember() {
  return memberById(viewerId) ?? MEMBERS[0];
}

function sessionView() {
  return {
    id: session.id,
    appId: "harness-app",
    conversationId: 900,
    ownerId: session.ownerId,
    status: session.status,
    players: session.players.map((player) => ({ ...player })),
    pot: session.pot,
    maxStake: session.maxStake,
    maxPayout: session.maxPayout,
    stateVersion: session.stateVersion,
    stateBlob: session.stateBlob,
    privateBlob: privateBlobs.get(viewerId) ?? null,
    actions: session.actions.map((action) => ({ ...action })),
    payouts: session.payouts === null ? null : session.payouts.map((p) => ({ ...p })),
    minted: session.minted,
    createdAt: session.createdAt,
    settledAt: session.settledAt,
  };
}

function jsonSize(value) {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function clock() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function log(direction, text, variant = "") {
  const line = document.createElement("div");
  line.className = variant === "" ? "" : `log-line--${variant}`;
  line.textContent = `[${clock()}] ${direction} ${text}`;
  logView.append(line);
  while (logView.childElementCount > 400) logView.firstElementChild?.remove();
  logView.scrollTop = logView.scrollHeight;
}

function errorResult(message, code) {
  return { ok: false, error: { code, message } };
}

function okResult(result) {
  return { ok: true, result };
}

function postToApp(message) {
  frame.contentWindow?.postMessage(message, "*");
}

function respond(id, outcome) {
  if (outcome.ok) {
    postToApp({ v: 1, id, kind: "res", ok: true, result: outcome.result });
    log("host → app", `res ${id} ok ${JSON.stringify(outcome.result)}`, "out");
  } else {
    postToApp({ v: 1, id, kind: "res", ok: false, error: outcome.error });
    log("host → app", `res ${id} error ${JSON.stringify(outcome.error)}`, "error");
  }
}

function pushEvent(name, data) {
  const message = { v: 1, kind: "event", event: name, data };
  postToApp(message);
  log("host → app", `event ${name} ${JSON.stringify(data)}`, "event");
}

function pushSessionUpdated() {
  pushEvent("session.updated", sessionView());
  renderSnapshot();
}

function renderSnapshot() {
  sessionPreview.textContent = JSON.stringify(sessionView(), null, 2);
}

function stakeLogic(msg, approve) {
  const caller = currentMember();
  if (!approve) return respond(msg.id, errorResult("Stake denied by harness.", "stake_limit"));
  if (session.status !== "open") {
    return respond(msg.id, errorResult("The session is closed.", "session_closed"));
  }
  if (failStake.checked) {
    failStake.checked = false;
    return respond(msg.id, errorResult("Not enough tokens.", "insufficient_tokens"));
  }
  const raw = msg.params?.amount;
  if (!Number.isInteger(raw) || raw < 1) {
    return respond(msg.id, errorResult("Amount must be a positive integer.", "validation"));
  }
  const player = session.players.find((entry) => entry.userId === caller.id);
  if (player === undefined) {
    return respond(msg.id, errorResult("Join the session first.", "not_in_session"));
  }
  if (player.staked + raw > session.maxStake) {
    return respond(msg.id, errorResult("Stake exceeds the app limit.", "stake_limit"));
  }
  const balance = balances.get(caller.id) ?? 0;
  if (raw > balance) {
    return respond(msg.id, errorResult("Not enough tokens.", "insufficient_tokens"));
  }
  balances.set(caller.id, balance - raw);
  player.staked += raw;
  session.pot += raw;
  respond(msg.id, okResult({ staked: player.staked, balance: balance - raw }));
  pushSessionUpdated();
}

function settleLogic(msg, approve) {
  const caller = currentMember();
  if (!approve) {
    return respond(msg.id, errorResult("Settlement denied by harness.", "payout_exceeds_pot"));
  }
  if (session.ownerId !== caller.id) {
    return respond(msg.id, errorResult("Only the owner may settle.", "not_owner"));
  }
  if (session.status !== "open") {
    return respond(msg.id, errorResult("The session is already finished.", "already_settled"));
  }
  if (failSettle.checked) {
    failSettle.checked = false;
    return respond(msg.id, errorResult("Payout exceeds the pot.", "payout_exceeds_pot"));
  }
  const payouts = msg.params?.payouts;
  if (!Array.isArray(payouts)) {
    return respond(msg.id, errorResult("Payouts must be an array.", "invalid_payout"));
  }
  let total = 0;
  for (const payout of payouts) {
    const userId = payout?.userId;
    const amount = payout?.amount;
    if (!Number.isInteger(userId) || !Number.isInteger(amount) || amount < 0) {
      return respond(msg.id, errorResult("Invalid payout entry.", "invalid_payout"));
    }
    if (!session.players.some((player) => player.userId === userId)) {
      return respond(msg.id, errorResult("Payee is not in the session.", "invalid_payout"));
    }
    total += amount;
  }
  const limit = session.maxPayout > 0 ? session.maxPayout : session.pot;
  if (total > limit) {
    return respond(msg.id, errorResult("Payout exceeds the limit.", "payout_exceeds_pot"));
  }
  for (const payout of payouts) {
    balances.set(payout.userId, (balances.get(payout.userId) ?? 0) + payout.amount);
  }
  session.payouts = payouts.map((payout) => ({
    userId: payout.userId,
    amount: payout.amount,
  }));
  session.minted = Math.max(0, total - session.pot);
  session.status = "settled";
  session.settledAt = Date.now();
  respond(msg.id, okResult({ ok: true }));
  pushSessionUpdated();
}

function dispatchStakeOrSettle(msg) {
  if (autoAnswer.checked) {
    if (msg.method === "stake") return stakeLogic(msg, true);
    return settleLogic(msg, true);
  }
  pending.set(msg.id, { id: msg.id, method: msg.method, msg });
  renderPending();
}

function renderPending() {
  pendingList.textContent = "";
  if (pending.size === 0) {
    pendingPanel.hidden = true;
    return;
  }
  pendingPanel.hidden = false;
  for (const entry of pending.values()) {
    const item = document.createElement("div");
    item.className = "pending-item";
    const label = document.createElement("span");
    label.textContent = `${entry.method} (${entry.id}) ${JSON.stringify(entry.msg.params ?? {})}`;
    const approve = document.createElement("button");
    approve.type = "button";
    approve.textContent = "Approve";
    approve.addEventListener("click", () => {
      pending.delete(entry.id);
      renderPending();
      if (entry.method === "stake") stakeLogic(entry.msg, true);
      else settleLogic(entry.msg, true);
    });
    const deny = document.createElement("button");
    deny.type = "button";
    deny.className = "danger";
    deny.textContent = "Deny";
    deny.addEventListener("click", () => {
      pending.delete(entry.id);
      renderPending();
      if (entry.method === "stake") stakeLogic(entry.msg, false);
      else settleLogic(entry.msg, false);
    });
    item.append(label, approve, deny);
    pendingList.append(item);
  }
}

function handleRequest(msg) {
  log("app → host", `req ${msg.id} ${msg.method} ${JSON.stringify(msg.params ?? {})}`);
  const method = msg.method;
  if (method === "ctx") {
    const caller = currentMember();
    const now = new Date();
    const day = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
    return respond(
      msg.id,
      okResult({
        sessionId: String(session.id),
        appId: "harness-app",
        conversation: { id: 900, name: "dev-channel", kind: "channel" },
        viewer: caller,
        members: MEMBERS,
        theme: { mode: "dark", palette: "default" },
        day,
        limits: { maxStake: session.maxStake },
      }),
    );
  }
  if (method === "members") {
    return respond(msg.id, okResult({ members: MEMBERS }));
  }
  if (method === "balance") {
    const targetId = msg.params?.userId ?? viewerId;
    if (!balances.has(targetId)) {
      return respond(msg.id, errorResult("No such member.", "unknown_member"));
    }
    return respond(msg.id, okResult({ userId: targetId, balance: balances.get(targetId) }));
  }
  if (method === "session") {
    return respond(msg.id, okResult(sessionView()));
  }
  if (method === "stake" || method === "settle") {
    return dispatchStakeOrSettle(msg);
  }
  if (method === "state") {
    const blob = msg.params?.blob;
    if (jsonSize(blob) > 4096) {
      return respond(msg.id, errorResult("State blob exceeds 4 KB.", "state_too_large"));
    }
    session.stateBlob = blob;
    session.stateVersion += 1;
    respond(msg.id, okResult({ version: session.stateVersion }));
    pushSessionUpdated();
    return;
  }
  if (method === "state.private") {
    const blob = msg.params?.blob;
    if (jsonSize(blob) > 2048) {
      return respond(msg.id, errorResult("Private blob exceeds 2 KB.", "state_too_large"));
    }
    if (!session.players.some((player) => player.userId === viewerId)) {
      return respond(msg.id, errorResult("Join the session first.", "not_in_session"));
    }
    privateBlobs.set(viewerId, blob);
    respond(msg.id, okResult({ ok: true }));
    renderSnapshot();
    return;
  }
  if (method === "action") {
    const type = msg.params?.type;
    const payload = msg.params?.payload;
    if (typeof type !== "string" || type.length === 0 || type.length > 32) {
      return respond(msg.id, errorResult("Action type must be 1–32 characters.", "validation"));
    }
    if (!session.players.some((player) => player.userId === viewerId)) {
      return respond(msg.id, errorResult("Join the session first.", "not_in_session"));
    }
    if (payload !== undefined && jsonSize(payload) > 2048) {
      return respond(msg.id, errorResult("Action payload exceeds 2 KB.", "validation"));
    }
    const seq = session.actions.length + 1;
    session.actions.push({
      seq,
      userId: viewerId,
      type,
      payload: payload ?? null,
      at: Date.now(),
    });
    respond(msg.id, okResult({ seq }));
    pushSessionUpdated();
    return;
  }
  if (method === "storage.get") {
    const key = msg.params?.key;
    if (typeof key !== "string" || key === "") {
      return respond(msg.id, errorResult("Storage key is required.", "validation"));
    }
    return respond(msg.id, okResult({ value: storage.has(key) ? storage.get(key) : null }));
  }
  if (method === "storage.set") {
    const key = msg.params?.key;
    if (typeof key !== "string" || key.length === 0 || key.length > 64) {
      return respond(msg.id, errorResult("Storage key must be 1–64 characters.", "validation"));
    }
    if (jsonSize(msg.params?.value) > 8192) {
      return respond(msg.id, errorResult("Storage value exceeds 8 KB.", "storage_quota"));
    }
    if (!storage.has(key) && storage.size >= 32) {
      return respond(msg.id, errorResult("Storage key limit reached.", "storage_quota"));
    }
    storage.set(key, msg.params?.value);
    return respond(msg.id, okResult({ ok: true }));
  }
  if (method === "close") {
    log("harness", "app called close()");
    return respond(msg.id, okResult({ ok: true }));
  }
  return respond(msg.id, errorResult(`Unknown method: ${String(method)}`, "unknown_method"));
}

window.addEventListener("message", (event) => {
  if (frame.contentWindow === null || event.source !== frame.contentWindow) return;
  const msg = event.data;
  if (typeof msg !== "object" || msg === null) return;
  if (msg.v !== 1 || msg.kind !== "req") return;
  handleRequest(msg);
});

function loadFrame() {
  const path = appInput.value.trim();
  if (path === "") {
    log("harness", "No app path given.", "error");
    return;
  }
  pending.clear();
  renderPending();
  const url = new URL(path, window.location.href);
  log("harness", `loading ${url.href}`);
  frame.src = url.href;
}

frame.addEventListener("load", () => {
  if (frame.contentWindow === null) return;
  pushEvent("host.ready", {});
  renderSnapshot();
});

viewerSelect.addEventListener("change", () => {
  viewerId = Number(viewerSelect.value) || 101;
  log("harness", `viewer is now ${currentMember().displayName} (#${viewerId}); reloading frame`);
  loadFrame();
});

strictSandbox.addEventListener("change", () => {
  frame.setAttribute(
    "sandbox",
    strictSandbox.checked ? "allow-scripts" : "allow-scripts allow-same-origin",
  );
  log(
    "harness",
    strictSandbox.checked
      ? "sandbox is now allow-scripts (opaque origin; ES modules need CORS from the static server)"
      : "sandbox is now allow-scripts allow-same-origin",
  );
  loadFrame();
});

loadButton.addEventListener("click", loadFrame);
appInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") loadFrame();
});

pushUpdated.addEventListener("click", () => {
  log("harness", "manual session.updated");
  pushSessionUpdated();
});

refreshSnapshot.addEventListener("click", renderSnapshot);

joinViewerButton.addEventListener("click", () => {
  if (session.players.some((player) => player.userId === viewerId)) {
    log("harness", `#${viewerId} is already a player`);
    return;
  }
  if (session.status !== "open") {
    log("harness", "session is not open", "error");
    return;
  }
  session.players.push({ userId: viewerId, staked: 0 });
  log("harness", `#${viewerId} joined as a player`);
  pushSessionUpdated();
});

resetSessionButton.addEventListener("click", () => {
  session = freshSession();
  privateBlobs.clear();
  storage.clear();
  balances.clear();
  for (const member of MEMBERS) balances.set(member.id, 50);
  pending.clear();
  renderPending();
  log("harness", "session, balances and storage reset");
  pushSessionUpdated();
});

clearLogButton.addEventListener("click", () => {
  logView.textContent = "";
});

// Start: honour ?app=<path> from the query string, else the default template.
const params = new URLSearchParams(window.location.search);
const initialApp = params.get("app");
if (initialApp !== null && initialApp.trim() !== "") appInput.value = initialApp.trim();
const initialViewer = params.get("viewer");
if (initialViewer !== null && memberById(Number(initialViewer)) !== null) {
  viewerId = Number(initialViewer);
  viewerSelect.value = String(viewerId);
}
renderSnapshot();
loadFrame();
