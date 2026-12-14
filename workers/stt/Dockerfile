# syntax=docker/dockerfile:1
# BrownTown STT worker: consumes the `transcriptions` queue (D-25, FR-21).
# Build from this directory: `docker build -t browntown-stt workers/stt`.
FROM python:3.12-slim

# ffmpeg decodes/normalizes audio for the pipeline (docs/02 §6); ca-certificates
# for the one-time model download from Hugging Face.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV HF_HOME=/models \
    PYTHONUNBUFFERED=1
WORKDIR /srv/stt

COPY requirements.lock ./
RUN pip install --no-cache-dir -r requirements.lock

COPY stt ./stt

# Runs as uid 1000, the same uid as the app container's `node` user, so the
# shared SQLite file in the data volume stays writable. /models is the model
# cache mount; owned by the worker so the first download can write it.
RUN useradd --create-home --uid 1000 stt \
    && mkdir -p /models && chown stt:stt /models

USER stt

CMD ["python", "-m", "stt.main"]