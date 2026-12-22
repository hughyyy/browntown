# 11 — Extensions and plugins: architecture and authoring rules

Status: **decided architecture, implementation scheduled** (`D-68`, `FR-75`…`FR-78`,
`NFR-21`). This is the default way to add anything to BrownTown from now on. Until the
registry lands, the rules in §1 still bind every change: build on the core through
extension points, never edit core modules casually.

## 1. The rule (also in `AGENTS.md`)

A new feature is an **extension**: a self-contained module plus a descriptor with an id and
its dependencies. It never edits core modules. The core is only these areas:

| Core module | Responsibility |
|-------------|----------------|
| `auth/`, `users/`, `sessions/`, `plugins/auth.ts` | accounts, sessions, pairing, invites |
| `conversations/`, `messages/`, `search/` | conversations, membership, messages, FTS |
| `realtime/`, `hub.ts` | WebSocket, presence, typing, frames |
| `media/` | uploads, transcode, thumbnails, serving |
| `tokens/ledger.ts` | token ledger primitives (spend, grant, transfer, balance) |
| `observability/` | event helper and the event-name union |
| `db.ts`, `config.ts`, `errors.ts`, `app.ts` | infrastructure and wiring |

Everything else is (or becomes) an extension: polls, governance surfaces (pins, topic,
background, flair), actions/proposals, agents, TTS, provider registry, mini-apps, each
built-in mini-app/game, the admin console sections, the fun batch, and anything added later.

## 2. Extension descriptor

Each extension lives in its own folder with one server entry:

```
src/server/extensions/<id>/
  index.ts        # descriptor + Fastify plugin (default export)
  service.ts      # optional logic
  README.md       # what it does, its API, its dependencies
```

```ts
// src/server/extensions/polls/index.ts
import type { FastifyPluginAsync } from "fastify";

export interface ExtensionDescriptor {
  id: string;                 // ^[a-z0-9][a-z0-9-]{1,31}$ — the folder name
  name: string;               // ≤40 chars, shown in the admin console
  description: string;        // ≤160 chars
  version: string;            // semver
  dependsOn?: string[];       // ids of OTHER extensions, never core modules
  defaultEnabled?: boolean;   // default true
  core?: false;               // core features never use extensions
  plugin: FastifyPluginAsync; // registers routes under the app (prefix handled by the extension)
  surfaces?: string[];        // client nav keys the UI hides when disabled
  onEnabledChange?(app, enabled: boolean): void | Promise<void>; // start/stop loops
  migrations?: string[];      // forward-only SQL files this extension owns
}

const pollsExtension: ExtensionDescriptor = {
  id: "polls",
  name: "Polls",
  description: "Group polls: yes/no, fixed and open answers.",
  version: "1.0.0",
  dependsOn: ["tokens"],
  plugin: async (app) => { /* app.register(pollsRoutes, { prefix: "/api" }) ... */ },
};

export default pollsExtension;
```

Rules for descriptors:

- `id` is unique, kebab-case, and equals the folder name.
- `dependsOn` lists extension ids only. Core modules are always available and are never
  listed. Dependencies are acyclic — the loader refuses a cycle at startup.
- The plugin registers its own routes (it may use `/api/...` or a top-level path). The
  loader passes no prefix; a single line in the registry (`src/server/extensions/registry.ts`)
  registers the descriptor; `app.ts` only registers the loader.
- `migrations` lists SQL files the extension owns (`db/migrations/NNN_<id>_*.sql`); the
  migration runner already applies every file in order — the list is documentation for the
  admin console and the dependency report.
- Client surfaces live under `src/client/<id>/` (or the owning folder) and are gated by
  `GET /api/extensions` (see §4). An extension must hide its UI when disabled, never just
  fail its API calls.
- Background loops start in `onEnabledChange(true)` / plugin `onReady` when enabled and stop
  on `false` / `onClose`; they must also re-check enabled inside the loop.

## 3. Registry, state and dependencies

- `src/server/extensions/registry.ts` statically imports every descriptor: the set of
  installed extensions is code, not uploads. Adding an extension = adding one import line
  (orchestrator-owned, like `app.ts` today).
- Runtime state lives in `extensions(id TEXT PRIMARY KEY, enabled INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, updated_by INTEGER)`; the loader seeds a row per descriptor
  (`defaultEnabled` unless set) on boot and removes rows for ids no longer present.
- **Enable** an extension: every id in `dependsOn` must currently be enabled; otherwise
  `409 missing_dependency` with the missing list. Core is always enabled.
