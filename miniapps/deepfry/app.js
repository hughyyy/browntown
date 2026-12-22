// Deep Fryer mini-app: DOM, canvas pipeline and host-bridge wiring.
// Pure state/defaults/pipeline math lives in fry.js.
import { connect } from "./bridge.js";
import {
  BULGE_SPECS,
  FILTER_ORDER,
  FILTER_SPECS,
  JPEG_SPECS,
  MAX_WIDTH,
  addNub,
  applyBulge,
  applyFilters,
  createDefaultSettings,
  effectiveNubValues,
  edgeTearRects,
  findNub,
  fitCanvasSize,
  jitterQuality,
  moveNub,
  outputQuality,
  removeNub,
  resolveBulgePasses,
  setBulgeGlobals,
  setNubOverrideEnabled,
  setNubOverrideValue,
} from "./fry.js";

const FILTER_LABELS = {
  brightness: "Brightness",
  contrast: "Contrast",
  sharpen: "Sharpen",
  saturation: "Saturation",
  noise: "Noise",
};

const els = {
  subtitle: document.getElementById("subtitle"),
  viewer: document.getElementById("viewer"),
  readonly: document.getElementById("readonly"),
  empty: document.getElementById("empty"),
  workspace: document.getElementById("workspace"),
  panel: document.getElementById("panel"),
  reset: document.getElementById("reset"),
  send: document.getElementById("send"),
  status: document.getElementById("status"),
  message: document.getElementById("message"),
  filtersControls: document.getElementById("filters-controls"),
  jpegControls: document.getElementById("jpeg-controls"),
  bulgeControls: document.getElementById("bulge-controls"),
  canvasWrap: document.getElementById("canvas-wrap"),
  canvas: document.getElementById("canvas"),
  nubs: document.getElementById("nubs"),
  veil: document.getElementById("veil"),
  popup: document.getElementById("popup"),
  popupTitle: document.getElementById("popup-title"),
  overrideEnabled: document.getElementById("override-enabled"),
  overrideControls: document.getElementById("override-controls"),
  hint: document.getElementById("hint"),
};

let host = null;
let ctx = null;
let session = null;
let settings = createDefaultSettings();

let sourceCanvas = null;
let previewCanvas = null;
let previewCtx = null;
let displayCtx = null;
let imageReady = false;
let editable = false;

let sending = false;
let sent = false;
let rendering = false;
let hasFullRender = false;
let dirty = true;
let renderToken = 0;

let pendingTimer = null;
let pendingMode = null;
let previewRaf = 0;
let dragState = null;
let popupNubId = null;
let nubSeq = 0;
let statusText = "Loading…";
let errorText = "";
const nubEls = new Map();

const panelInputs = [];
const popupInputs = [];
const filterRows = new Map();
const jpegRows = {};
const bulgeRows = {};
let popupRows = {};

function decimalsForStep(step) {
  const text = String(step);
  if (text.includes("e-")) return Number(text.split("e-")[1]) || 0;
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}

