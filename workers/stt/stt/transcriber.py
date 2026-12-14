"""Transcriber adapter boundary (`D-25`, `docs/02-architecture.md` §6).

The queue consumer talks to a ``Transcriber``, never to faster-whisper
directly, so a hosted engine (e.g. xAI) can be added later without touching
``queue.py`` or the schema. Each implementation reports its own ``engine``
and ``model``; those identifiers are written to the ``transcriptions`` row
with every completed job.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol


@dataclass(frozen=True)
class Transcript:
    """One completed transcription."""

    text: str
    language: str | None
    confidence: float | None  # 0..1: probability the detected language is right
    duration_ms: int


class Transcriber(Protocol):
    """Anything that turns an audio file into a ``Transcript``."""

    engine: str
    model: str

    def transcribe(self, path: Path) -> Transcript: ...


class LocalWhisper:
    """faster-whisper on this machine; no network at transcribe time (D-25)."""

    engine = "faster-whisper"

    def __init__(
        self,
        model: str = "small",
        device: str = "cpu",
        compute_type: str = "int8",
        beam_size: int = 1,
    ) -> None:
        self.model = model
        self.device = device
        self.compute_type = compute_type
        self.beam_size = beam_size
        # Imported lazily so tests and tooling never need faster-whisper
        # installed unless they actually construct a LocalWhisper.
        from faster_whisper import WhisperModel

        self._model = WhisperModel(model, device=device, compute_type=compute_type)

    def transcribe(self, path: Path) -> Transcript:
        segments, info = self._model.transcribe(
            str(path), beam_size=self.beam_size, language=None  # language auto-detect
        )
        parts: list[str] = []
        last_end = 0.0
        for segment in segments:
            text = segment.text.strip()
            if text:
                parts.append(text)
            last_end = segment.end
        duration = getattr(info, "duration", None) or last_end
        return Transcript(
            text=" ".join(parts),
            language=info.language or None,
            confidence=(
                float(info.language_probability)
                if info.language_probability is not None
                else None
            ),
            duration_ms=round(duration * 1000),
        )


class HostedStub:
    """Placeholder for a hosted engine (D-25).

    Shape of the future implementation: a client that POSTs the normalized
    audio to the provider (e.g. xAI) with `{language: null}` and maps the
    reply `{text, language, confidence, duration_ms}` onto ``Transcript``,
    setting ``engine``/``model`` to the provider's identifiers so the
    ``transcriptions`` row stays truthful.

    Selecting ``STT_ENGINE`` other than ``local`` today makes every job fail
    with ``NotImplementedError`` — configure ``STT_ENGINE=local``.
    """

    engine = "hosted"
    model = "hosted-stub"

    def __init__(self, engine_name: str) -> None:
        self.engine = engine_name

    def transcribe(self, path: Path) -> Transcript:
        raise NotImplementedError(
            "hosted STT engine is not implemented yet (D-25); "
            f"audio file {path} was left unclaimed by design"
        )