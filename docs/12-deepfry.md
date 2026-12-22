# 12 — Deep Fry image app (mini-app) — specification

Status: **built, deployed and live-verified** (2026-12-22). References `docs/09-miniapps.md` (§15 launch
input / attach upgrade), `FR-79`…`FR-85`, `D-69`, `D-70`. Reference behaviour captured from
https://deepfriedmemes.com/ (page HTML + `main.js` on GitHub `efskap/deepfriedmemes.com`,
fetched 2026-12-22).

## 1. What the user wants

After picking an image in the chat composer, the draft can go straight to the chat as today,
or **Deep fry** opens a Fryer app on that image. Inside the fryer:

- the five **core sliders** (brightness, contrast, sharpen, saturation, noise) with the
  reference ranges/defaults;
- **JPEG** crushing with checkboxes *before* / *after* / *both*, plus **repetitions** and
  **quality** sliders;
- the **buggy bulge tool** enabled **by default**: click the canvas to add/remove draggable
  nubs; global strength and radius sliders;
- **per-node overrides** (our addition): right-click a nub → a small panel with a checkbox
  "Override global strength/radius"; ticking it reveals two sliders for that node's own
  strength and radius (ranges equal to the global sliders); while adjusting those sliders the
  panel and its controls drop to ~30–50 % opacity so the effect can be seen behind it. A
  node without the override follows the globals; changing a global leaves overridden nodes
  alone.
- a **Send to chat** action that returns the rendered image to the composer draft (so a
  caption can be typed and the message sent normally).

Sending images in chat already exists (`FR-17`); this feature adds the fryer path and
launch/return plumbing to the mini-app framework.

## 2. Reference behaviour (deepfriedmemes.com, as observed)

### 2.1 Sliders and defaults

| Slider | min | max | step | default |
|--------|-----|-----|------|---------|
| brightness | −10 | 30 | 1 | **15** |
| contrast | 0 | 300 | 1 | **155** |
| sharpen | 0 | 800 | 1 | **83** |
| saturation | 0 | 300 | 1 | **0** |
| noise | 0 | 100 | 1 | **18** |

| JPEG control | value |
|--------------|-------|
| `before` checkbox | off |
| `after` checkbox | **on** |
| repetitions | 1…200, step 1, default **28** |
| quality | 0…0.5, step 0.025, default **0.175** |

| Bulge control | value |
|---------------|-------|
| Enable ("the buggy bulge tool?") | off on the site; **on by default in BrownTown** |
| global strength | −1…1, step 0.05, default **0.7** |
| global radius | 0…1, step 0.05, default **0.2** |
| nub default strength / radius | 6 / canvas width ÷ 3 (site internals; see §3.4) |

### 2.2 Pipeline (site `rerender`)

1. Start from the original image drawn on a canvas no wider than **800 px** (height keeps the
   aspect ratio).
2. If `before` is checked: repeat `repetitions` times — draw the current bitmap on the canvas,
   then draw two 2-px edge strips (top 2 rows shifted up 1 px, bottom row shifted down 1 px —
   the classic fried edge tear), encode to JPEG data URL at quality
   `max(0, quality + Math.random() * 0.025)` and decode it back. Progress text
   "JPEGing — i/n".
3. Apply **bulge** if enabled, then **filters** (order below).
4. If `after` is checked: repeat the JPEG loop again on the filtered image (the first decode
   of this pass uses the browser default JPEG quality).
5. Output: JPEG at `quality` when `after` is on, otherwise JPEG at 0.8.

### 2.3 Filters and bulge

- Filters are CamanJS effects applied with the slider values directly:
  `brightness(v)`, `contrast(v)`, `sharpen(v)`, `saturation(v)`, `noise(v)` — only when the
  value is non-zero, in that order.
- Bulge uses glfx.js `bulgePinch(x, y, radius, strength)` once per nub, in nub order.
  Radius passed to glfx = `globalRadius * (canvasCssWidth + canvasCssHeight) / 2`; strength
  = `globalStrength`; centre = nub position (−4, −4 px fudge on the site). Nubs sit in CSS
  pixels over the displayed canvas; positions scale to canvas pixels when distorted.
- Click on the canvas adds a nub at the click point (when enabled); clicking a nub removes it;
  dragging moves it (live preview with bulge only, full re-render on drop).
- Both libraries are permissively licensed (CamanJS MIT, glfx.js MIT) and can be vendored
  into the static bundle — the app cannot reach the network (`connect-src 'none'`).

## 3. BrownTown Deep Fry app

### 3.1 Shape

- Location `miniapps/deepfry/` (built-in static bundle, auto-loaded by the built-in loader as
  `id: "deepfry"`). Files: `manifest.json`, `index.html`, `style.css`, `app.js`, `fry.js`
  (pure pipeline math + state, unit-testable), `fry.d.ts`, `bridge.js`, `icon.svg`,
  `vendor/` (caman + glfx if vendored), `README.md`.