function formatValue(value, spec) {
  return Number(value).toFixed(decimalsForStep(spec.step));
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeSliderRow(id, label, spec, value, handlers = {}) {
  const row = el("div", "control");
  const labelEl = el("label", "control-label", label);
  labelEl.htmlFor = id;
  const output = el("output", "control-value", formatValue(value, spec));
  output.htmlFor = id;
  const input = document.createElement("input");
  input.type = "range";
  input.id = id;
  input.className = "slider";
  input.min = String(spec.min);
  input.max = String(spec.max);
  input.step = String(spec.step);
  input.value = String(value);
  input.addEventListener("input", () => {
    const next = Number(input.value);
    output.textContent = formatValue(next, spec);
    handlers.onInput?.(next);
  });
  input.addEventListener("change", () => {
    const next = Number(input.value);
    output.textContent = formatValue(next, spec);
    handlers.onChange?.(next);
  });
  if (handlers.onPointerStart) input.addEventListener("pointerdown", handlers.onPointerStart);
  if (handlers.onPointerEnd) {
    input.addEventListener("pointerup", handlers.onPointerEnd);
    input.addEventListener("pointercancel", handlers.onPointerEnd);
  }
  row.append(labelEl, output, input);
  return { row, input, output };
}

function makeCheckboxRow(id, label, checked, onChange) {
  const row = el("label", "check");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.id = id;
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  row.append(input, el("span", "", label));
  return { row, input };
}

function setSliderValue(row, value, spec) {
  row.input.value = String(value);
  row.output.textContent = formatValue(value, spec);
}

function buildControls() {
  for (const key of FILTER_ORDER) {
    const spec = FILTER_SPECS[key];
    const row = makeSliderRow(`filter-${key}`, FILTER_LABELS[key], spec, settings.filters[key], {
      onInput(value) {
        settings = { ...settings, filters: { ...settings.filters, [key]: value } };
        markDirty();
        schedulePreview();
      },
      onChange() {
        markDirty();
        scheduleFull(0);
      },
    });
    filterRows.set(key, row);
    panelInputs.push(row.input);
    els.filtersControls.append(row.row);
  }

  const jpegBefore = makeCheckboxRow("jpeg-before", "Before", settings.jpeg.before, (checked) => {
    settings = { ...settings, jpeg: { ...settings.jpeg, before: checked } };
    markDirty();
    scheduleFull(0);
  });
  const jpegAfter = makeCheckboxRow("jpeg-after", "After", settings.jpeg.after, (checked) => {
    settings = { ...settings, jpeg: { ...settings.jpeg, after: checked } };
    markDirty();
    scheduleFull(0);
  });
  panelInputs.push(jpegBefore.input, jpegAfter.input);
  jpegRows.before = jpegBefore;
  jpegRows.after = jpegAfter;

  jpegRows.repetitions = makeSliderRow(
    "jpeg-repetitions",
    "Repetitions",
    JPEG_SPECS.repetitions,
    settings.jpeg.repetitions,
    {
      onInput(value) {
        settings = { ...settings, jpeg: { ...settings.jpeg, repetitions: value } };
        markDirty();
        schedulePreview();
      },
      onChange() {
        markDirty();
        scheduleFull(0);
      },
    },
  );
  jpegRows.quality = makeSliderRow(
    "jpeg-quality",
    "Quality",
    JPEG_SPECS.quality,
    settings.jpeg.quality,
    {
      onInput(value) {
        settings = { ...settings, jpeg: { ...settings.jpeg, quality: value } };
        markDirty();
        schedulePreview();
      },
      onChange() {
        markDirty();
        scheduleFull(0);
      },
    },
  );
  panelInputs.push(jpegRows.repetitions.input, jpegRows.quality.input);
  els.jpegControls.append(
    jpegBefore.row,
    jpegAfter.row,
    jpegRows.repetitions.row,
    jpegRows.quality.row,
  );

  const bulgeEnabled = makeCheckboxRow(
    "bulge-enabled",
    "Enable bulge",
    settings.bulge.enabled,
    (checked) => {
      settings = setBulgeGlobals(settings, { enabled: checked });
      markDirty();
      syncNubs();
      refreshPopupForGlobals();
      scheduleFull(0);
    },
  );
  panelInputs.push(bulgeEnabled.input);
  bulgeRows.enabled = bulgeEnabled;

  for (const field of ["strength", "radius"]) {
    const spec = BULGE_SPECS[field];
    const row = makeSliderRow(
      `bulge-${field}`,
      field === "strength" ? "Strength" : "Radius",
      spec,
      settings.bulge[field],
      {
        onInput(value) {
          settings = setBulgeGlobals(settings, { [field]: value });
          markDirty();
          refreshPopupForGlobals();
          schedulePreview();
        },
        onChange() {
          markDirty();
          refreshPopupForGlobals();
          scheduleFull(0);
        },
      },
    );
    bulgeRows[field] = row;
    panelInputs.push(row.input);
    els.bulgeControls.append(row.row);
  }
  els.bulgeControls.prepend(bulgeEnabled.row);

  popupRows = {};
  for (const field of ["strength", "radius"]) {
    const spec = BULGE_SPECS[field];
    const row = makeSliderRow(
      `nub-${field}`,
      field === "strength" ? "Strength" : "Radius",
      spec,
      settings.bulge[field],
      {
        onInput(value) {
          onPopupSliderInput(field, value);
        },
        onChange(value) {
          onPopupSliderChange(field, value);
        },
        onPointerStart: beginSliderFade,
        onPointerEnd: endSliderFade,
      },
    );
    popupRows[field] = row;
    popupInputs.push(row.input);
    els.overrideControls.append(row.row);
  }

  els.overrideEnabled.addEventListener("change", () => {
    if (!popupNubId || !isInteractive()) return;
    settings = setNubOverrideEnabled(settings, popupNubId, els.overrideEnabled.checked);
    const nub = findNub(settings, popupNubId);
    if (!nub) {
      closePopup();
      return;
    }
    const values = effectiveNubValues(nub, settings.bulge);
    setPopupSliders(values.strength, values.radius);
    els.overrideControls.hidden = !els.overrideEnabled.checked;
    updateControlsDisabled();
    syncNubs();
    markDirty();
    scheduleFull(0);
  });
}

function syncControlsFromSettings() {
  for (const key of FILTER_ORDER) {
    const row = filterRows.get(key);
    if (row) setSliderValue(row, settings.filters[key], FILTER_SPECS[key]);
  }
  jpegRows.before.input.checked = settings.jpeg.before;
  jpegRows.after.input.checked = settings.jpeg.after;
  setSliderValue(jpegRows.repetitions, settings.jpeg.repetitions, JPEG_SPECS.repetitions);
  setSliderValue(jpegRows.quality, settings.jpeg.quality, JPEG_SPECS.quality);
  bulgeRows.enabled.input.checked = settings.bulge.enabled;
  setSliderValue(bulgeRows.strength, settings.bulge.strength, BULGE_SPECS.strength);
  setSliderValue(bulgeRows.radius, settings.bulge.radius, BULGE_SPECS.radius);
}

function setPopupSliders(strength, radius) {
  setSliderValue(popupRows.strength, strength, BULGE_SPECS.strength);
  setSliderValue(popupRows.radius, radius, BULGE_SPECS.radius);
}

function beginSliderFade() {
  els.panel.classList.add("faded");
  els.popup.classList.add("faded");
}

function endSliderFade() {
  els.panel.classList.remove("faded");
  els.popup.classList.remove("faded");
}

function renderStatus() {
  els.status.textContent = statusText;
}

function updateMessage() {
  els.message.textContent = errorText;
  els.message.hidden = errorText === "";
}

function setVeil(visible) {
  els.veil.hidden = !visible;
  els.canvasWrap.classList.toggle("rendering", visible);
}

function isInteractive() {
  return editable && imageReady && !sending && !sent;
}

function updateSendButton() {
  const readyToSend =
    editable &&
    imageReady &&
    hasFullRender &&
    !dirty &&
    !rendering &&
    !sending &&
    !sent &&
    pendingTimer === null;
  els.send.disabled = !readyToSend;
  els.send.textContent = sending ? "Sending…" : sent ? "Sent to chat" : "Send to chat";
}

function updateControlsDisabled() {
  const locked = !editable || !imageReady || sending || sent;
  for (const input of panelInputs) input.disabled = locked;
  els.reset.disabled = locked;
  els.overrideEnabled.disabled = locked;
  for (const input of popupInputs) {
    input.disabled = locked || !els.overrideEnabled.checked;
  }
  updateSendButton();
}

function updateChrome() {
  const conversation = ctx?.conversation?.name ? `${ctx.conversation.name} · ` : "";
  els.subtitle.textContent = session
    ? `${conversation}session #${session.id} · ${session.status}`
    : "Deep Fryer";
  els.viewer.textContent = ctx?.viewer?.displayName
    ? `${ctx.viewer.displayName} · ${editable ? "editor" : "spectator"}`
    : "";
  if (ctx && session && !editable) {
    els.readonly.textContent =
      session.status !== "open"
        ? "This fryer session has ended — controls are read-only."
        : "Watching read-only — only the session owner can edit this image.";
    els.readonly.hidden = false;
  } else {
    els.readonly.hidden = true;
  }
  updateControlsDisabled();
  syncNubs();
}

function applyTheme(theme) {
  const mode = theme?.mode === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = mode;
}

function computeEditable() {
  if (!ctx || !session) return false;
  if (
    ctx.readOnly === true ||
    ctx.viewer?.readOnly === true ||
    ctx.role === "spectator" ||
    ctx.viewer?.role === "spectator"
  ) {
    return false;
  }
  if (session.status !== "open") return false;
  const viewerId = ctx.viewer?.id;
  if (session.ownerId !== undefined && session.ownerId !== viewerId) return false;
  if (Array.isArray(session.players) && session.players.length > 0) {
    if (!session.players.some((player) => player && player.userId === viewerId)) return false;
  }
  return true;
}

function getLaunchDataUrl(context) {
  const launch = context?.launch;
  if (!launch || typeof launch !== "object") return null;
  const candidate = launch.dataUrl ?? launch.imageDataUrl;
  return typeof candidate === "string" && /^data:image\//i.test(candidate) ? candidate : null;
}

function readableError(err) {
  const code = err && typeof err === "object" ? err.code : undefined;
  const messages = {
    not_in_session: "Join the session as the editor before sending.",
    not_owner: "Only the session owner can send this image.",
    session_closed: "This fryer session has already ended.",
    already_settled: "This fryer session has already ended.",
    attachment_too_large: "The fried image is too large to send.",
    file_too_large: "The fried image is too large to send.",
    attach_too_large: "The fried image is too large to send.",
    unsupported_type: "That image type can't be attached.",
    timeout: "The host did not respond — try again.",
  };
  if (code && messages[code]) return messages[code];
  if (err && typeof err === "object" && typeof err.message === "string" && err.message) {
    return err.message;
  }
  return "Something went wrong.";
}

function markDirty() {
  dirty = true;
  hasFullRender = false;
  updateSendButton();
}

function cancelScheduledRender() {
  clearTimeout(pendingTimer);
  pendingTimer = null;
  pendingMode = null;
  updateSendButton();
}

function cancelInFlightRender() {
  renderToken += 1;
  if (rendering) {
    rendering = false;
    setVeil(false);
    updateSendButton();
  }
}

function schedulePreview(delay = 150) {
  if (!imageReady) return;
  if (pendingTimer !== null && pendingMode === "full") return;
  clearTimeout(pendingTimer);
  pendingMode = "preview";
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    pendingMode = null;
    void runRender(false);
  }, delay);
  updateSendButton();
}

