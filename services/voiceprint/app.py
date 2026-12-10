"""Ravenote Voiceprint Service.

A small HTTP service that turns a short WAV clip into a speaker embedding with
SpeechBrain's ECAPA-TDNN model (192 dimensions, trained on VoxCeleb). Ravenote's
server compares these embeddings by cosine similarity to recognise enrolled
speakers in live meetings. Audio is processed in memory and never stored.

    POST /embed   body: WAV (any rate, mono or stereo)  -> {"embedding": [...], "dims": 192}
    GET  /health                                         -> {"model": "...", "dims": 192}

Set CORVO_VOICEPRINT_TOKEN to require "Authorization: Bearer <token>".
"""

from __future__ import annotations

import io
import os
import threading

import numpy as np
import soundfile as sf
import torch
import torchaudio
from fastapi import FastAPI, Header, HTTPException, Request

MODEL_SOURCE = os.environ.get("CORVO_VOICEPRINT_MODEL", "speechbrain/spkrec-ecapa-voxceleb")
TOKEN = os.environ.get("CORVO_VOICEPRINT_TOKEN", "")
MIN_SECONDS = float(os.environ.get("CORVO_VOICEPRINT_MIN_SECONDS", "1.0"))
MAX_BYTES = 30 * 1024 * 1024
SAMPLE_RATE = 16000

app = FastAPI(title="Ravenote Voiceprint Service")
_model = None
_lock = threading.Lock()


def model():
    global _model
    with _lock:
        if _model is None:
            try:
                from speechbrain.inference.speaker import EncoderClassifier
            except ImportError:  # speechbrain < 1.0
                from speechbrain.pretrained import EncoderClassifier  # type: ignore
            device = "cuda" if torch.cuda.is_available() else "cpu"
            _model = EncoderClassifier.from_hparams(
                source=MODEL_SOURCE,
                savedir=os.environ.get("CORVO_VOICEPRINT_CACHE", "pretrained_models/ecapa"),
                run_opts={"device": device},
            )
        return _model


def check_auth(authorization: str | None) -> None:
    if TOKEN and authorization != f"Bearer {TOKEN}":
        raise HTTPException(status_code=401, detail="unauthorized")


def load_wav(data: bytes) -> torch.Tensor:
    try:
        audio, rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"unreadable audio: {exc}") from exc
    wav = torch.from_numpy(np.ascontiguousarray(audio.mean(axis=1)))
    if rate != SAMPLE_RATE:
        wav = torchaudio.functional.resample(wav, rate, SAMPLE_RATE)
    if wav.numel() < MIN_SECONDS * SAMPLE_RATE:
        raise HTTPException(status_code=422, detail=f"need at least {MIN_SECONDS:.1f}s of audio")
    return wav


@app.get("/health")
def health(authorization: str | None = Header(default=None)):
    check_auth(authorization)
    return {"model": MODEL_SOURCE, "dims": 192}


@app.post("/embed")
async def embed(request: Request, authorization: str | None = Header(default=None)):
    check_auth(authorization)
    data = await request.body()
    if not data:
        raise HTTPException(status_code=400, detail="empty body")
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="audio too large")
    wav = load_wav(data)
    with torch.no_grad():
        emb = model().encode_batch(wav.unsqueeze(0)).squeeze().cpu().numpy().astype(float)
    norm = float(np.linalg.norm(emb)) or 1.0
    vec = (emb / norm).tolist()
    return {"embedding": vec, "dims": len(vec)}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", "8790")))
