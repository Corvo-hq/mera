"""Mera Voiceprint Service.

A small HTTP service that turns a short WAV clip into a speaker embedding with
SpeechBrain's ECAPA-TDNN model (192 dimensions, trained on VoxCeleb). Mera's
server compares these embeddings by cosine similarity to recognise enrolled
speakers in live meetings. Audio is processed in memory and never stored.

    POST /embed     body: WAV (any rate, mono or stereo)  -> {"embedding": [...], "dims": 192}
    POST /diarize   body: WAV of a whole meeting          -> {"turns": [{"start", "end", "speaker"}]}
    GET  /health                                           -> {"model": "...", "dims": 192, "diarize": true|false}

/diarize runs NVIDIA Sortformer (up to 4 speakers) offline over the full recording. It needs
NeMo (installed by services/speech-local); without it /health reports "diarize": false.

Set MERA_VOICEPRINT_TOKEN to require "Authorization: Bearer <token>".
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

MODEL_SOURCE = os.environ.get("MERA_VOICEPRINT_MODEL", "speechbrain/spkrec-ecapa-voxceleb")
TOKEN = os.environ.get("MERA_VOICEPRINT_TOKEN", "")
MIN_SECONDS = float(os.environ.get("MERA_VOICEPRINT_MIN_SECONDS", "1.0"))
MAX_BYTES = 30 * 1024 * 1024
MAX_MEETING_BYTES = 1024 * 1024 * 1024  # ~9 h of 16 kHz PCM16
DIARIZE_MODEL = os.environ.get("MERA_DIARIZE_MODEL", "nvidia/diar_streaming_sortformer_4spk-v2")
SAMPLE_RATE = 16000

app = FastAPI(title="Mera Voiceprint Service")
_model = None
_lock = threading.Lock()
_diar = None
_diar_lock = threading.Lock()


def diarize_available() -> bool:
    try:
        import nemo.collections.asr  # noqa: F401
    except Exception:  # noqa: BLE001
        return False
    return True


def diarizer():
    global _diar
    with _diar_lock:
        if _diar is None:
            from nemo.collections.asr.models import SortformerEncLabelModel

            device = "cuda" if torch.cuda.is_available() else "cpu"
            m = SortformerEncLabelModel.from_pretrained(DIARIZE_MODEL, map_location=device)
            m.eval()
            # Streaming settings from the model card: keeps memory flat on long recordings.
            sm = m.sortformer_modules
            sm.chunk_len, sm.chunk_right_context, sm.fifo_len = 124, 1, 124
            sm.spkcache_update_period, sm.spkcache_len = 124, 188
            sm._check_streaming_parameters()
            _diar = m
        return _diar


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
                savedir=os.environ.get("MERA_VOICEPRINT_CACHE", "pretrained_models/ecapa"),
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
    return {"model": MODEL_SOURCE, "dims": 192, "diarize": diarize_available()}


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


@app.post("/diarize")
async def diarize(request: Request, authorization: str | None = Header(default=None)):
    check_auth(authorization)
    data = await request.body()
    if not data:
        raise HTTPException(status_code=400, detail="empty body")
    if len(data) > MAX_MEETING_BYTES:
        raise HTTPException(status_code=413, detail="audio too large")
    if not diarize_available():
        raise HTTPException(status_code=501, detail="diarization needs NeMo (services/speech-local)")
    import tempfile

    wav = load_wav(data)
    with tempfile.NamedTemporaryFile(suffix=".wav") as f:  # NeMo reads from a path; removed on close
        sf.write(f.name, wav.numpy(), SAMPLE_RATE, subtype="PCM_16")
        m = diarizer()
        with _diar_lock, torch.no_grad():
            out = m.diarize(audio=[f.name], batch_size=1, verbose=False)
    turns = []
    for line in out[0]:
        start, end, spk = line.split()
        turns.append({"start": float(start), "end": float(end), "speaker": spk})
    turns.sort(key=lambda t: t["start"])
    return {"turns": turns, "model": DIARIZE_MODEL}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", "8790")))
