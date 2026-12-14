"""STT worker entrypoint (FR-21, FR-38).

Reads configuration from the environment, wires a ``Transcriber`` into the
queue ``Consumer`` and runs until SIGTERM/SIGINT. Logs structured JSON to
stdout; SIGTERM lets the in-flight job finish before exiting.
"""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from .queue import Consumer
from .transcriber import HostedStub, LocalWhisper

log = logging.getLogger("stt.main")

# Environment variables and defaults — mirror of `workers/stt/README.md`.
ENV_DEFAULTS = {
    "MODEL": "small",
    "DEVICE": "cpu",
    "COMPUTE_TYPE": "int8",
    "POLL_MS": "1000",
    "STT_ENGINE": "local",
}
REQUIRED_ENV = ("DATABASE_PATH", "MEDIA_DIR")


class JsonFormatter(logging.Formatter):
    """One JSON object per log record: ts, level, event + structured fields."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "ts": datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(),
            "level": record.levelname,
            "event": record.getMessage(),
            "logger": record.name,
        }
        fields = getattr(record, "fields", None)
        if isinstance(fields, dict):
            payload.update(fields)
        return json.dumps(payload, default=str)


def setup_logging() -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(logging.INFO)


@dataclass(frozen=True)
class Config:
    database_path: Path
    media_dir: Path
    model: str
    device: str
    compute_type: str
    poll_ms: int
    engine: str


def load_config() -> Config:
    missing = [name for name in REQUIRED_ENV if not os.environ.get(name)]
    if missing:
        raise ValueError(f"missing required environment variable(s): {', '.join(missing)}")
    return Config(
        database_path=Path(os.environ["DATABASE_PATH"]),
        media_dir=Path(os.environ["MEDIA_DIR"]),
        model=os.environ.get("MODEL", ENV_DEFAULTS["MODEL"]),
        device=os.environ.get("DEVICE", ENV_DEFAULTS["DEVICE"]),
        compute_type=os.environ.get("COMPUTE_TYPE", ENV_DEFAULTS["COMPUTE_TYPE"]),
        poll_ms=int(os.environ.get("POLL_MS", ENV_DEFAULTS["POLL_MS"])),
        engine=os.environ.get("STT_ENGINE", ENV_DEFAULTS["STT_ENGINE"]),
    )


def build_transcriber(cfg: Config) -> LocalWhisper | HostedStub:
    if cfg.engine == "local":
        return LocalWhisper(model=cfg.model, device=cfg.device, compute_type=cfg.compute_type)
    return HostedStub(cfg.engine)


def main() -> int:
    setup_logging()
    cfg = load_config()
    log.info(
        "config",
        extra={"fields": {"engine": cfg.engine, "model": cfg.model, "device": cfg.device,
                          "compute_type": cfg.compute_type, "poll_ms": cfg.poll_ms,
                          "database_path": str(cfg.database_path), "media_dir": str(cfg.media_dir)}},
    )

    loaded_at = time.monotonic()
    transcriber = build_transcriber(cfg)
    log.info(
        "transcriber.loaded",
        extra={"fields": {"engine": transcriber.engine, "model": transcriber.model,
                          "load_s": round(time.monotonic() - loaded_at, 3)}},
    )

    consumer = Consumer(cfg.database_path, cfg.media_dir, transcriber, poll_ms=cfg.poll_ms)
    stop = threading.Event()

    def _signal(signum: int, _frame: object) -> None:
        log.info("signal.received", extra={"fields": {"signal": signum}})
        stop.set()

    signal.signal(signal.SIGTERM, _signal)
    signal.signal(signal.SIGINT, _signal)
    consumer.run_forever(stop)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # config/startup errors: JSON on stdout, exit 1
        logging.getLogger("stt.main").critical("fatal", extra={"fields": {"error": str(exc)}})
        sys.exit(1)