"""Single-writer SQLite queue consumer for transcriptions (FR-21, FR-38).

One job at a time; safe to run a second worker because claiming is one atomic
``UPDATE ... WHERE status = 'pending' RETURNING`` (docs/02 §6). The queue
table and its FTS mirror live in the app's database
(``db/migrations/001_init.sql``); this module never touches the schema.

A ``Consumer`` owns one sqlite connection and must be used from a single
thread (the worker's control thread). Concurrency against the app's own
writes is handled by WAL + ``busy_timeout``; ``SQLITE_BUSY`` is additionally
retried here because the claim/complete steps are multi-statement
transactions.
"""

from __future__ import annotations

import logging
import sqlite3
import time
from pathlib import Path
from typing import Callable, TypeVar

from .transcriber import Transcript, Transcriber

log = logging.getLogger("stt.queue")

CLAIM_SQL = """
UPDATE transcriptions
SET status = 'running', started_at = ?
WHERE attachment_id = (
    SELECT attachment_id
    FROM transcriptions
    WHERE status = 'pending'
    ORDER BY attachment_id
    LIMIT 1
)
RETURNING attachment_id
"""

DONE_SQL = """
UPDATE transcriptions
SET status = 'done', text = ?, language = ?, engine = ?, model = ?,
    confidence = ?, finished_at = ?
WHERE attachment_id = ?
"""

# attempts starts at 0; each failure adds 1. `attempts >= 2` is evaluated
# against the pre-increment value, so attempts 0→1 and 1→2 return to pending
# and 2→3 is terminal: exactly three attempts, then failed (FR-21).
FAIL_SQL = """
UPDATE transcriptions
SET attempts = attempts + 1,
    status = CASE WHEN attempts >= 2 THEN 'failed' ELSE 'pending' END,
    error = ?, finished_at = ?
WHERE attachment_id = ?
"""

LOOKUP_SQL = "SELECT storage_key FROM attachments WHERE id = ?"
DELETE_FTS_SQL = "DELETE FROM transcriptions_fts WHERE attachment_id = ?"
INSERT_FTS_SQL = "INSERT INTO transcriptions_fts (text, attachment_id) VALUES (?, ?)"

T = TypeVar("T")


def open_db(path: Path, *, busy_timeout_ms: int = 5000) -> sqlite3.Connection:
    """Open the app's database for queue work: WAL, generous busy timeout."""
    conn = sqlite3.connect(
        str(path),
        timeout=busy_timeout_ms / 1000,
        check_same_thread=False,  # one Consumer per thread, never shared
    )
    conn.execute(f"PRAGMA busy_timeout = {busy_timeout_ms}")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def _retry_on_busy(fn: Callable[[], T], *, tries: int = 6, wait_s: float = 0.25) -> T:
    """Run *fn*; on SQLITE_BUSY sleep and retry instead of failing the job."""
    last: sqlite3.OperationalError | None = None
    for _ in range(tries):
        try:
            return fn()
        except sqlite3.OperationalError as exc:
            if "locked" not in str(exc).lower():
                raise
            last = exc
            time.sleep(wait_s)
    assert last is not None  # loop always ran at least once
    raise last


class Consumer:
    """Claims and processes one transcription at a time (max 3 attempts)."""

    def __init__(
        self,
        db_path: Path | str,
        media_dir: Path | str,
        transcriber: Transcriber,
        *,
        poll_ms: int = 1000,
        busy_timeout_ms: int = 5000,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._db_path = Path(db_path)
        self._media_dir = Path(media_dir)
        self._transcriber = transcriber
        self._poll_s = poll_ms / 1000
        self._clock = clock
        self._conn = open_db(self._db_path, busy_timeout_ms=busy_timeout_ms)

    # -- public ------------------------------------------------------------

    def process_next(self) -> bool:
        """Claim one pending job and finish it.

        Returns True when a job ran, False when the queue was empty.
        Transcribe failures are recorded on the row (and, past three
        attempts, leave it ``failed``); they never raise out of here.
        """
        attachment_id = self._claim()
        if attachment_id is None:
            return False
        storage_key = self._lookup(attachment_id)
        if storage_key is None:
            error = "attachment row missing or deleted"
            log.warning("job.failed", extra={"fields": {"attachment_id": attachment_id, "error": error}})
            self._fail(attachment_id, error)
            return True
        log.info(
            "job.claimed",
            extra={"fields": {"attachment_id": attachment_id, "storage_key": storage_key,
                              "engine": self._transcriber.engine, "model": self._transcriber.model}},
        )
        started = time.monotonic()
        try:
            transcript = self._transcriber.transcribe(self._media_dir / storage_key)
        except Exception as exc:  # record the failure, keep the loop alive
            log.error(
                "job.failed",
                extra={"fields": {"attachment_id": attachment_id, "error": str(exc),
                                  "transcribe_s": round(time.monotonic() - started, 3)}},
            )
            self._fail(attachment_id, str(exc))
            return True
        self._complete(attachment_id, transcript)
        log.info(
            "job.done",
            extra={"fields": {"attachment_id": attachment_id, "language": transcript.language,
                              "duration_ms": transcript.duration_ms,
                              "transcribe_s": round(time.monotonic() - started, 3),
                              "text": transcript.text[:120]}},
        )
        return True

    def run_forever(self, stop: "object") -> None:
        """Poll the queue until *stop* is set; an in-flight job finishes first.

        *stop* is a ``threading.Event``-like object with ``is_set()`` and
        ``wait(seconds)``. Polling sleeps ``poll_ms`` only when the queue is
        empty — never busy-spins.
        """
        log.info("worker.start")
        try:
            while not stop.is_set():
                if self.process_next():
                    continue
                stop.wait(self._poll_s)
        finally:
            self._conn.close()
        log.info("worker.stop")

    # -- internals ---------------------------------------------------------

    def _now_ms(self) -> int:
        return int(self._clock() * 1000)

    def _claim(self) -> int | None:
        """Atomically flip one pending row to running; returns attachment_id."""

        def run() -> int | None:
            with self._conn:  # commit immediately so peers see 'running'
                row = self._conn.execute(CLAIM_SQL, (self._now_ms(),)).fetchone()
            return None if row is None else row[0]

        return _retry_on_busy(run)

    def _lookup(self, attachment_id: int) -> str | None:
        row = self._conn.execute(LOOKUP_SQL, (attachment_id,)).fetchone()
        return None if row is None else row[0]

    def _complete(self, attachment_id: int, transcript: Transcript) -> None:
        """Write the done row and the FTS row in one transaction."""

        def run() -> None:
            with self._conn:
                self._conn.execute(
                    DONE_SQL,
                    (
                        transcript.text,
                        transcript.language,
                        self._transcriber.engine,
                        self._transcriber.model,
                        transcript.confidence,
                        self._now_ms(),
                        attachment_id,
                    ),
                )
                # Never two FTS rows for one attachment: replace, in the same txn.
                self._conn.execute(DELETE_FTS_SQL, (attachment_id,))
                self._conn.execute(INSERT_FTS_SQL, (transcript.text, attachment_id))

        _retry_on_busy(run)

    def _fail(self, attachment_id: int, error: str) -> None:
        def run() -> None:
            with self._conn:
                self._conn.execute(FAIL_SQL, (error, self._now_ms(), attachment_id))

        _retry_on_busy(run)