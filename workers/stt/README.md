# browntown-stt — transcription queue consumer

A separate container that consumes the `transcriptions` queue (FR-21, FR-38).
Claims one job at a time, transcribes the stored audio with local
faster-whisper (`small`, int8 — D-25), and writes the transcript plus its FTS
row into the app's SQLite database. The Node app is never touched.

## Queue contract (how a job is claimed)

Every step is a SQL transaction against the app's database
(`db/migrations/001_init.sql`).

1. **Claim** — one atomic statement; a second worker sees `running`, not
   `pending`, so running two containers is safe:

   ```sql
   UPDATE transcriptions
   SET status = 'running', started_at = ?
   WHERE attachment_id = (
       SELECT attachment_id FROM transcriptions
       WHERE status = 'pending' ORDER BY attachment_id LIMIT 1
   )
   RETURNING attachment_id;
   ```

2. **Audio** — the worker reads `<MEDIA_DIR>/<attachments.storage_key>` (the
   normalized Opus file produced by the app's media pipeline, docs/02 §6).
   faster-whisper decodes it via PyAV; no network at transcribe time.

3. **Done** — one transaction: the `transcriptions` row becomes
   `status='done'` with `text, language, engine='faster-whisper', model,
   confidence, finished_at`, and the text is written to `transcriptions_fts`
   (`text, attachment_id`), deleting any previous FTS row for that attachment
   first — search unions that index with `messages_fts`.

4. **Failure** — `attempts` is incremented and `error` recorded. After the
   third attempt the row is terminal `status='failed'` (re-enqueued by the
   admin retry endpoint, FR-38); the first two failures return it to
   `pending`. `SQLITE_BUSY` is retried with backoff instead of failing.

## Environment

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `DATABASE_PATH` | yes | — | path of the app's SQLite file (`data/browntown.db`) |
| `MEDIA_DIR` | yes | — | directory holding attachment files (`data/media`) |
| `MODEL` | no | `small` | faster-whisper model id (downloads once into the cache) |
| `DEVICE` | no | `cpu` | inference device |
| `COMPUTE_TYPE` | no | `int8` | quantization (`int8` shrinks the small model ~4×) |
| `POLL_MS` | no | `1000` | sleep between polls when the queue is empty |
| `STT_ENGINE` | no | `local` | `local` = faster-whisper; anything else = hosted stub (raises) |
| `HF_HOME` | no | — | model cache dir (`/models` in the image; `.models` locally) |

The worker opens the database with `busy_timeout=5000` and `journal_mode=WAL`
— the same WAL file the app writes, so both processes can be live. One job at
a time; the loop sleeps `POLL_MS` when the queue is empty and never
busy-spins. SIGTERM finishes the in-flight job, then exits.

## Run against a local DB

```sh
cd workers/stt
uv venv --python 3.12 .venv
uv pip install --python .venv -r requirements.lock

export DATABASE_PATH=/path/to/browntown.db \
       MEDIA_DIR=/path/to/data/media \
       HF_HOME=$PWD/.models
.venv/bin/python -m stt.main
```

## Run in Docker

```sh
docker build -t browntown-stt workers/stt
docker run --rm \
  -v /opt/browntown/data/browntown.db:/data/browntown.db \
  -v /opt/browntown/data/media:/data/media \
  -v /opt/browntown/models:/models \
  -e DATABASE_PATH=/data/browntown.db \
  -e MEDIA_DIR=/data/media \
  browntown-stt
```

The image runs as uid 1000 (`stt`) — the app container's `node` user is also
uid 1000, so the shared `data/` volume stays writable by both. `/models` must
be writable by uid 1000 for the first (and any upgrade) model download.

## Deploy

`deploy/compose.yaml` runs this as the `stt` service (`browntown-stt:${GIT_SHA}`,
built from this directory): no `suite-edge` network — only the shared `./data`
volume at `/data` (`DATABASE_PATH=/data/browntown.db`, `MEDIA_DIR=/data/media`);
`depends_on: app` healthy; `restart: unless-stopped`; JSON logs capped at
10 MB × 3; healthcheck is an import check (`python -c "import faster_whisper"`),
a liveness probe — the model loads lazily in the main process. `MODEL`, `DEVICE`,
`COMPUTE_TYPE`, `POLL_MS` are overridable from `.env` (see `.env.example`); the
other variables are set literally.

The model cache is `HF_HOME=/models` **inside** the container and not yet
persisted: every fresh container re-downloads ~464 MB (small int8) from Hugging
Face on first start. Mount a volume at `/models` (owned by uid 1000) to keep the
cache across deploys.

## Tests

From the repo root, with the venv's pytest:

```sh
cd /mnt/vmshare/04-web-ui/browntown
workers/stt/.venv/bin/python -m pytest -q
```

Tests build a temp SQLite file from `db/migrations/001_init.sql`, use a fake
transcriber, and cover: done-row + FTS write, three-failure policy, two
workers claiming one job, and the `SQLITE_BUSY` retry path.