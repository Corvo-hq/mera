# Mera Voiceprint Service

Self-hosted speaker embeddings for Mera's live speaker recognition. It wraps
SpeechBrain's ECAPA-TDNN (`speechbrain/spkrec-ecapa-voxceleb`, 192-d). Audio is
processed in memory; nothing is written to disk except the downloaded model.

## Run

```bash
cd services/voiceprint
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python app.py            # listens on 127.0.0.1:8790
```

The first request downloads the model (~80 MB) into `pretrained_models/`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` / `HOST` | `8790` / `127.0.0.1` | Listen address |
| `MERA_VOICEPRINT_TOKEN` | empty | When set, requests need `Authorization: Bearer <token>` |
| `MERA_VOICEPRINT_MODEL` | `speechbrain/spkrec-ecapa-voxceleb` | Any SpeechBrain speaker encoder |
| `MERA_VOICEPRINT_MIN_SECONDS` | `1.0` | Shortest clip accepted |

## Connect Mera

Settings → Providers (BYOK) → Voiceprint → **Mera Voiceprint Service**: set the
URL (for example `http://localhost:8790`) and the token if you set one, then
press **Test connection**. Members must re-record their voiceprint after you
switch embedders, because embeddings from different models are not comparable.

## API

- `GET /health` → `{"model": "...", "dims": 192}`
- `POST /embed` with a WAV body (any sample rate; downmixed and resampled to
  16 kHz mono) → `{"embedding": [192 floats, L2-normalised], "dims": 192}`
