# Deep Fryer (FR-79 … FR-84, NFR-22)

Static built-in mini-app (`miniapps/deepfry/`) that deep-fries an image draft from a BrownTown
chat and returns the rendered JPEG to the composer draft. It is a single-editor session
(`players: {min: 1, max: 1}`); other conversation members may open it read-only.

## Bundle

| File | Role |
|------|------|
| `manifest.json` | id `deepfry`, name `Deep Fryer`, version `0.1.0`, players 1–1, permissions `state`, `attach`, `maxStake` 0, `maxPayout` 0 |
| `fry.js` / `fry.d.ts` | Pure ES module (no DOM): defaults/specs, immutable settings and nub/override helpers, bulge pass resolution, JPEG helpers, Caman-compatible filter math, glfx-style bulge warp |
| `app.js` | DOM, canvas 2D pipeline, debounced rendering, nub interactions, override popup, host bridge wiring |
| `bridge.js` | Reference copy of `miniapps/_template/bridge.js` |
| `index.html`, `style.css`, `icon.svg` | Page, theme-aware styles (`ctx.theme.mode` light/dark), icon |

Nothing is fetched at runtime: the bundle has no external resources and works under
`connect-src 'none'`. No vendor libraries are bundled; the small set of filter and bulge
formulas needed by the reference pipeline are implemented locally in `fry.js` (see
[Reference behaviour](#reference-behaviour)).

## Launch and send

- Launch input: the host calls `ctx` and populates `ctx.launch` with the draft image
  (`{attachmentId, dataUrl, mime}` as in the app spec; also accepts the framework's
  `imageDataUrl`/`imageMime` names). The app loads `dataUrl` into a canvas no wider than
  `min(800, imageWidth)` and renders the reference defaults. If no launch image is present
  it shows a friendly message asking the user to open Deep Fryer from a chat draft image.
- **Send to chat** encodes the visible rendered canvas with `canvas.toBlob("image/jpeg",
  outputQuality)` (`quality` when the after-JPEG pass is on, otherwise `0.8`) and calls
  `host.call("attach", {blob})`. The button shows a busy state, is disabled while a render is
  pending/running or an upload is in flight, and surfaces host errors inline.
- Read-only/spectators: derived from the session view (editor is the session owner in
  `session.players` with `status === "open"`; also respects `ctx.readOnly`/spectator role
  fields if a host supplies them). Read-only viewers see a notice, disabled controls and no
  nub editing.

## Controls

All sections are collapsible (`<details>`) and every slider shows its numeric value.

| Section | Control | Range / step | Default |
|---------|---------|--------------|---------|
| Filters | Brightness | −10 … 30, step 1 | **15** |
| | Contrast | 0 … 300, step 1 | **155** |
| | Sharpen | 0 … 800, step 1 | **83** |
| | Saturation | 0 … 300, step 1 | **0** |
| | Noise | 0 … 100, step 1 | **18** |
| JPEG | Before (filters) checkbox | on/off | off |
| | After (filters) checkbox | on/off | **on** |
| | Repetitions | 1 … 200, step 1 | **28** |
| | Quality | 0 … 0.5, step 0.025 | **0.175** |
| Bulge | Enable bulge | on/off | **on** |
| | Global strength | −1 … 1, step 0.05 | **0.7** |
| | Global radius | 0 … 1, step 0.05 | **0.2** |

- **Reset to defaults** restores every slider/checkbox above and clears all nubs and
  overrides.
- **Send to chat** returns the fried JPEG as described above.
- The status line shows progress for long JPEG loops (`JPEGing — i/n`) and a veil covers
  the canvas while rendering. Slider input is debounced (~150 ms) with a fast preview path
  (bulge + filters, no JPEG loops); releasing a slider runs the full pipeline.
- **Nubs:** with Bulge enabled, click the canvas to add a nub, drag a nub to move it (live
  bulge-only preview during the drag; full render on drop), and left-click a nub without
  dragging to remove it. Hint: “Click the canvas to add/remove nubs; right-click a node for
  overrides.”
- **Per-node override popup:** right-click (or long-press on touch) a nub to open a popup
  anchored beside it showing the nub's index and a checkbox “Override strength & radius”.
  Ticking it initialises a per-node override from the current global strength/radius and
  reveals two sliders with the same ranges/steps as the globals, prefilled with the node's
  current effective values. While dragging either per-node slider, the popup and the
  control panel fade to 35 % opacity until release. Escape or a pointer-down elsewhere
  closes the popup; right-click never deletes a nub (left-click still does).
  Overrides survive global slider changes; unticking clears the override and the nub
  follows the globals again. A node without an override always follows the globals.

## Reference behaviour

Captured from <https://deepfriedmemes.com/> (page HTML + `main.js` from GitHub
`efskap/deepfriedmemes.com`, fetched 2026-12-22). The pipeline follows that reference:

1. Draw the original image on a canvas with width `min(800, image width)` and proportional
   height (`MAX_WIDTH` in `fry.js`, kept so it can be raised later).
2. If **Before** is checked, repeat `repetitions` times: draw the current bitmap, draw the
   two 2-px edge tears from the reference (`ctx.drawImage(img, 0, 0, w, 2, 0, -1, w, 2)` —
   top 2 rows shifted up 1 px; `ctx.drawImage(img, h - 2, 0, w, 1, 0, h - 1, w, 1)` — the
   bottom-row tear), encode JPEG at `max(0, quality + Math.random() * 0.025)`, decode and
   repeat. Progress shows `JPEGing — i/n`.
3. If Bulge is enabled, apply each nub in order using a glfx.js `bulgePinch`-equivalent
   warp with radius `effectiveRadius * (canvasWidth + canvasHeight) / 2`, effective strength
   `override ?? global`, and the nub's canvas-pixel position (no -4 px fudge; positions are
   exact). Then apply non-zero filters in the order
   **brightness → contrast → sharpen → saturation → noise**.
