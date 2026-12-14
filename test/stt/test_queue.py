"""Queue consumer tests: claim, done + FTS write, failure policy, races."""

from __future__ import annotations

import sqlite3
import threading
import time
from pathlib import Path

import pytest

from stt.queue import Consumer

from conftest import FakeTranscriber, fts_rows, seed_job, transcription


def test_done_writes_row_and_fts(db_path: Path, media_dir: Path) -> None:
    attachment_id = seed_job(db_path)
    consumer = Consumer(db_path, media_dir, FakeTranscriber())

    assert consumer.process_next() is True
    # Queue is now empty.
    assert consumer.process_next() is False

    row = transcription(db_path, attachment_id)
    assert row is not None
    assert row["status"] == "done"
    assert row["text"] == "hello world"
    assert row["language"] == "en"
    assert row["engine"] == "faster-whisper"
    assert row["model"] == "fake-small"
    assert row["confidence"] == pytest.approx(0.93)
    assert row["attempts"] == 0
    assert row["started_at"] is not None
    assert row["finished_at"] is not None
    # The FTS mirror gets exactly one row for this attachment (search unions
    # transcriptions_fts with messages_fts).
    assert fts_rows(db_path) == [(attachment_id, "hello world")]


def test_three_failures_end_failed(db_path: Path, media_dir: Path) -> None:
    attachment_id = seed_job(db_path)
    consumer = Consumer(db_path, media_dir, FakeTranscriber(error="boom"))

    assert consumer.process_next() is True
    assert transcription(db_path, attachment_id)["attempts"] == 1
    assert transcription(db_path, attachment_id)["status"] == "pending"  # retryable

    assert consumer.process_next() is True
    assert transcription(db_path, attachment_id)["attempts"] == 2
    assert transcription(db_path, attachment_id)["status"] == "pending"

    assert consumer.process_next() is True
    row = transcription(db_path, attachment_id)
    assert row["status"] == "failed"  # terminal after exactly three attempts
    assert row["attempts"] == 3
    assert row["error"] == "boom"

    # Nothing left to claim.
    assert consumer.process_next() is False
    assert fts_rows(db_path) == []


def test_two_workers_claim_exactly_once(db_path: Path, media_dir: Path) -> None:
    """A pending job claimed by two workers is transcribed exactly once."""
    attachment_id = seed_job(db_path)
    gate = threading.Event()
    first_fake = FakeTranscriber(gate=gate)
    second_fake = FakeTranscriber()
    first = Consumer(db_path, media_dir, first_fake)
    second = Consumer(db_path, media_dir, second_fake)

    first_result: dict[str, bool | None] = {"worked": None}

    def run_first() -> None:
        first_result["worked"] = first.process_next()

    thread = threading.Thread(target=run_first)
    thread.start()
    # Wait until the first worker has claimed and is stuck inside transcribe.
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        row = transcription(db_path, attachment_id)
        if row is not None and row["status"] == "running":
            break
        time.sleep(0.005)
    else:
        pytest.fail("first worker never claimed the job")

    # The second worker claims nothing: the row is already 'running'.
    assert second.process_next() is False
    assert second_fake.calls == []

    gate.set()
    thread.join(timeout=10)
    assert not thread.is_alive()
    assert first_result["worked"] is True

    row = transcription(db_path, attachment_id)
    assert row["status"] == "done"
    assert row["text"] == "hello world"
    assert len(first_fake.calls) == 1  # transcribed once, not twice
    assert len(second_fake.calls) == 0
    assert fts_rows(db_path) == [(attachment_id, "hello world")]


def test_busy_timeout_retry_path(db_path: Path, media_dir: Path) -> None:
    """A held write lock produces SQLITE_BUSY; the consumer retries and wins."""
    attachment_id = seed_job(db_path)
    blocker = sqlite3.connect(db_path, isolation_level=None)
    blocker.execute("BEGIN IMMEDIATE")
    try:
        blocker.execute("UPDATE transcriptions SET error = error WHERE 1 = 0")
    except sqlite3.OperationalError:
        pytest.fail("could not acquire the write lock for the test")

    consumer = Consumer(db_path, media_dir, FakeTranscriber(), busy_timeout_ms=50)
    result: dict[str, bool | None] = {"worked": None}

    def run() -> None:
        result["worked"] = consumer.process_next()

    thread = threading.Thread(target=run)
    thread.start()
    # Give the claim a couple of SQLITE_BUSY failures (50 ms timeout, retries
    # every 250 ms), then release the lock.
    time.sleep(0.35)
    blocker.rollback()
    thread.join(timeout=10)
    assert not thread.is_alive()

    assert result["worked"] is True
    row = transcription(db_path, attachment_id)
    assert row["status"] == "done"
    assert row["text"] == "hello world"