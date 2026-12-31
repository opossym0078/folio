#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

PORT="${PORT:-8765}"
VENV_DIR="$SCRIPT_DIR/.venv"
PYTHON_BIN="${PYTHON:-python3}"

if ! command -v "$PYTHON_BIN" >/dev/null 2>&1; then
  PYTHON_BIN="python"
fi

if ! command -v "$PYTHON_BIN" >/dev/null 2>&1; then
  echo "Error: Python 3 is required." >&2
  exit 1
fi

if [ ! -x "$VENV_DIR/bin/python" ]; then
  echo "Creating virtual environment in .venv..."
  "$PYTHON_BIN" -m venv "$VENV_DIR"
fi

if ! "$VENV_DIR/bin/python" -c "import fastapi, uvicorn, httpx, edge_tts, pypdf, multipart" >/dev/null 2>&1; then
  echo "Installing dependencies from server/requirements.txt..."
  "$VENV_DIR/bin/python" -m pip install -r server/requirements.txt
fi

URL="http://127.0.0.1:${PORT}"
echo "Starting Folio Reader at ${URL} (Ctrl+C to stop)..."

(
  for _ in $(seq 1 30); do
    sleep 0.3
    if command -v curl >/dev/null 2>&1 && curl -fsS "${URL}/api/health" >/dev/null 2>&1; then
      if command -v open >/dev/null 2>&1; then
        open "$URL"
      elif command -v xdg-open >/dev/null 2>&1; then
        xdg-open "$URL" >/dev/null 2>&1 || true
      fi
      break
    fi
  done
) &

exec "$VENV_DIR/bin/python" -m uvicorn server.main:app --host 127.0.0.1 --port "$PORT"
