# 04 — Agents, TTS and provider configuration (design sketch)

Covers the 2026-12-14 requests: agents as contactable targets (`FR-49`…`FR-51`), read-aloud
TTS (`FR-46`, `FR-47`), and the admin console that configures providers and models
(`FR-52`). Decisions are `D-41`…`D-44`; the open questions are `O-17`…`O-25` in
`docs/00-decisions.md`. Nothing here is built yet.

## 1. Three adapters, one registry

```
            ┌──────────────────────────┐
            │      ProviderRegistry    │  reads provider_settings (DB), admin-managed
            │  tokens · defaults       │  decrypts a token only when a call needs it
            └───────┬──────────┬───────┘
                    │          │
   ┌────────────────┴──┐   ┌───┴────────────────┐   ┌───────────────────┐
   │    AgentRunner    │   │     TtsProvider    │   │   SearchProvider  │
   │  model + prompt   │   │ browser|server|xai │   │   scrappey|stub   │
   │  tool policy      │   │ voice personality  │   │   admin-configured │
   └───────────────────┘   └────────────────────┘   └───────────────────┘
```

Rule: a feature asks the registry for the provider **for that function**
(`agents`, `tts`, `transcription`, `gifs`, `search`), never for "the" provider. Swapping
xAI for a local model is a settings change, not a code change (`NFR-14`).

Transcription already follows this shape on the worker side (D-25); TTS and agents copy it.

## 2. Agents as participants

- Storage (`O-17`): one author FK is worth a lot — messages, mentions, FTS and reactions all
  key on `users.id`. Recommendation: `users.kind IN ('person','agent')` with a null
  password hash for agents, plus `agent_configs(user_id, provider, model, system_prompt,
  context_limit, tools_json, max_tool_calls, timeout_ms, max_output_tokens)`.
- Presence: agents are never online/away/offline; the UI shows a static marker instead.
- Directory: agents appear beside people, labelled as agents, so a DM is one click.
- Visibility (`D-48`): each agent is either visible to everyone for DMs, or hidden from the
  sidebar and enabled per user (`agent_access`). Visibility gates the sidebar only — anyone
  already in a conversation containing the agent can interact with it.
- Provisioning: only an admin adds an agent to a group or channel; members cannot.
- Group participation (`D-42`): membership row like anyone; a message triggers an agent only
  when the body mentions its handle **and** the agent is a member. One response per mention;
  a response cannot trigger another agent (no chains) unless a later decision allows it.
- Context (`D-46`): the runner reads only messages the agent could already read — it holds a
  real membership row and the same authorization joins apply (`D-30`). It starts with the
  last **20** messages including transcripts, may page back **up to 50 per request** with no
  depth limit, and may keyword-search (multiple terms, grep-like) **only inside the
  conversation that invoked it**. Cross-conversation retrieval is a hard error, not a policy.

## 3. Invocation path

```
message.send ──► mentions parsed ──► agent mentioned & is a member?
                                         │
                                         ▼
                              enqueue agent_run (SQLite row)
                                         │
              ┌──────────────────────────┴──────────────────────────┐
              │ tools: read_conversation(before, limit≤50)           │
              │        search_conversation(terms[], window)          │
              │        web_search(query) via the Scrappey adapter     │
              │        each call counted, capped, timed out           │
              └──────────────────────────┬──────────────────────────┘
                                         ▼
                        exactly one assistant message posted
                        (author = agent, marked "agent reply")
```

- A run has `status RUNNING|DONE|FAILED`, `started_at`, `finished_at`, `error`,
  `tool_calls` — the admin console shows recent failures.
- `NFR-13`: hard timeout (default 60 s), tool-call cap (default 2), one response, no
  retries that duplicate a posted message. Failure policy is `O-26`.
- Spend (`D-47`, `D-51`, `NFR-16`): each run records provider, model, tokens and cost,
  attributed to the **invoking user** (DM sender, or whoever mentioned the agent) for the
  dashboard breakdown only. One **aggregate** daily cap (default **$5**, admin-configurable,
  UTC reset) hard-stops new runs when reached; nothing is charged per user.
- The agent's reply is an ordinary message row: searchable, deletable, reactable, attributed.

## 4. Read-aloud TTS