- **Disable** an extension: if any *enabled* extension lists it in `dependsOn`, the API
  refuses with `409 has_dependents` and the dependent list. The admin may confirm
  **force**: the extension and every enabled dependent are disabled together in one
  transaction (dependents transitively) and the response lists what was disabled. The
  console shows the warning and the list before confirming.
- **Runtime gating:** the loader wraps each extension's routes with an onRequest check of the
  in-memory enabled set (reloaded on toggle); a disabled extension answers `404
  {error:{code:"extension_disabled"}}`. Toggling does not require a redeploy or restart.
  Enabling/disabling calls `onEnabledChange` so loops stop or start.
- Every toggle writes an `admin_audit` row (`extension.enabled`, `extension.disabled`,
  `extension.disable_forced`) and emits `extension.enabled` / `extension.disabled`. A refused
  disable emits `extension.disable_blocked`.

## 4. API

| Method | Path | Auth | Body → Answer |
|--------|------|------|---------------|
| GET | `/api/extensions` | user | `{extensions:[{id, name, description, enabled}]}` — client gating list (no dependency internals) |
| GET | `/api/admin/extensions` | admin | `{extensions:[{id, name, description, version, enabled, dependsOn, dependents, enabledDepsOk, defaultEnabled}]}` |
| POST | `/api/admin/extensions/:id/enable` | admin | `{}` → `{extension}`; 409 `missing_dependency {missing:[]}`; 404 unknown |
| POST | `/api/admin/extensions/:id/disable` | admin | `{force?: boolean}` → `{extension, disabled: string[]}`; 409 `has_dependents {dependents:[]}` unless `force:true` |

The admin console gains an **Extensions** page (nav entry): one row per extension with name,
description, version, enabled switch, its dependencies (as links) and dependents count.
Turning one off with enabled dependents opens a confirmation that names every dependent and
says they will be disabled too (the force call). Turning one on with a disabled dependency
shows which dependency to enable first.

## 5. Dependency graph at launch

| Extension | dependsOn |
|-----------|-----------|
| `polls` | `tokens` |
| `surfaces` (pins, topic, background, flair) | `tokens` |
| `actions` (proposals, execution) | `polls`, `surfaces` |
| `providers` (encrypted tokens, function map) | — |
| `agents` | `providers` |
| `tts` | `providers` |
| `miniapps` | `tokens` |
| each built-in game (`roulette`, `liars-dice`, `slots`, future `miniapps/<id>`) | `miniapps` |
| `fun` (coin flip, drops, bets, rain, name override) | `tokens` (and `polls` if poll betting stays here) |
| `observability` | — (or core) |
| `admin` console | — |

`tokens` stays core-adjacent because polls, pins, actions, agents and mini-apps spend from
the ledger; alternatively `tokens` itself is an extension that the others depend on and is
always enabled by default. The implementation chooses the simpler wiring and records it.

## 6. Implementation plan

1. **Loader + registry + table** (`migration 013_extensions.sql`): descriptor type, registry
   file, seeding, route gating wrapper, enable/disable with dependency checks and force,
   admin endpoints + audit + events, `GET /api/extensions`. Tests cover the dependency
   matrix (missing dep, dependents refusal, force cascade, unknown id, gating 404, cycles).
2. **Convert existing optional plugins** into descriptors (logic unchanged): polls,
   surfaces, actions, providers, agents, tts, miniapps, fun; each `plugins/<name>.ts`
   becomes the descriptor's `plugin`; the registry replaces their lines in `app.ts`.
   Dependency table declared as above.
3. **Client gating**: the settings/admin/login shell reads `GET /api/extensions` once and
   hides nav entries / composer launchers whose extension is disabled; deep links show an
   "extension disabled" state.
4. **Console Extensions page** with the dependency-aware toggles and the force confirmation.
5. Built-in mini-apps register as extensions whose `plugin` is a no-op (the miniapps loader
   already discovers `miniapps/*/manifest.json`) — the entry exists so an admin can disable a
   single game.

## 7. Acceptance

- Disabling `miniapps` with `roulette` enabled is refused with `has_dependents:["roulette"]`;
  force disables both in one transaction and the response lists both.
- Enabling `agents` while `providers` is disabled answers `missing_dependency:["providers"]`.
- A disabled extension's routes answer 404 `extension_disabled`; its admin page and client
  surfaces disappear; its loops stop within one tick; re-enabling restores all of it without
  a restart.
- Every toggle has an `admin_audit` row and an `extension.*` event with ids only.
- Existing tests keep passing with every extension enabled (default state).