- Manifest: `id: "deepfry"`, `name: "Deep Fryer"`, players `{min: 1, max: 1}` (a single
  editor; other members may open the session read-only as spectators), permissions
  `["state", "attach"]` (plus `members` if spectators show who is watching), `maxStake: 0`,
  `maxPayout: 0`. No tokens are spent.
- Launched from the composer's draft preview ("Deep fry" beside "Send"); the session's launch
  input carries the draft image; "Send to chat" uploads the rendered JPEG through the host
  and puts it in the composer draft for sending (see §4).

### 3.2 UI

- Left/top panel: collapsible sections **Filters** (5 sliders + numeric value; "Reset"
  restores the reference defaults), **JPEG** (before/after checkboxes, repetitions,
  quality), **Bulge** (Enable checkbox on by default, global strength/radius), a
  **Done / Send to chat** button, and a status line for long renders.
- Canvas to the right/below; a **proc** veil while rendering; nubs drawn over the canvas when
  bulge is enabled; hint text "Click the canvas to add/remove nubs; right-click a node for
  overrides".
- **Per-node override popup** (right-click / long-press a nub): a small anchored panel
  showing the nub's index, a checkbox **"Override strength & radius"**, and — only while
  checked — two sliders (same ranges/steps as the globals) prefilled with the nub's current
  effective values (advancing a slider from an unchecked state initialises the override from
  the current globals). While either per-node slider is being dragged, the popup and the
  control panel fade to **35 % opacity** (within the requested 30–50 %) until the drag ends,
  so the image is visible behind. Escape or a click elsewhere closes the popup. Right-click
  never deletes a node; left-click still removes it (the popup must not interfere).
- The rendering pipeline is debounced while dragging sliders (e.g. 150 ms) and runs a fast
  preview path during drags where practical; full quality on release. Progress is shown for
  the JPEG loops.
- Output resolution follows the reference: canvas width = min(800, image width) — a
  `maxWidth` constant kept in `fry.js` so it can be raised later.

### 3.3 Data flow

1. Composer upload (existing) yields a draft attachment id and a local preview blob.
2. **Deep fry** → host calls `POST /api/miniapps/deepfry/sessions {conversationId, input:
   {attachmentId}}`; the server stores `input_json` on the session (≤1 KB).