function scheduleFull(delay = 0) {
  if (!imageReady) return;
  clearTimeout(pendingTimer);
  pendingMode = "full";
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    pendingMode = null;
    void runRender(true);
  }, delay);
  updateSendButton();
}

function clientToCanvas(clientX, clientY, rect = els.canvas.getBoundingClientRect()) {
  const width = sourceCanvas ? sourceCanvas.width : els.canvas.width;
  const height = sourceCanvas ? sourceCanvas.height : els.canvas.height;
  if (!rect.width || !rect.height) return { x: 0, y: 0 };
  return {
    x: ((clientX - rect.left) / rect.width) * width,
    y: ((clientY - rect.top) / rect.height) * height,
  };
}

function createNubElement(id) {
  const node = el("div", "nub");
  node.dataset.nubId = id;
  node.setAttribute("role", "button");
  node.tabIndex = -1;
  const label = el("span", "nub-index");
  node.append(label);
  node.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!isInteractive()) return;
    openOverridePopup(id);
  });
  node.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !isInteractive()) return;
    event.preventDefault();
    startNubDrag(event, id, node);
  });
  return { el: node, label };
}

function syncNubs() {
  if (!imageReady || !sourceCanvas) {
    els.nubs.hidden = true;
    for (const entry of nubEls.values()) entry.el.remove();
    nubEls.clear();
    return;
  }
  els.nubs.hidden = !settings.bulge.enabled;
  const seen = new Set();
  settings.nubs.forEach((nub, index) => {
    seen.add(nub.id);
    let entry = nubEls.get(nub.id);
    if (!entry) {
      entry = createNubElement(nub.id);
      nubEls.set(nub.id, entry);
      els.nubs.append(entry.el);
    }
    entry.el.style.left = `${(nub.x / sourceCanvas.width) * 100}%`;
    entry.el.style.top = `${(nub.y / sourceCanvas.height) * 100}%`;
    entry.label.textContent = String(index + 1);
    entry.el.setAttribute("aria-label", `Nub ${index + 1}`);
    entry.el.classList.toggle("nub--override", Boolean(nub.override));
    entry.el.classList.toggle("nub--disabled", !isInteractive());
  });
  for (const [id, entry] of nubEls) {
    if (!seen.has(id)) {
      entry.el.remove();
      nubEls.delete(id);
    }
  }
  if (popupNubId) {
    const nub = findNub(settings, popupNubId);
    if (!nub) closePopup();
    else positionPopup(nub);
  }
}