| Implementation | Transport | Notes |
|----------------|-----------|-------|
| `browser` | Web Speech API | free, offline, voices vary by OS; the fallback when no key exists |
| `xai` | server-side API call, audio streamed back | per-character cost, best quality; voice personality per account (`FR-47`) |
| `server` | local model on the box | consistent voice, CPU cost, no egress |

- Rollout (`D-40`): the browser engine is day 1 and needs no key. xAI is day 2, admin-gated
  **per user** — off for everyone, enabled first for the owner, then by user — so the
  feature can be tried before it is exposed. Voice personality per user is day 3 and not yet
  decided. The selector renders only when that user's gate is open.
- `POST /api/tts` returns audio for one message; the server enforces per-user rate limits and
  refuses text over a configured cap.
- Caching (`O-20`): proposal is to cache xAI renders per (message id, voice) in `data/tts/`
  so a re-listen costs nothing; the cache is a backup-covered directory, clearable.
- The client keeps one utterance at a time and stops on navigation, matching the voice-note
  player's single-playback rule.

## 5. Admin console (`FR-52`)

Sections, each with its own route under `/admin`:

| Section | Actions |
|---------|---------|
| Users | search, promote/demote, deactivate, issue reset link, change handle (no cooldown) |
| Invites | create, list with creator/expiry/use, revoke |
| Agents | create/edit: identity, model, prompt, context, tools, caps; enable/disable |
| Providers | one card per provider: token, status (configured/absent), "test" button |
| Functions | map transcription / agents / TTS / GIF search / web search to a provider+model |
| Usage | agent spend per user and per agent against the daily budget, with the runs behind each figure |
| Activity | recent agent runs and failures, last provider errors, and a read-only view of the app's console logs |
| Export | a one-click export of users, invites, agents and usage (no message bodies by default) |
| Audit | append-only admin action log: who changed what, when, from which IP |

Invariants: tokens are write-only in the UI (masked after save), never returned by any
route, and decrypted only at call time (`NFR-14`). Every admin action is logged once `O-25`
settles the audit question.

## 6. Migration sketch

```sql
-- 003_agents.sql (proposal; shape depends on O-17)
ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'person'
  CHECK (kind IN ('person', 'agent'));

CREATE TABLE agent_configs (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider       TEXT    NOT NULL,
  model          TEXT    NOT NULL,
  system_prompt  TEXT    NOT NULL,
  context_limit  INTEGER NOT NULL DEFAULT 50,
  tools          TEXT    NOT NULL DEFAULT '["read_conversation"]',
  max_tool_calls INTEGER NOT NULL DEFAULT 2,
  timeout_ms     INTEGER NOT NULL DEFAULT 60000,
  max_output_tokens INTEGER NOT NULL DEFAULT 800
);

CREATE TABLE agent_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  trigger_message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  tool_calls INTEGER NOT NULL DEFAULT 0,
  error TEXT, started_at INTEGER NOT NULL, finished_at INTEGER
);

CREATE TABLE agent_access (          -- per-user enablement when the agent is not public
  agent_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enabled_at    INTEGER NOT NULL,
  PRIMARY KEY (agent_user_id, user_id)
);

CREATE TABLE agent_usage (            -- one row per run, for the budget and breakdown
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
  cost_micros INTEGER NOT NULL,      -- integer micro-dollars, never floats
  at INTEGER NOT NULL
);

CREATE TABLE user_features (          -- entitlement gate, e.g. tts_xai per user
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feature TEXT NOT NULL,
  enabled_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, feature)
);

CREATE TABLE provider_settings (
  provider TEXT PRIMARY KEY,            -- klipy | xai | openrouter | huggingface | scrappey
  token_ciphertext TEXT,                -- encrypted at rest (`O-24`)
  updated_at INTEGER NOT NULL
);

CREATE TABLE function_settings (
  function TEXT PRIMARY KEY,            -- transcription | agents | tts | gifs | web_search
  provider TEXT NOT NULL,
  model TEXT,
  voice TEXT
);
```

`FR-44` (self-conversation) needs its own migration; see `O-21`. `FR-48` adds a
`recording` client frame; see `O-23`.

## 7. Ordering

1. `FR-42`, `FR-43`, `FR-44`, `FR-48` — small, no new infrastructure.
2. `FR-52` provider registry + admin console skeleton (tokens, function map).
3. `FR-49`…`FR-51` agents on top of the registry.
4. `FR-46`, `FR-47` TTS, which reuses the registry and the profile settings page.
