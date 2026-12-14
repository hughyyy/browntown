"""Transcriber adapter boundary tests (D-25)."""

from __future__ import annotations

from pathlib import Path

import pytest

from stt.transcriber import HostedStub, Transcript


def test_transcript_carries_the_adapter_result() -> None:
    t = Transcript(text="hello world", language="en", confidence=0.93, duration_ms=2100)
    assert t.text == "hello world"
    assert t.language == "en"
    assert t.confidence == pytest.approx(0.93)
    assert t.duration_ms == 2100


def test_hosted_stub_documents_its_shape_and_raises() -> None:
    stub = HostedStub("xai")
    assert stub.engine == "xai"
    assert stub.model == "hosted-stub"
    with pytest.raises(NotImplementedError) as err:
        stub.transcribe(Path("notes.ogg"))
    assert "D-25" in str(err.value)