function positionPopup(nub) {
  if (!nub || els.popup.hidden) return;
  const wrapRect = els.canvasWrap.getBoundingClientRect();
  const canvasRect = els.canvas.getBoundingClientRect();
  if (!wrapRect.width || !canvasRect.width) return;
  const x = (nub.x / els.canvas.width) * canvasRect.width + (canvasRect.left - wrapRect.left);
  const y = (nub.y / els.canvas.height) * canvasRect.height + (canvasRect.top - wrapRect.top);
  const popupWidth = els.popup.offsetWidth || 220;
  const popupHeight = els.popup.offsetHeight || 160;
  const left = Math.min(Math.max(8, x + 14), Math.max(8, wrapRect.width - popupWidth - 8));
  const top = Math.min(Math.max(8, y + 14), Math.max(8, wrapRect.height - popupHeight - 8));
  els.popup.style.left = `${left}px`;
  els.popup.style.top = `${top}px`;
}

function openOverridePopup(id) {
  const nub = findNub(settings, id);
  if (!nub || !isInteractive()) return;
  const index = settings.nubs.findIndex((item) => item.id === id);
  popupNubId = id;
  els.popupTitle.textContent = `Node ${index + 1}`;
  const values = effectiveNubValues(nub, settings.bulge);
  setPopupSliders(values.strength, values.radius);
  els.overrideEnabled.checked = Boolean(nub.override);
  els.overrideControls.hidden = !nub.override;
  els.popup.hidden = false;
  positionPopup(nub);
  updateControlsDisabled();
}

