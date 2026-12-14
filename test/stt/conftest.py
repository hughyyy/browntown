"""Pytest fixtures for the STT worker.

Every test runs against a real SQLite file built by replaying
``db/migrations/001_init.sql`` — the schema the worker shares with the app.
"""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATION = REPO_ROOT / "db" / "migrations" / "001_init.sql"

# The worker package lives in workers/stt (not on the default sys.path when
# pytest runs from the repo root). Make `import stt` resolve for conftest and
# every test module in this directory.
_PKG = REPO_ROOT / "workers" / "stt"
if str(_PKG) not in sys.path:
    sys.path.insert(0, str(_PKG))

from stt.transcriber import Transcript

NOW_MS = 1_700_000_000_000


@pytest.fixture()
def db_path(tmp_path: Path) -> Path:
    """A temp SQLite file with the 001_init.sql schema applied and WAL on."""
    path = tmp_path / "browntown.db"
    conn = sqlite3.connect(path)
    try:
        conn.executescript(MIGRATION.read_text(encoding="utf-8"))
        conn.execute("PRAGMA journal_mode = WAL")
        conn.commit()
    finally:
        conn.close()
    return path


@pytest.fixture()
def media_dir(tmp_path: Path) -> Path:
    d = tmp_path / "media"
    d.mkdir()
    return d


def seed_job(db_path: Path, storage_key: str = "notes/voice-1.ogg") -> int:
    """Insert a user, conversation, message, voice attachment and pending job."""
    conn = sqlite3.connect(db_path)
    try:
        with conn:
            conn.execute(
                "INSERT INTO users (handle, display_name, password_hash, created_at) "
                "VALUES ('ada', 'Ada', 'x', ?)",
                (NOW_MS,),
            )
            user_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
            conn.execute(
                "INSERT INTO conversations (kind, created_by, created_at) VALUES ('group', ?, ?)",
                (user_id, NOW_MS),
            )
            conv_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
            conn.execute(
                "INSERT INTO conversation_members (conversation_id, user_id, joined_at) "
                "VALUES (?, ?, ?)",
                (conv_id, user_id, NOW_MS),
            )
            conn.execute(
                "INSERT INTO messages (conversation_id, author_id, created_at) VALUES (?, ?, ?)",
                (conv_id, user_id, NOW_MS),
            )
            message_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
            conn.execute(
                "INSERT INTO attachments (message_id, uploaded_by, kind, storage_key, mime, "
                "bytes, duration_ms, created_at) VALUES (?, ?, 'voice', ?, 'audio/ogg', 4096, "
                "2100, ?)",
                (message_id, user_id, storage_key, NOW_MS),
            )
            attachment_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
            conn.execute(
                "INSERT INTO transcriptions (attachment_id, status) VALUES (?, 'pending')",
                (attachment_id,),
            )
    finally:
        conn.close()
    return attachment_id


def transcription(db_path: Path, attachment_id: int) -> dict | None:
    conn = sqlite3.connect(db_path)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT * FROM transcriptions WHERE attachment_id = ?", (attachment_id,)
        ).fetchone()
        return None if row is None else dict(row)
    finally:
        conn.close()


def fts_rows(db_path: Path) -> list[tuple[int, str]]:
    conn = sqlite3.connect(db_path)
    try:
        return conn.execute(
            "SELECT attachment_id, text FROM transcriptions_fts ORDER BY attachment_id"
        ).fetchall()
    finally:
        conn.close()


class FakeTranscriber:
    """Deterministic stand-in: records calls; blocks or fails on command."""

    engine = "faster-whisper"
    model = "fake-small"

    def __init__(
        self,
        transcript: Transcript | None = None,
        error: str | None = None,
        gate: "object | None" = None,
    ) -> None:
        self.calls: list[Path] = []
        self._transcript = transcript or Transcript("hello world", "en", 0.93, 2100)
        self._error = error
        self._gate = gate  # threading.Event: block inside transcribe until set

    def transcribe(self, path: Path) -> Transcript:
        self.calls.append(path)
        if self._gate is not None:
            self._gate.wait()
        if self._error is not None:
            raise RuntimeError(self._error)
        return self._transcript