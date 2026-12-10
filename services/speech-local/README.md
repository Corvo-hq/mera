# Mera local speech (this computer)

Runs speech recognition, speaker separation and voiceprints on your own machine, so
meetings need no cloud speech key and audio never leaves the computer.

| Piece | What | Port |
| --- | --- | --- |
| `mera-speech` | [WhisperLiveKit](https://github.com/QuentinFuxa/WhisperLiveKit): streaming ASR + Sortformer speaker diarization | `ws://127.0.0.1:8000` |
| `mera-voiceprint` | `services/voiceprint` (SpeechBrain ECAPA-TDNN embeddings) | `http://127.0.0.1:8790` |

Default ASR is Whisper **large-v3-turbo** (SimulStreaming); FunASR **SenseVoiceSmall** is the lighter Mandarin option.
Switch in `speech.env` (see `speech.env.example`).
Mera converts Simplified output to Traditional (OpenCC `s2twp`) on the server.

## Install (once)

```bash
cd services/speech-local
uv sync              # Python 3.12 venv with CUDA PyTorch, WhisperLiveKit, FunASR, NeMo, SpeechBrain
```

An NVIDIA GPU is used when the driver works (`nvidia-smi`); otherwise everything runs on CPU, slower.

## Run as services (start on boot)

```bash
ln -sf "$PWD/../../deploy/mera-speech.service" ~/.config/systemd/user/   # paths assume ~/mera; edit if elsewhere
ln -sf "$PWD/../../deploy/mera-voiceprint.service" ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now mera-speech mera-voiceprint
```

Or run by hand: `./run.sh`.

## Connect Mera

Settings → Providers (BYOK):

- Speech recognition → **Local (this computer)**. URL defaults to `ws://127.0.0.1:8000`.
- Voiceprint → **Mera Voiceprint Service**, URL `http://127.0.0.1:8790`.

Press **Test connection** on each. Soniox and the other cloud providers stay selectable.

## Measured on this project's dev PC (RTX 3060 Ti 8 GB)

45 s simulated meeting, three speakers, mixed Mandarin/English, streamed in real time:

| | Whisper large-v3-turbo | SenseVoiceSmall |
| --- | --- | --- |
| Character error rate (no punctuation) | ~2.7 % | much higher, choppy fragments |
| First text | ~0.9 s | ~0.3 s |
| Final line lag | ~1.5 s | ~1.3 s |
| Speakers (Sortformer) | 3 of 3 correct; a word can land on the wrong side of a turn | 3 of 3 correct |

Known quirk: the last word or two of a stream can be dropped when it ends right after speech.