3. The host opens the session panel; before creating the iframe it fetches the draft image
   bytes it already has (local blob or `GET /api/uploads/:id/preview` — see §4.2) and puts
   `imageDataUrl` in the bridge `ctx.launch` payload (`{...input, imageDataUrl, imageMime}`
   i.e. `{attachmentId, imageDataUrl, imageMime}`; blob and data URL cap 8 MB, MIME image/*
   only).
4. The app loads the image from `ctx.launch.imageDataUrl`, renders, and on **Send to chat**
   sends the canvas blob through `host.call("attach", { blob })`.
5. The host uploads the blob as a normal `photo` draft (`POST /api/uploads`), completes the
   session (`POST /api/miniapps/sessions/:id/complete` → `settled`, no ledger rows),
   replaces the original draft in the composer with the returned attachment id (or appends),
   closes the panel, and the user sends the message (optionally with a caption). No tokens
   are involved.
6. Cancelling/closing the panel leaves the composer draft as it was.

### 3.4 Per-node override model (pure, in `fry.js`)

```ts
interface Nub { id: string; x: number; y: number;            // canvas pixels
                override: null | { strength: number; radius: number } }
type FrySettings = {
  filters: { brightness: number; contrast: number; sharpen: number; saturation: number; noise: number };
  jpeg: { before: boolean; after: boolean; repetitions: number; quality: number };
  bulge: { enabled: boolean; strength: number; radius: number };
  nubs: Nub[];
};
```

- Effective values for a nub: `override ?? global`. Payout of every nub uses
  `bulgePinch(x, y, effectiveRadius * (w + h) / 2, effectiveStrength)` with canvas pixel
  coordinates; the reference's −4 px fudge is dropped (our own app; keep positions exact).
- Adding a nub happens on a plain click of the canvas; dragging moves it; left-click (with no
  drag) on a nub removes it; right-click opens the override popup.
- Overrides survive global slider changes; unchecking the override clears it and returns the
  node to the globals.
- Defaults exactly as §2.1 (sharpen 83, noise 18, saturation 0, jpeg after on, 28 × 0.175,
  bulge on, strength 0.7, radius 0.2).

## 4. Framework upgrades needed (docs/09 §15 addendum)

### 4.1 Session launch input and the `attach` bridge method

| Addition | Shape |
|----------|-------|
| Manifest permission `attach` | lets the app return an image to the host |
| `POST /api/miniapps/:id/sessions` body | `{conversationId, input?: object}` — `input` validated as a JSON object ≤1 KB stored in `game_sessions.input_json` |
| `ctx.launch` | the session input object for the app (opaque to the framework), plus `imageDataUrl` materialised by the host for the deepfry flow |
| Bridge `attach` (permission `attach`) | `{blob: Blob, caption?: string}` ≤8 MB, image/jpeg/png/webp → host uploads it as a `photo` draft via `POST /api/uploads` and hands the attachment to the composer; returns `{attachmentId}`; allowed only while the session is open; one call ends the editing session (status settled). The host re-validates size and type; the server upload pipeline converts to WebP as usual |
| Host rule | the host never forwards the blob to the server unchecked; the iframe still has no cookies and no network |

### 4.2 Draft preview endpoint

`GET /api/uploads/:id/preview` (session required, only `uploaded_by = caller`, only while
`message_id IS NULL`) returns the draft image bytes with private no-store headers. Needed so
the host can load the draft into a data URL for the app (and for the composer preview after
a reload). Small MEDIA addition, recorded as a core extension point.

### 4.3 Composer UI

The draft attachment tray gets a "Deep fry" action for image drafts. Choosing it opens the
deepfry session panel (existing mini-app panel) with the draft as launch input. When the app
returns a blob, the composer swaps the draft for the fried image (caption preserved) and the
user sends with the normal Send button. Nothing else in the composer changes.

## 5. Requirements

| ID | Requirement |
|----|-------------|
| FR-79 | The composer's image draft offers **Send** (unchanged path) and **Deep fry**; Deep fry launches the built-in `deepfry` mini-app with the draft image as launch input. |
| FR-80 | The fryer shows the five core sliders with the reference ranges and defaults (brightness −10–30/15, contrast 0–300/155, sharpen 0–800/83, saturation 0–300/0, noise 0–100/18) and applies them in that order. |
| FR-81 | JPEG controls: before / after / both checkboxes (after on by default), repetitions 1–200 (28), quality 0–0.5 step 0.025 (0.175); each pass draws the 2-px edge tear, encodes at `quality + rand(0…0.025)` and decodes, per the reference pipeline. |
| FR-82 | Bulge tool enabled by default: click the canvas to add a draggable nub, left-click a nub to remove it; global strength (−1…1, 0.7) and radius (0…1, 0.2); radius scaled by (w+h)/2; bulge runs before the filters. |
| FR-83 | Right-clicking a nub opens an override popup with a checkbox; checking it reveals per-node strength and radius sliders (same ranges); while dragging those sliders the popup and controls fade to 30–50 % opacity; overrides are per node, survive global changes, and unchecking clears them. |
| FR-84 | **Send to chat** returns the rendered JPEG to the composer as a draft attachment (replacing the source draft), ready to send with a caption; closing/cancelling leaves the original draft untouched. |
| FR-85 | The framework supports session launch input (`input` ≤1 KB, delivered as `ctx.launch`) and an `attach` bridge method with permission `attach` (image blob ≤8 MB returned to the host and uploaded as a photo draft); the draft preview endpoint `GET /api/uploads/:id/preview` serves the uploader's own unclaimed draft. |

| ID | Requirement |
|----|-------------|
| NFR-22 | The fryer runs entirely in the sandboxed iframe: no network, no cookies; CPU work is debounced while dragging; long JPEG loops show progress and cannot freeze the panel without feedback; vendor libs are pinned copies (MIT) or equivalent local code. |

## 6. Suggested build split

| Wave | Stream | Scope |
|------|--------|-------|
| 1 | `feat/deepfry-framework` (server + client) | `input_json` migration 013, `input` on session create + `ctx.launch`, `attach` permission + host upload-to-composer, `GET /api/uploads/:id/preview`, composer "Deep fry" action, bridge additions, tests; standards addendum `docs/09` §15 |
| 2 | `feat/deepfry-app` | `miniapps/deepfry/**`: pipeline (filters via vendored Caman or equivalent, glfx bulge or WebGL/CPU equivalent), JPEG loops with edge tear, nubs + per-node override popup with fade, sliders, Send to chat; pure-function tests (`fry.js`), manifest, README |
| 3 | review, merge, gate, deploy, live check (screenshot pipeline output through a real browser if possible) | |

## 7. Open questions

| ID | Question | Recommendation |
|----|----------|----------------|
| O-44 | Where does the fried image go: back to the composer draft (caption + normal Send) or straight into the chat? | composer draft (FR-84) — keeps captions and matches the existing upload flow |
| O-45 | Should the fried output be uploaded through the normal pipeline (re-encoded to WebP) or stored as JPEG to preserve the JPEG artefacts exactly? | normal pipeline (WebP) for simplicity; if artefacts look softened, add a JPEG-kind upload later |
| O-46 | Watchers in a deepfry session: a single editor with read-only spectators (as slots) or truly collaborative editing? | single editor, spectators may watch; collaborative editing is not needed |
| O-47 | `maxWidth` 800 like the reference, or higher (e.g. 1280) for crisper output at the cost of CPU? | 800 to match the reference look; keep the constant |
| O-48 | Vendor CamanJS/glfx.js (MIT) inside the bundle or reimplement with canvas/WebGL? | vendor pinned copies if their licences check out; reimplement if not clean |
