"""Neural Edge TTS synthesizer with bounded disk cache for Folio Reader."""

from __future__ import annotations

import asyncio
import hashlib
import os
import tempfile
from pathlib import Path

try:
    import edge_tts
except ImportError:  # pragma: no cover
    edge_tts = None  # type: ignore[assignment]

VOICES: dict[str, str] = {
    "us": "en-US-AriaNeural",
    "uk": "en-GB-SoniaNeural",
}

MAX_TEXT_LENGTH = 1200
MAX_CACHE_FILES = 400
MAX_CACHE_BYTES = 80 * 1024 * 1024  # 80 MB
SYNTH_TIMEOUT_SECONDS = 15.0


class TTSUnavailableError(RuntimeError):
    """Raised when Edge TTS is unavailable, offline, or fails to produce audio."""


def is_tts_available() -> bool:
    return edge_tts is not None


def _resolve_tts_cache_dir() -> Path:
    """Use server/tts_cache if writable, else fall back to user cache dir."""
    preferred = Path(__file__).resolve().parent / "tts_cache"
    try:
        preferred.mkdir(parents=True, exist_ok=True)
        probe = preferred / ".write_probe"
        probe.write_bytes(b"ok")
        probe.unlink(missing_ok=True)
        return preferred
    except Exception:
        base = os.environ.get("LOCALAPPDATA")
        if base:
            fallback = Path(base) / "FolioReader" / "tts_cache"
        else:
            fallback = Path(tempfile.gettempdir()) / "FolioReader" / "tts_cache"
        fallback.mkdir(parents=True, exist_ok=True)
        return fallback


_cache_dir: Path | None = None


def get_tts_cache_dir() -> Path:
    global _cache_dir
    if _cache_dir is None:
        _cache_dir = _resolve_tts_cache_dir()
    return _cache_dir


def format_rate(rate: float) -> str:
    """Map playback rate 0.6..1.4 -> Edge TTS percentage string '-40%'..'+40%'."""
    clamped = max(0.6, min(1.4, float(rate)))
    delta_pct = round((clamped - 1.0) * 100)
    return f"{delta_pct:+d}%"


def _prune_cache(cache_dir: Path) -> None:
    """Keep cache directory within file count and byte size caps (LRU by mtime)."""
    try:
        files = [p for p in cache_dir.glob("*.mp3") if p.is_file()]
        if not files:
            return
        total_bytes = sum(p.stat().st_size for p in files)
        if len(files) <= MAX_CACHE_FILES and total_bytes <= MAX_CACHE_BYTES:
            return

        # Sort oldest first
        files.sort(key=lambda p: p.stat().st_mtime)
        target_files = int(MAX_CACHE_FILES * 0.8)
        target_bytes = int(MAX_CACHE_BYTES * 0.8)
        remaining = len(files)

        for path in files:
            if remaining <= target_files and total_bytes <= target_bytes:
                break
            try:
                sz = path.stat().st_size
                path.unlink(missing_ok=True)
                total_bytes -= sz
                remaining -= 1
            except OSError:
                continue
    except OSError:
        return


async def synthesize_speech(
    text: str,
    accent: str = "us",
    rate: float = 1.0,
) -> bytes:
    """Synthesize English speech to MP3 bytes with disk caching."""
    clean_text = " ".join(text.strip().split())
    if not clean_text:
        raise ValueError("Text to synthesize must not be empty.")
    if len(clean_text) > MAX_TEXT_LENGTH:
        clean_text = clean_text[:MAX_TEXT_LENGTH]

    accent_key = "uk" if str(accent).strip().lower() in ("uk", "gb", "en-gb") else "us"
    voice = VOICES[accent_key]
    rate_str = format_rate(rate)

    cache_dir = get_tts_cache_dir()
    digest = hashlib.sha256(f"{voice}|{rate_str}|{clean_text}".encode("utf-8")).hexdigest()
    cache_file = cache_dir / f"{digest}.mp3"

    if cache_file.is_file() and cache_file.stat().st_size > 0:
        try:
            os.utime(cache_file, None)
        except OSError:
            pass
        return cache_file.read_bytes()

    if edge_tts is None:
        raise TTSUnavailableError("edge-tts package is not installed.")

    async def _run_edge_tts() -> bytes:
        communicator = edge_tts.Communicate(clean_text, voice=voice, rate=rate_str)
        chunks: list[bytes] = []
        async for chunk in communicator.stream():
            if chunk.get("type") == "audio":
                data = chunk.get("data")
                if data:
                    chunks.append(data)
        return b"".join(chunks)

    try:
        audio_bytes = await asyncio.wait_for(_run_edge_tts(), timeout=SYNTH_TIMEOUT_SECONDS)
    except Exception as exc:
        raise TTSUnavailableError(f"Edge TTS synthesis failed: {exc}") from exc

    if not audio_bytes:
        raise TTSUnavailableError("Edge TTS returned empty audio stream.")

    # Atomic write to disk cache
    try:
        tmp_path = cache_dir / f".{digest}.{os.getpid()}.tmp"
        tmp_path.write_bytes(audio_bytes)
        tmp_path.replace(cache_file)
        _prune_cache(cache_dir)
    except OSError:
        # Cache write failure should not prevent returning synthesized audio
        pass

    return audio_bytes