function closePopup() {
  if (els.popup.hidden && popupNubId === null) return;
  els.popup.hidden = true;
  popupNubId = null;
  endSliderFade();
}

function refreshPopupForGlobals() {
  if (!popupNubId) return;
  const nub = findNub(settings, popupNubId);
  if (!nub) {
    closePopup();
    return;
  }
  const values = effectiveNubValues(nub, settings.bulge);
  setPopupSliders(values.strength, values.radius);
  els.overrideEnabled.checked = Boolean(nub.override);
  els.overrideControls.hidden = !nub.override;
  updateControlsDisabled();
  positionPopup(nub);
}

function onPopupSliderInput(field, value) {
  if (!popupNubId || !isInteractive()) return;
  settings = setNubOverrideValue(settings, popupNubId, field, value);
  if (!els.overrideEnabled.checked) {
    els.overrideEnabled.checked = true;
    els.overrideControls.hidden = false;
    updateControlsDisabled();
  }
  syncNubs();
  markDirty();
  schedulePreview();
}

function onPopupSliderChange(field, value) {
  if (!popupNubId || !isInteractive()) return;
  settings = setNubOverrideValue(settings, popupNubId, field, value);
  endSliderFade();
  syncNubs();
  markDirty();
  scheduleFull(0);
}

function startNubDrag(event, id, node) {
  const nub = findNub(settings, id);
  if (!nub) return;
  cancelScheduledRender();
  cancelInFlightRender();
  const startPoint = clientToCanvas(event.clientX, event.clientY);
  const state = {
    id,
    el: node,
    pointerId: event.pointerId,
    startClientX: event.clientX,
    startClientY: event.clientY,
    startCanvasX: startPoint.x,
    startCanvasY: startPoint.y,
    startNubX: nub.x,
    startNubY: nub.y,
    moved: false,
    longPressed: false,
    timer: 0,
  };
  dragState = state;
  try {
    node.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture is best-effort; window listeners still receive moves.
  }
  node.classList.add("dragging");
  if (event.pointerType !== "mouse") {
    state.timer = setTimeout(() => {
      if (dragState === state && !state.moved) {
        state.longPressed = true;
        openOverridePopup(id);
      }
    }, 550);
  }
  window.addEventListener("pointermove", onNubPointerMove);
  window.addEventListener("pointerup", onNubPointerUp);
  window.addEventListener("pointercancel", onNubPointerCancel);
}

