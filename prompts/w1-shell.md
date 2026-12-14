# Dispatch W1-F — SHELL: app shell, themes, login, settings

Read `prompts/context-block.md`, `prompts/reports/w0.md`, then `docs/00-decisions.md`
(D-07, D-09, D-23, D-31, D-32), `docs/01-requirements.md` §3, §7, and `CONTEXT.md`. You own
the visible frame of the app; the chat pane belongs to CHAT-UI.

## Routing & plumbing

- Tier: high
- Primary: `huggingface/deepseek-ai/DeepSeek-V4.1-Flash-1017`
- Fallback: `openrouter/deepseek/deepseek-v4.1-flash-1017`
- Thinking: max
- Role: generate
- Estimated cost: ~120k in / 35k out, 3–4 h
- Why this tier: this is the design surface — layout, theme system, density and
  accessibility decide whether the product feels finished
- Outputs: `src/client/**` except `chat/**`, `prompts/reports/w1-shell.md`, screenshots

## Target

Own exactly: `src/client/**` except `src/client/chat/**`. You may extend
`src/client/pages/ChatPage.vue` only as an empty-state placeholder; CHAT-UI replaces its
contents in wave 2. Read-only: `src/shared/**`, `src/server/**`, `docs/**`.

## Change

1. `theme/` — finish the W0 scaffold: six pairs (the report lists them), `light|dark|system`
   with `prefers-color-scheme` following, persisted per user via `PATCH /api/me` when signed
   in and `localStorage` otherwise. A theme picker that previews each pair without applying
   it until chosen. No flash on load: set `dataset.theme` before first paint.
2. `layout/` — three-pane desktop (`nav 280px | thread | aside 320px` collapsible),
   collapsing to a one-pane stack under 900 px with a back affordance; sticky composer slot
   (CHAT-UI fills it); safe-area insets; visible focus rings; skip-to-content link.
3. `api.ts` — one fetch wrapper: `credentials:'include'`, JSON, `{error:{code,message}}`
   surfaced as a typed `ApiError`, 401 → route to `/login` once (no redirect loops), abort
   support. All pages use it.
4. Pages:
   - `LoginPage` — handle + password, inline error, disabled-while-submitting, remembers
     nothing but the handle.
   - `InvitePage` (`/invite/:code`) — set handle + password, password rules shown, success
     routes to `/`.
   - `SettingsPage` — profile (display name, status message, avatar upload with preview),
     appearance (six pairs × mode), voice (transcript mode: on-play default / below /
     hidden, with a one-sentence explanation of each), sessions (device + last used +
     revoke, current session marked), sign out everywhere.
   - `DirectoryPanel` — debounced `GET /api/users?q=`, avatar + presence dot + display name,
     opens a profile card; "Message" and "Add to group" are wired to stubs that CHAT-UI
     completes.
   - `ChatPage` — empty state only (“Select a conversation”).
5. `pwa/` — `manifest.webmanifest` (name BrownTown, display standalone, theme colours per
   mode), 192/512 icons plus maskable, a service worker caching the app shell only (never
   `/api`, never `/media`), registered in `main.ts` in production.
6. Accessibility: every control labelled, `aria-live="polite"` region for status messages,
   AA contrast in all six pairs (check both modes), 200 % zoom usable.
7. Tests: no unit-test framework was added; instead verify by build + typecheck + a real
   browser pass with screenshots at 1440×900 and 390×844, light and dark, in
   `prompts/reports/screens/`.

## Constraints

- No chat logic, no message rendering, no upload UI (CHAT-UI owns those).
- Do not edit `src/shared/**`, the router's existing route paths, or the server.
- Do not add dependencies; use what is in `package.json`.
- Do not run `npm test` (other streams are writing server tests); use
  `npx vue-tsc -p tsconfig.client.json --noEmit` and `npm run build:client`.

## Acceptance

Paste typecheck and build output. Then run the built server
(`PORT=3101 DATABASE_PATH=/tmp/bt-shell.db SESSION_SECRET=... node dist/server/index.js`)
and capture screenshots: login (light + dark), settings open on the theme picker with two
different pairs, 390 px view of the same. Confirm the chosen theme survives a reload and
that `system` follows the OS emulation. Write `prompts/reports/w1-shell.md` with the theme
pair table, layout breakpoints, and the exact API calls each page makes.
