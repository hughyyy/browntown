# W1-SHELL — app shell, themes, login, settings

## Landed
- `theme/`: six named pairs, `light|dark|system`; `system` is reactive (W0's `prefersDark()` inside a computed never invalidated); picker tiles preview both halves in place (`data-theme` scoped, applied only on choose); choice → `PATCH /api/me {theme: <pair.dark>, themeMode}` signed in (loading matches either half), always device-cached; `src/client/public/theme-boot.js` paints the resolved theme before the app module.
- `layout/AppShell.vue` + `layout/shell.ts`: `280px | 1fr | 320px` with a collapsible aside; under 900 px one pane at a time (`data-pane`) with a back button that moves focus; composer slot pinned under the thread scroll area; safe-area insets; skip link focuses `<main>`; 720×450 (200 % zoom) has no horizontal overflow.
- `api.ts` (one wrapper: `credentials:'include'`, JSON, `{error:{code,message}}` → `ApiError`, abort, 401 → `/login?next=` once), `session.ts`, `ui/`, `directory/`, `pages/` (Login, Invite, Settings + 4 sections, Chat empty state), `pwa/register.ts` + manifest/SW/icons. Router: added `/invite/:code`; `/` requires auth; `/settings` works signed out (appearance only).
- AA fixes on the library palettes: primary buttons fill with `--accent-strong` and label with `--accent-ink` (ink overridden for Sunshine/Mint); disabled buttons are outlines, not `opacity: .55` (that dropped the label to 2.2:1); skip link matches the button fill; `--link` override for the default dark theme; `--text-2` placeholders; `--text-3` control borders. "Continue without signing in" is gone: `/` requires auth, so it bounced back to `/login`.

## Theme pairs (switcher order)
| key | name | dark | light |
|---|---|---|---|
| classic | Classic | `dark` | `light` |
| warm | Warm | `late-night` | `sunshine` |
| violet | Violet | `amethyst` | `lavender` |
| blush | Blush | `bubblegum` | `sakura` |
| green | Green | `matrix` | `mint` |
| contrast | High contrast | `high-contrast` | `high-contrast-light` |

## API calls per page
| Page | Calls |
|---|---|
| Login | `POST /api/auth/login {handle,password}` → `GET /api/me` |
| Invite | `POST /api/invites/:code/accept {handle?,password}` → `GET /api/me` |
| Chat | `GET /api/me` (guard); directory: `GET /api/users?q=` |
| Settings | `GET /api/me`; `PATCH /api/me {displayName,statusText}` / `{theme,themeMode}` / `{transcriptMode}`; `POST /api/me/avatar` (multipart `avatar`, 512² JPEG from a browser crop); `GET /api/sessions`; `DELETE /api/sessions/:id`; `POST /api/auth/logout` |

## Verification
- `npx vue-tsc -p tsconfig.client.json --noEmit` → clean. `npm run build:client` → `index.html 1.45 kB`, `index-Dp-CzzbG.css 41.01 kB`, `index-BC2awAcp.js 134.46 kB`. `npx tsc -p tsconfig.server.json --noEmit` → clean. `npm run build:server` → `dist/server/index.js 150.0 kB`.
- Run: `PORT=3101 DATABASE_PATH=/tmp/bt-shell.db MEDIA_DIR=/tmp/bt-shell-media SESSION_SECRET=… PUBLIC_ORIGIN=http://127.0.0.1:3101 node dist/server/index.js`; screenshots in `prompts/reports/screens/` (12 files): login light/dark 1440 + light 390 with the primary button enabled, settings Classic-dark / Violet-dark / Violet-light 1440, Violet-dark and Violet-light 390, chat dark/light 1440, chat + details 390.
- Theme survives reload; with localStorage cleared the account supplies it; `system` follows emulation live (boot proof: app bundle blocked → `<html data-theme="amethyst">`, body `#0d0a17`). Exercised: invite redeem → shell, login + remembered handle, profile save, avatar 512² → 256², transcript mode, sessions + "This device", sign out everywhere, directory debounce + profile card + stub actions, Escape closes the dialog, skip link focuses `<main>`. PWA: manifest/SW/icons 200; SW registers in production, shell-only cache, `/api`, `/media`, `/ws`, `/healthz` bypassed.

## Measured contrast — rendered primary button
Pixels sampled from a PNG clip of each rendered button (centre-left of the fill) matched the computed fill exactly in all 12 themes. Label = resolved text colour vs sampled fill; fill = sampled fill vs the card surface; link = `--link` on `--bg`; disabled = the outline button's label and border vs the surface.

| Pair | Mode | Button label | Fill vs surface | Link text | Disabled label | Disabled border |
|---|---|---|---|---|---|---|
| Classic | dark | 8.08 | 7.40 | 6.57 | 7.99 | 4.70 |
| Classic | light | 6.85 | 6.85 | 5.13 | 7.78 | 5.67 |
| Warm | dark | 10.11 | 9.85 | 7.91 | 8.65 | 4.42 |
| Warm | light | 4.91 | 3.77 | 4.74 | 6.43 | 4.10 |
| Violet | dark | 6.99 | 6.84 | 7.70 | 8.46 | 4.65 |
| Violet | light | 9.05 | 9.05 | 7.75 | 8.37 | 5.13 |
| Blush | dark | 8.21 | 7.98 | 6.95 | 8.77 | 4.97 |
| Blush | light | 7.84 | 7.84 | 6.63 | 8.02 | 5.00 |
| Green | dark | 13.78 | 14.54 | 15.05 | 9.72 | 5.08 |
| Green | light | 5.05 | 5.05 | 4.97 | 7.11 | 4.72 |
| High contrast | dark | 16.13 | 15.21 | 14.97 | 16.16 | 12.71 |
| High contrast | light | 11.38 | 10.62 | 8.95 | 16.25 | 11.79 |

Minimums: label 4.91, fill 3.77, link 4.74, disabled label 6.43, disabled border 4.10 — all ≥ 4.5 (text) / 3.0 (UI).

## Downstream must know
- **CHAT-UI**: `ChatPage.vue` exposes `#nav` (conversations placeholder + DirectoryPanel), the default slot (thread), `#aside`, optional `#composer`; `useShell()` gives `show("thread"|"aside")`, `back()`, `asideOpen`. DirectoryPanel emits `message` / `addToGroup`; ChatPage stubs them with announcements.
- **AUTH contract used**: `{user: MeProfile}` from `GET/PATCH /api/me`, login, invite accept and avatar upload (`preferences` nested); `{users: PublicUser[]}`; `{sessions: SessionInfo[]}`; avatar URL `/api/users/:id/avatar`. `admin:create` now mints targeted invites (the earlier defect — an unusable admin plus a new-account invite — is fixed); the invite page keeps its optional handle for untargeted `POST /invites` links.
- Non-GET requests need `PUBLIC_ORIGIN` or `originGuard` answers 403 "Cross-origin request refused.". FR-35's reconnecting banner belongs to REALTIME.
- **Outside the stated ownership**: `index.html` (manifest/icons/theme-color links + `/theme-boot.js`) and `vite.config.ts` (`publicDir: "src/client/public"`) — the SW must be served at `/sw.js` with scope `/`, and the Dockerfile already carries `src/`.
- Not verified: install prompt, iOS/Safari, offline navigation beyond the SW cache, WebSocket reconnecting, other engines.

## Delta — `/c/:id` deep link
- Added `{ path: "/c/:id", name: "conversation", component: ChatPage, meta: { requiresAuth: true } }`; `/` is unchanged and the id stays a string param for CHAT-UI (`route.params.id`). Verified on the built client: vue-tsc clean, `/c/42` reload keeps the URL and renders the shell, back/forward keep the param, and signed out `/c/42` → `/login?next=/c/42` with sign-in landing back on `/c/42`.
