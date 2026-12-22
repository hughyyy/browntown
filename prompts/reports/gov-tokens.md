# Governance — Tokens stream (`feat/tokens`)

**Landed.** `src/server/tokens/service.ts` (balance view, ledger view, daily-grant sweep,
governance settings list/update with audit), `src/server/plugins/tokens.ts` (default-exported
Fastify plugin), `test/tokens/{helpers,ledger.test,service.test,routes.test}.ts`.
No stubs. Owned paths only; `app.ts`, `src/shared/**`, `package.json`, `011_governance.sql`
and `tokens/ledger.ts` untouched.

**Routes** (plugin prefix `/api`; `originGuard` on the plugin; per-route auth):
| Method | Path | Auth | Answer / errors |
|---|---|---|---|
| GET | `/tokens/me` | user | `{balance: TokenBalanceView, history: TokenLedgerEntry[]}` today, newest first |
| GET | `/tokens/user/:userId` | user | `TokenBalanceView`; 404 `not_found` for missing/inactive account |
| POST | `/tokens/transfer` | user | `{toUserId, amount}` → `{from, to}`; 400 `invalid_amount`, 409 `transfer_to_self` / `insufficient_tokens` / `recipient_not_person`, 404 `not_found`; runs `ledger.transfer` in one `db.transaction` |
| GET | `/admin/governance/settings` | admin | `{settings: Record<string, number>}` |
| PATCH | `/admin/governance/settings` | admin | `{key, value}` → `{settings}`; 400 `unknown_setting` or `invalid_value` (safe integer ≥ 0); writes `admin_audit` in the same transaction |

**Audit row:** action `governance.setting.update`, target `setting:<key>`, detail JSON
`{key, previous, value}`. Appended via `appendAudit` from `src/server/admin/audit.ts`.

**Sweep.** `onReady` runs once then every `GRANT_SWEEP_INTERVAL_MS` (60 000), timer `unref()`'d
and `clearInterval` on `onClose`. `sweepDailyGrants` calls `ensureDailyGrant` for every
`users.is_active = 1` account and emits `token.grant` (`userId`, `amount`, `day`) only when the
grant row did not exist before and does after. Errors are logged, never thrown from the timer.

**Events.** `token.grant` as above; `token.transfer` (`fromUserId`, `toUserId`, `amount`) emitted
after the transfer transaction commits. No token amounts logged under secret-matching keys.

**Orchestrator wiring:** `import tokensPlugin from "./plugins/tokens.js";`
`await app.register(tokensPlugin, { prefix: "/api" });`
Tests register the same plugin explicitly in `test/tokens/helpers.ts`.

**Downstream notes.** Admin UI: surface `unknown_setting` / `invalid_value` inline from PATCH.
Transfer UI: handle the contract codes in the table; amounts must be whole numbers. Lazy
balance reads (`balance`/`history`) still write the daily grant inside the foundation ledger;
those lazy inserts do not emit `token.grant` — only the 60 s sweep emitters do.

**Verification.**
```
$ npx tsc -p tsconfig.server.json --noEmit
(no output)
$ node --import tsx --test test/tokens/*.test.ts
✔ daily grant is idempotent and the balance resets on the next UTC day (34.327708ms)
✔ spend refuses insufficient_tokens and leaves the balance untouched (14.733507ms)
✔ transfer writes both rows atomically and rolls back fully (15.774113ms)
✔ transfer refuses agents, bad amounts, self, unknown and overdraw (13.670275ms)
✔ GET /tokens/me returns today's balance and ledger, newest first (450.73758ms)
✔ GET /tokens/user/:userId is public to users and 404s unknown ids (94.92908ms)
✔ POST /tokens/transfer moves tokens atomically and reports both balances (65.696611ms)
✔ POST /tokens/transfer maps every refusal to its contract code (72.96175ms)
✔ transfer rolls back both ledger rows if the transaction fails (65.21515ms)
✔ GET/PATCH /admin/governance/settings are admin-only and audited (52.551552ms)
✔ sweep grants active accounts once and emits token.grant only on insert (28.194765ms)
ℹ tests 11
ℹ pass 11
ℹ fail 0
```
**Not verified.** No full `npm test` (other streams' work in this wave; prohibited by context);
timer cadence not waited out in a live 60 s test — `onReady` sweep + `unref`/clear path exercised
by app boot/close in every route test and sweep logic tested directly with an injected clock.
