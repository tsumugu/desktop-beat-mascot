#!/bin/zsh
# Explicit, optional installation; normal npm start never installs models.
set -eu
cd -- "${0:A:h}"
DATA_DIR="${DESKTOP_MASCOT_ANALYSIS_DIR:-$HOME/Library/Application Support/desktop-mascot/analysis}"
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  echo 'Apple Silicon Macで実行してください。'
  exit 1
fi
if ! command -v python3.11 >/dev/null; then
  echo 'Python 3.11が必要です。'
  exit 1
fi
mkdir -p "$DATA_DIR"
if [[ ! -x "$DATA_DIR/.venv/bin/python" ]]; then
  python3.11 -m venv "$DATA_DIR/.venv"
fi
# Built-in Sound Analysis works independently of MLX.
if [[ ! -x "$DATA_DIR/.vocal-stream" || vocal_stream.swift -nt "$DATA_DIR/.vocal-stream" ]]; then
  mkdir -p "$DATA_DIR/.swift-cache"
  swiftc -O -module-cache-path "$DATA_DIR/.swift-cache" vocal_stream.swift -o "$DATA_DIR/.vocal-stream"
fi
if [[ "${1:-}" != "--native-only" ]]; then
  "$DATA_DIR/.venv/bin/python" -m pip install all-in-one-mlx 'demucs-mlx[convert]'
fi
echo '準備完了。Desktop Mascotを再起動してください。'
