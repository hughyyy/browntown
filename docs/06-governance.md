# 06 — Governance: polls, actions and tokens

Design sketch for the 2026-12-15 requests (`FR-53`…`FR-63`, `D-55`…`D-60`). Nothing is
built yet; `O-28`…`O-37` are the questions that shape the tables below.

## 1. Why the three fit together

```
tokens ──pay for──► proposal (yes/no poll) ──passes──► action executes
   ▲                                                      │
   └─────────────── daily grant (50) ◄────────────────────┘
```

A **poll** is a message-shaped object. An **action** is a proposal that names a change and
its parameters. A **token** is the scarce thing that makes proposals cost something, so a
small group cannot flood itself with votes.

## 2. Data model (proposal)

```sql
polls(id, conversation_id, message_id, created_by, kind, choice, question,
      closes_at, closed_at, created_at)          -- kind: yes_no|fixed|open
poll_options(id, poll_id, label, added_by NULL, created_at)
poll_votes(poll_id, user_id, option_id, created_at)  -- PK(poll_id,user_id,option_id)
                                                     -- single-choice enforced in code
pins(conversation_id, message_id, pinned_by, created_at)  -- PK(conversation_id,message_id)

-- channel surfaces
ALTER TABLE conversations ADD COLUMN topic TEXT;          -- ≤140 chars
ALTER TABLE conversations ADD COLUMN background_key TEXT; -- media storage key

-- identity
ALTER TABLE users ADD COLUMN flair TEXT;                  -- ≤24 chars, nullable

-- catalogue and proposals
flair_overrides(user_id, kind, flair NULL, expires_at, by_action_id)
                 -- kind: suppress|overwrite; suppressed returns the user's own flair at expiry

actions(id, name, kind, parameters_schema, default_cost, enabled, updated_at)
action_proposals(id, action_id, conversation_id, proposed_by, params_json,
                 poll_id, status, executed_at, error, created_at)
-- status: open|passed|failed|cancelled|applied|apply_failed

-- money
token_ledger(id, user_id, delta, reason, ref_type, ref_id, at)
                 -- reason: daily_grant|poll_create|action_propose|agent_invoke|pin|unpin
                 --         |transfer_out|transfer_in|admin_adjust
```

Balance is always `SUM(delta)` for the current UTC day; the midnight grant is one ledger row
per user per day (`+50`), not a stored counter that can drift.

## 3. Poll lifecycle

Polls live in **groups only** (`O-28`): channels are broadcast-shaped, DMs are a two-party
conversation.

1. `POST /api/conversations/:id/polls` — validates balance, charges `poll_create` in the same
   transaction as the poll and its system message, returns the poll.
2. `POST /api/polls/:id/votes {optionIds[]}` — membership, open state, single/multi rule,
   upsert; no token cost (`O-30`).
3. `POST /api/polls/:id/options` — only for `open` polls, deduplicated case-insensitively.
4. Close on `closes_at` (a timer), by the creator, or by an owner/admin. Closing evaluates
   the pass rule (`O-29`) once, in one transaction, and either fires the attached action or
   records the failure.

## 4. Actions

Each catalogue row names a kind the server knows how to apply, so no proposal can invent an
effect. Initial kinds, all parameterised and validated:

| Kind | Parameters | Default price | Applied by |
|------|-----------|---------------|-----------|
| `set_channel_background` | `key` (media) | 5 | writing `conversations.background_key` |
| `clear_channel_background` | — | 5 | nulling it |
| `set_channel_topic` | `topic` | 5 | writing `conversations.topic` |
| `set_member_flair` | `userId`, `flair` | 5 | writing `users.flair` |
| `suppress_member_flair` | `userId`, `durationHours` (8) | 5 | a `suppress` row that hides the flair until it expires |
| `overwrite_member_flair` | `userId`, `flair`, `durationHours` (8) | 10 | an `overwrite` row holding the temporary flair |
| `set_member_voice` | `userId`, `voice` | 5 | writing the TTS preference |

Execution is `apply(proposal)` inside the same transaction that marks the proposal
`applied`; a throw marks `apply_failed` with the message, notifies the proposer and logs
(`NFR-18`). Nothing is silently half-applied, and nothing is undone automatically: a later
action can revert it (`D-64`).

**Governance of governance** (`FR-60`): the catalogue rows are data. Proposing “add an
action kind”, “change a price” or “disable pinning” is another action whose parameters edit
`actions`. That keeps the mechanism uniform, at the cost of a validation layer that must
refuse kinds it cannot apply.

## 5. Tokens

- Grant: at 00:00 UTC, one `daily_grant` ledger row of `+50` per active account.
- Spend: `poll_create`, `action_propose`, `agent_invoke`, `pin`, `unpin` (a swap is one
  `pin` charge) and `transfer_out`; the spend row and the object it pays for commit together
  (`NFR-17`), so a retry cannot double-charge.
- Transfer: debit and credit are two ledger rows in one transaction (`D-63`); the dialog on a
  profile takes an amount and a confirmation. Any whole amount up to the sender's balance,
  no fee and no daily cap; person accounts only (`D-65`).
- Balance: derived, never stored; a read is `SUM(delta)` for the current day.
- Visibility: public balance on the profile card and member list; the ledger itself is for
  the owner and admins (`O-36`).
- Prices: `actions.default_cost` plus a `poll_create` and `agent_invoke` setting in the
  console; all default to 5.

## 6. Channel surfaces

- **Background**: stored like an avatar (`media` path, private), rendered behind the message
  pane under a palette-aware scrim so text keeps AA contrast in all six themes.
- **Topic**: one line in the channel header; editing rights follow the owner/admin rule
  (`D-53`).
- **Pins**: a header panel listing up to five, with pinner and time; message deletion removes
  the pin. Rights and the cap are `O-33`.
- **Flair**: up to 16 characters, shown next to the display name in the message list, member
  list and profile; self-service, and an action can suppress it or overwrite it for 8 hours
  (`D-62`). A sweep restores the previous state at `expires_at`.

## 7. Invariants

1. A vote is one row per member per option; changing a vote replaces it, never duplicates.
2. A closed poll never changes its tally and fires its action at most once.
3. A token spend without its object, or an object without its spend, cannot exist — one
   transaction.
4. Balances never go negative; a spend is refused before the object is created.
5. Action execution is the only path that mutates channel surfaces or another user’s flair —
   admins keep their direct routes, which are logged separately.

## 8. Building order

1. `users.flair`, `conversations.topic`, `pins`, and the UI for them — no economy.
2. Polls without tokens (kinds, votes, close, tally).
3. The ledger + daily grant + spend on polls/agents.
4. The action catalogue, proposals and execution, starting with the two channel actions.
5. Admin console cards for prices and the catalogue.

Each step should land with `NFR-18` events so the shakedown log tells the story.
