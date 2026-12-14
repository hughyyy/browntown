# W1-E — STT worker: faster-whisper queue consumer

## Landed (owned paths only)
- `workers/stt/pyproject.toml`, `requirements.lock` (27 exact `==` pins, Python 3.12 — generated with `uv pip freeze` in the venv at `workers/stt/.venv`)
- `workers/stt/stt/{__init__,transcriber,queue,main}.py`
- `workers/stt/Dockerfile` (python:3.12-slim, ffmpeg + ca-certificates, non-root `stt` uid 1000, `HF_HOME=/models` mount, `CMD python -m stt.main`), `.dockerignore`, `.gitignore` (`.venv/`, `.models/`)
- `workers/stt/README.md` (queue contract, env table, local + Docker run)
- `test/stt/{conftest,test_queue,test_transcriber}.py` — 6 tests

## Behavior
- Claim (exact SQL, atomic `UPDATE…RETURNING`, safe with a second worker):
```sql
UPDATE transcriptions
SET status = 'running', started_at = ?
WHERE attachment_id = (
    SELECT attachment_id FROM transcriptions
    WHERE status = 'pending' ORDER BY attachment_id LIMIT 1
)
RETURNING attachment_id;
```
- Done: one transaction — row set `status='done', text, language, engine='faster-whisper', model, confidence, finished_at`, plus FTS `DELETE` previous + `INSERT INTO transcriptions_fts(text, attachment_id)` for that attachment.
- Failure: `attempts+1`, `error` recorded; `attempts≥2` → terminal `failed`, else back to `pending` (exactly 3 attempts, FR-21/38).
- DB opened `busy_timeout=5000` + WAL; `SQLITE_BUSY` retried (6×, 250 ms); sleeps `POLL_MS` (default 1000) when the queue is empty; SIGTERM finishes the in-flight job then exits. Audio = `MEDIA_DIR/<attachments.storage_key>` (the app's normalized Opus, §6); decoded via PyAV, no network at transcribe time.
- `Transcriber(Protocol)` with `LocalWhisper(model="small", device="cpu", compute_type="int8", beam_size=1)` and `HostedStub` raising `NotImplementedError` with the D-25 shape documented; `STT_ENGINE` selects them. `main.py`: env config, JSON logs to stdout.

## Env table
| Var | Default |
|---|---|
| `DATABASE_PATH` | required |
| `MEDIA_DIR` | required |
| `MODEL` | `small` |
| `DEVICE` | `cpu` |
| `COMPUTE_TYPE` | `int8` |
| `POLL_MS` | `1000` |
| `STT_ENGINE` | `local` (else HostedStub) |
| `HF_HOME` | `/models` in image; `.models` locally |

## Acceptance
- `pytest -q` → `6 passed in 0.79s` (vm: temp SQLite from `db/migrations/001_init.sql`, fake transcriber).
- Real run: 2.0 s speech slice (ffmpeg-trimmed HF sample), `python -m stt.main` against a temp DB → row:
  `done | "He hoped there would be stew for" | en | faster-whisper | small | 0.984 | attempts 0`; FTS row `1|He hoped…` present; SIGTERM clean (`worker.stop`).
- Throughput on this CPU (24 cores, int8 small): **5.235 s wall per 2.0 s audio = 2.6 s per audio second** on the first job of a cold process (includes ctranslate2 warmup; warm jobs are faster). Model load 4.43 s cached (42.7 s including one-time 464 MB download; cache `workers/stt/.models`).

## Downstream must know
- `av==14.2.0` is pinned deliberately: faster-whisper 1.2.1 calls `av.open(…, metadata_errors=…)`, removed in PyAV ≥15 — unpinned, every job fails at decode (`metadata_errors` TypeError, observed).
- No crashed-`running` reaper: a killed mid-job row stays `running` until CHAT-SERVER's FR-38 retry re-enqueues it.
- Worker uid 1000 matches the app image's `node` user so the shared `data/` volume stays writable.
- ffmpeg is installed in the image per §6 but the worker code does no transcode — MEDIA owns the webm→ogg step; worker reads whatever MEDIA stores under `storage_key`.
- Tests need neither HF nor faster-whisper (adapter boundary); venv install/`pytest` only.

## Warm throughput on 4 threads

Measured 2026-12-14, this workstation (24 cores; ctranslate2 pinned `cpu_threads=4` to
approximate the `g6-dedicated-4` deploy target), int8, beam 1, one warmup call then 3
iterations, wall per call = decode + VAD + inference (the worker's full transcribe path).

| model | clip | mean wall s | wall s per audio s | peak RSS MB |
|---|---|---|---|---|
| `small` | 2.00 s | 5.233 | 2.616 | 944 |
| `small` | 10.00 s | 5.614 | 0.561 | 1238 |
| `base` | 2.00 s | 1.502 | 0.751 | 818 |
| `base` | 10.00 s | 1.673 | 0.167 | 641 |

Raw per-iteration walls (s): small 2 s `[5.549, 5.142, 5.007]`; small 10 s
`[5.519, 5.477, 5.846]`; base 2 s `[1.597, 1.583, 1.325]`; base 10 s `[1.731, 1.679, 1.609]`.

The ~5 s small-model floor at 2 s is one 30 s whisper window's decode — per-call fixed
cost, barely moves from 2 s to 10 s of audio and matched the earlier 24-thread cold run.
**Recommendation: `small` stays viable on the Linode** — a 30 s note spans one to two
windows, i.e. roughly 6–12 s wall (0.56 s per audio s amortized), well under a minute;
keep `small` as the default (D-25) and fall back to `base` (≈3.4× faster per call) only
if the queue ever backs up.