4. If **After** is checked, first encode/decode once at the browser default JPEG quality,
   then repeat the same `repetitions` JPEG edge-tear/jitter loop on the filtered image.
5. Output JPEG is encoded at `quality` when **After** is on, otherwise at `0.8`.

The local filter formulas mirror CamanJS (MIT) as used by the reference: brightness adds
`floor(255 * v/100)`, contrast scales around mid-grey by `((v + 100)/100)^2`, sharpen is the
3×3 `[0,-a,0,-a,1+4a,-a,0,-a,0]` kernel with `a = v/100`, saturation moves non-max channels
by `(max - c) * (-v/100)`, and noise adds one uniform random offset in
`[-|v|*2.55, +|v|*2.55]` per pixel. The bulge warp mirrors glfx.js `bulgePinch` (MIT)
including its smoothstep bulge and pinch formulas. The bulge transform runs on the CPU in
`fry.js` (composed inverse mapping with bilinear sampling) and is applied before filters.

## Licences

No third-party code is vendored in this bundle. The algorithm formulas above are compatible
reimplementations of behaviour observed in CamanJS (MIT) and glfx.js (MIT); their
respective MIT licences permit this use and are acknowledged here.

## Tests

```sh
node --import tsx --test test/miniapps/deepfry.test.ts
node --check miniapps/deepfry/fry.js
node --check miniapps/deepfry/app.js
```

`deepfry.test.ts` covers defaults/ranges/order, manifest shape, immutable nub state
transitions, effective override resolution, override/global interaction, radius scaling and
pass order, quality jitter/output quality, edge-tear rects, canvas sizing, filter formula
helpers and order, bulge warp math and bilinear distortion.

`bridge.js` is the template bridge with `connect` declared `async` so it is valid ESM
(and `node --check`-clean).

## Manual test checklist

1. Open Deep Fryer from a chat image draft; image appears with the default values above;
   opening it without launch image shows the friendly empty-state message.
2. Move each filter slider: numeric value updates, preview debounces, release runs the full
   render (status shows `JPEGing — i/n`), and Reset restores all defaults.
3. Toggle JPEG Before/After (both on = both passes), change repetitions/quality; verify
   edge tearing and noisy JPEG artefacts appear and progress updates.
4. Bulge is on by default; click canvas adds nubs (numbered), drag moves with live bulge-only
   preview and full render on drop, left-click removes; hint matches the spec text.
5. Right-click a nub: popup opens anchored, nub is not deleted; ticking “Override strength &
   radius” reveals prefilled sliders; dragging either slider fades the popup and the control
   panel to 0.35 opacity until release; Escape/outside click closes; overrides survive global
   changes; unticking clears them.
6. Send to chat: busy state disables the button while encoding/uploading; the host replaces
   the composer draft with the fried JPEG (Wave 1 integration) or an error is surfaced.
7. Spectator/read-only session: notice shown, controls disabled, nubs not editable. Closing
   the panel without sending leaves the composer's original draft untouched.
8. In browser devtools confirm no network requests (only local bundle files/data URLs).