function onNubPointerMove(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  const state = dragState;
  const distance = Math.hypot(event.clientX - state.startClientX, event.clientY - state.startClientY);
  if (!state.moved && distance > 3) {
    state.moved = true;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = 0;
    }
    if (state.longPressed) closePopup();
  }
  if (!state.moved) return;
  const point = clientToCanvas(event.clientX, event.clientY);
  const dx = point.x - state.startCanvasX;
  const dy = point.y - state.startCanvasY;
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  const x = Math.min(width, Math.max(0, state.startNubX + dx));
  const y = Math.min(height, Math.max(0, state.startNubY + dy));
  settings = moveNub(settings, state.id, x, y);
  markDirty();
  syncNubs();
  scheduleBulgePreview();
}

function teardownNubDrag() {
  const state = dragState;
  if (!state) return null;
  dragState = null;
  clearTimeout(state.timer);
  window.removeEventListener("pointermove", onNubPointerMove);
  window.removeEventListener("pointerup", onNubPointerUp);
  window.removeEventListener("pointercancel", onNubPointerCancel);
  try {
    state.el.releasePointerCapture?.(state.pointerId);
  } catch {
    // ignore
  }
  state.el.classList.remove("dragging");
  return state;
}

function onNubPointerUp(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  const state = teardownNubDrag();
  if (!state) return;
  if (!state.moved && !state.longPressed) {
    settings = removeNub(settings, state.id);
    if (popupNubId === state.id) closePopup();
    markDirty();
    syncNubs();
    scheduleFull(0);
    return;
  }
  if (state.moved) {
    markDirty();
    scheduleFull(0);
  }
}

function onNubPointerCancel(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  const state = teardownNubDrag();
  if (!state) return;
  if (state.moved) {
    markDirty();
    scheduleFull(0);
  }
}

function scheduleBulgePreview() {
  if (previewRaf) return;
  previewRaf = requestAnimationFrame(() => {
    previewRaf = 0;
    if (!imageReady || !sourceCanvas) return;
    cancelScheduledRender();
    cancelInFlightRender();
    drawBulgeOnlyPreview();
  });
}

function drawBulgeOnlyPreview() {
  if (!sourceCanvas || !displayCtx) return;
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  if (!previewCanvas) {
    previewCanvas = document.createElement("canvas");
    previewCtx = previewCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (previewCanvas.width !== width || previewCanvas.height !== height) {
    previewCanvas.width = width;
    previewCanvas.height = height;
  }
  previewCtx.clearRect(0, 0, width, height);
  previewCtx.drawImage(sourceCanvas, 0, 0, width, height);
  if (settings.bulge.enabled && settings.nubs.length > 0) {
    const image = previewCtx.getImageData(0, 0, width, height);
    applyBulge(image, resolveBulgePasses(settings, width, height));
    previewCtx.putImageData(image, 0, 0);
  }
  displayCtx.clearRect(0, 0, width, height);
  displayCtx.drawImage(previewCanvas, 0, 0, width, height);
  statusText = "Previewing bulge…";
  renderStatus();
  updateSendButton();
}

function drawTornFrame(context, bitmap, width, height) {
  context.clearRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  for (const rect of edgeTearRects(width, height)) {
    context.drawImage(bitmap, rect.sx, rect.sy, rect.sw, rect.sh, rect.dx, rect.dy, rect.dw, rect.dh);
  }
}

function encodeCanvasJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    const done = (blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode the JPEG."));
    };
    if (quality === undefined) canvas.toBlob(done, "image/jpeg");
    else canvas.toBlob(done, "image/jpeg", quality);
  });
}

async function decodeImageBlob(blob) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(blob);
    } catch {
      // Fall back to an HTMLImageElement below.
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode the JPEG."));
    };
    img.src = url;
  });
}

function yieldToUi() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function hasActiveFilters(filters) {
  return FILTER_ORDER.some((key) => {
    const value = filters[key];
    return typeof value === "number" && Number.isFinite(value) && value !== 0;
  });
}

