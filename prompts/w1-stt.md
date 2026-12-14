# Dispatch W1-E — STT worker: faster-whisper queue consumer

Read `prompts/context-block.md`, `prompts/reports/w0.md`, then `docs/00-decisions.md`
(D-25, D-26), `docs/01-requirements.md` (FR-21, FR-22, FR-38) and
`docs/02-architecture.md` §6. You build a separate container that consumes the
`transcriptions` queue. You do not touch the Node app.

## Routing & plumbing

- Tier: fast
- Primary: `huggingface/deepseek-ai/DeepSeek-V4-Flash-0731`
- Fallback: `openrouter/deepseek/deepseek-v4-flash-0731`
- Thinking: default
- Role: generate
- Estimated cost: ~60k in / 20k out, 1.5–2.5 h
- Why this tier: the interface is fully specified by the schema and the claim semantics;
  the work is mechanical Python with tests
- Outputs: `workers/stt/**`, `prompts/reports/w1-stt.md`

## Target

Own exactly: `workers/stt/**` and `test/stt/**` (a thin Python-free checker may live under
`test/stt`). Nothing under `src/`, `db/` or `deploy/` changes.

## Change

1. `workers/stt/pyproject.toml` + `requirements.lock` — Python 3.12, `faster-whisper`,
   `pytest`. Pin exact versions in the lock file (generate with pip-compile or `pip freeze`
   in a venv).
2. `workers/stt/stt/transcriber.py` — the adapter boundary:
   `class Transcriber(Protocol): def transcribe(path: Path) -> Transcript` where
   `Transcript(text, language, confidence, duration_ms)`. Implementations:
   `LocalWhisper(model="small", device="cpu", compute_type="int8",
   beam_size=1)` and `HostedStub` raising `NotImplementedError` with the intended shape
   documented (for a later xAI/hosted engine, D-25).
3. `workers/stt/stt/queue.py` — a single writer loop over SQLite:
   - open with `busy_timeout=5000`, `journal_mode=WAL`;
   - claim one job atomically:
     `UPDATE transcriptions SET status='running', started_at=? WHERE attachment_id =
     (SELECT attachment_id FROM transcriptions WHERE status='pending' ORDER BY
     attachment_id LIMIT 1) RETURNING attachment_id`;
   - on success write `status='done', text, language, engine='faster-whisper', model,
     confidence, finished_at` **and insert the text into `transcriptions_fts`**
     (`text, attachment_id`) in the same transaction, deleting any previous row for that
     attachment first — CHAT-SERVER's search unions that index with `messages_fts`;
   - on failure increment `attempts`, keep `status='failed'` with `error` after 3
     attempts, otherwise return it to `pending`;
   - never busy-spin: sleep `POLL_MS` (default 1000) when the queue is empty; handle
     `SQLITE_BUSY` by retrying.
4. `workers/stt/stt/main.py` — env config (`DATABASE_PATH`, `MEDIA_DIR`, `MODEL`,
   `DEVICE`, `COMPUTE_TYPE`, `POLL_MS`, `STT_ENGINE`), structured JSON logs, SIGTERM
   shutdown that finishes the in-flight job.
5. `workers/stt/Dockerfile` — `python:3.12-slim`, `ffmpeg` installed, non-root, model
   cache mounted at `/models` (env `HF_HOME=/models`), `CMD python -m stt.main`.
6. `workers/stt/README.md` — how to run it against a local DB, which env vars, and how the
   queue is claimed.
7. Tests (`test/stt/`, pytest): a fake transcriber writes a done row with text; three
   failures end `failed` with an error string; a `pending` row claimed by two workers at
   once is transcribed exactly once (two processes or two connections); a `busy_timeout`
   retry path is exercised. Tests use a temp SQLite file built from
   `db/migrations/001_init.sql`, so run the migration in the fixture.

## Constraints

- Do not modify the Node app, the schema, or `deploy/`.
- No network calls at transcribe time; the model is local.
- One job at a time; the worker must be safe to run twice.
- Do not install into the repo's `node_modules`; use a venv under `workers/stt/.venv`
  (gitignored).

## Acceptance

Paste: `pytest -q` output, and a real run against a temp DB with a generated 2-second
speech file or, if generating speech is impractical, the fake transcriber plus the real
`faster-whisper` model loading once and reporting its model size and load time. State the
measured time per audio second on this CPU (24 cores available). Write
`prompts/reports/w1-stt.md` with the claim SQL, the env table, and the measured throughput.
