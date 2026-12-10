#!/usr/bin/env bash
# Start the local streaming speech server (WhisperLiveKit) for Mera on 127.0.0.1:8000.
set -euo pipefail
cd "$(dirname "$0")"
[ -f speech.env ] && set -a && . ./speech.env && set +a
[ -f speech.env ] || { set -a; . ./speech.env.example; set +a; }
exec .venv/bin/wlk --host 127.0.0.1 --port "${PORT:-8000}" --pcm-input ${WLK_ARGS} ${WLK_DIARIZATION:-}