async function runRender(full) {
  if (!imageReady || !sourceCanvas) return;
  const token = ++renderToken;
  rendering = true;
  setVeil(true);
  statusText = full ? "Rendering…" : "Previewing…";
  renderStatus();
  updateSendButton();

  try {
    await yieldToUi();
    if (token !== renderToken) return;

    const width = sourceCanvas.width;
    const height = sourceCanvas.height;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    let bitmap = sourceCanvas;
    const repetitions = settings.jpeg.repetitions;
    const quality = settings.jpeg.quality;

    if (full && settings.jpeg.before) {
      for (let i = 1; i <= repetitions; i += 1) {
        if (token !== renderToken) return;
        statusText = `JPEGing — ${i}/${repetitions}`;
        renderStatus();
        drawTornFrame(context, bitmap, width, height);
        const blob = await encodeCanvasJpeg(canvas, jitterQuality(quality, Math.random()));
        if (token !== renderToken) return;
        bitmap = await decodeImageBlob(blob);
        if (token !== renderToken) return;
        await yieldToUi();
      }
    }

    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);

    if (settings.bulge.enabled && settings.nubs.length > 0) {
      const passes = resolveBulgePasses(settings, width, height);
      if (passes.length > 0) {
        const image = context.getImageData(0, 0, width, height);
        applyBulge(image, passes);
        context.putImageData(image, 0, 0);
      }
    }

    if (hasActiveFilters(settings.filters)) {
      const image = context.getImageData(0, 0, width, height);
      applyFilters(image, settings.filters, Math.random);
      context.putImageData(image, 0, 0);
    }

    if (full && settings.jpeg.after) {
      statusText = `JPEGing — 0/${repetitions}`;
      renderStatus();
      const introBlob = await encodeCanvasJpeg(canvas);
      if (token !== renderToken) return;
      bitmap = await decodeImageBlob(introBlob);
      if (token !== renderToken) return;
      for (let i = 1; i <= repetitions; i += 1) {
        if (token !== renderToken) return;
        statusText = `JPEGing — ${i}/${repetitions}`;
        renderStatus();
        drawTornFrame(context, bitmap, width, height);
        const blob = await encodeCanvasJpeg(canvas, jitterQuality(quality, Math.random()));
        if (token !== renderToken) return;
        bitmap = await decodeImageBlob(blob);
        if (token !== renderToken) return;
        await yieldToUi();
      }
      context.clearRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
    }

    if (token !== renderToken) return;
    displayCtx.clearRect(0, 0, width, height);
    displayCtx.drawImage(canvas, 0, 0, width, height);

    if (full) {
      hasFullRender = true;
      dirty = false;
      statusText = "Done";
    } else {
      statusText = "Preview";
    }
  } catch (err) {
    if (token === renderToken) {
      errorText = readableError(err);
      statusText = "Render failed";
      updateMessage();
    }
  } finally {
    if (token === renderToken) {
      rendering = false;
      setVeil(false);
      renderStatus();
      updateSendButton();
    }
  }
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load the draft image."));
    img.src = src;
  });
}

async function loadSourceImage(dataUrl) {
  const img = await loadImageElement(dataUrl);
  const naturalWidth = img.naturalWidth || img.width;
  const naturalHeight = img.naturalHeight || img.height;
  if (!naturalWidth || !naturalHeight) throw new Error("The draft image has no size.");
  const size = fitCanvasSize(naturalWidth, naturalHeight, MAX_WIDTH);
  sourceCanvas = document.createElement("canvas");
  sourceCanvas.width = size.width;
  sourceCanvas.height = size.height;
  const sourceContext = sourceCanvas.getContext("2d", { willReadFrequently: true });
  sourceContext.clearRect(0, 0, size.width, size.height);
  sourceContext.drawImage(img, 0, 0, size.width, size.height);

  els.canvas.width = size.width;
  els.canvas.height = size.height;
  displayCtx = els.canvas.getContext("2d", { willReadFrequently: true });
  displayCtx.clearRect(0, 0, size.width, size.height);
  displayCtx.drawImage(sourceCanvas, 0, 0, size.width, size.height);

  previewCanvas = document.createElement("canvas");
  previewCanvas.width = size.width;
  previewCanvas.height = size.height;
  previewCtx = previewCanvas.getContext("2d", { willReadFrequently: true });

  imageReady = true;
}

async function sendToChat() {
  if (!isInteractive() || sending) return;
  if (!hasFullRender || dirty || rendering || pendingTimer !== null) return;
  sending = true;
  errorText = "";
  updateMessage();
  statusText = "Sending…";
  renderStatus();
  updateControlsDisabled();
  try {
    const blob = await new Promise((resolve, reject) => {
      els.canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error("Could not encode the fried image."));
        },
        "image/jpeg",
        outputQuality(settings),
      );
    });
    await host.call("attach", { blob });
    sent = true;
    statusText = "Sent to chat — your fried image is in the draft.";
    renderStatus();
  } catch (err) {
    errorText = readableError(err);
    statusText = "Send failed";
    renderStatus();
    updateMessage();
  } finally {
    sending = false;
    updateControlsDisabled();
  }
}

function onReset() {
  if (!isInteractive()) return;
  settings = createDefaultSettings();
  closePopup();
  syncControlsFromSettings();
  markDirty();
  syncNubs();
  scheduleFull(0);
}

function onCanvasClick(event) {
  if (!isInteractive() || !settings.bulge.enabled || !sourceCanvas) return;
  const point = clientToCanvas(event.clientX, event.clientY);
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  const x = Math.min(width, Math.max(0, point.x));
  const y = Math.min(height, Math.max(0, point.y));
  nubSeq += 1;
  const id = `nub-${nubSeq}`;
  settings = addNub(settings, { id, x, y });
  markDirty();
  syncNubs();
  scheduleFull(0);
}

function onDocumentPointerDown(event) {
  if (!popupNubId) return;
  if (els.popup.contains(event.target)) return;
  closePopup();
}

function onDocumentKeyDown(event) {
  if (event.key === "Escape" && popupNubId) {
    closePopup();
  }
}

function showEmpty(message) {
  els.empty.textContent = message;
  els.empty.hidden = false;
  els.workspace.hidden = true;
  updateControlsDisabled();
}

function extractSessionView(data) {
  if (!data || typeof data !== "object") return null;
  if (typeof data.status === "string") return data;
  if (data.session && typeof data.session === "object" && typeof data.session.status === "string") {
    return data.session;
  }
  return null;
}

function refreshFromSession() {
  editable = computeEditable();
  if (!editable) {
    closePopup();
    cancelScheduledRender();
    cancelInFlightRender();
  }
  updateChrome();
}

function onSessionUpdated(data) {
  const view = extractSessionView(data);
  if (view) {
    session = view;
    refreshFromSession();
    return;
  }
  if (!host) return;
  host
    .call("session")
    .then((fresh) => {
      if (fresh && typeof fresh === "object") {
        session = fresh;
        refreshFromSession();
      }
    })
    .catch(() => {
      // Keep the last known session view.
    });
}

function onThemeChanged(data) {
  let theme = data?.theme ?? data;
  if (typeof theme === "string") theme = { mode: theme };
  if (theme && typeof theme === "object") {
    if (!ctx) ctx = {};
    ctx.theme = { ...(ctx.theme ?? {}), ...theme };
    applyTheme(ctx.theme);
  }
}

function wireDom() {
  buildControls();
  syncControlsFromSettings();
  els.reset.addEventListener("click", onReset);
  els.send.addEventListener("click", () => {
    void sendToChat();
  });
  els.canvas.addEventListener("click", onCanvasClick);
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  document.addEventListener("keydown", onDocumentKeyDown);
  window.addEventListener("pointerup", endSliderFade);
  window.addEventListener("pointercancel", endSliderFade);
  window.addEventListener("resize", () => {
    if (!popupNubId) return;
    const nub = findNub(settings, popupNubId);
    if (nub) positionPopup(nub);
  });
  updateControlsDisabled();
}

async function main() {
  try {
    host = await connect();
    host.on("session.updated", onSessionUpdated);
    host.on("theme.changed", onThemeChanged);
    ctx = await host.call("ctx");
    applyTheme(ctx?.theme);
    try {
      session = await host.call("session");
    } catch {
      session = null;
    }
    editable = computeEditable();
    updateChrome();

    const dataUrl = getLaunchDataUrl(ctx);
    if (!dataUrl) {
      showEmpty("Open Deep Fryer from an image draft in a chat to start frying.");
      return;
    }

    await loadSourceImage(dataUrl);
    settings = createDefaultSettings();
    syncControlsFromSettings();
    els.empty.hidden = true;
    els.workspace.hidden = false;
    editable = computeEditable();
    updateChrome();
    dirty = true;
    hasFullRender = false;
    scheduleFull(0);
  } catch (err) {
    showEmpty(readableError(err));
  }
}

wireDom();
void main();
