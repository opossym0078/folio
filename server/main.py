"""FastAPI application for Folio English Book Reader.

Exposes REST APIs for Smart Reflow parsing, dictionary/translation, optional AI
contextual explanations, and neural Edge TTS, while serving ../web as static PWA files.
"""

from __future__ import annotations

import mimetypes
from pathlib import Path
from typing import Any

# Fix Windows registry MIME type quirk where .js can resolve to text/plain
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("image/svg+xml", ".svg")

from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, ConfigDict, Field

if __package__:
    from . import dictionary, parsers, tts
else:  # pragma: no cover - direct execution fallback
    import dictionary  # type: ignore[no-redef]
    import parsers  # type: ignore[no-redef]
    import tts  # type: ignore[no-redef]

APP_VERSION = "1.0.0"
MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB
WEB_DIR = (Path(__file__).resolve().parent.parent / "web").resolve()
NO_CACHE_EXTENSIONS = {".html", ".js", ".mjs", ".css", ".webmanifest"}

app = FastAPI(title="Folio Reader API", version=APP_VERSION)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_pwa_cache_headers(request: Request, call_next: Any) -> Response:
    response = await call_next(request)
    path = request.url.path
    if not path.startswith("/api/"):
        if path == "/" or path.endswith("sw.js") or Path(path).suffix.lower() in NO_CACHE_EXTENSIONS:
            response.headers["Cache-Control"] = "no-cache, must-revalidate"
    return response


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class TranslateRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    text: str = Field(..., min_length=1, max_length=20000)
    from_lang: str = Field(default="en", alias="from")
    to_lang: str = Field(default="ru", alias="to")


class AIExplainRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    word: str = Field(..., min_length=1, max_length=120)
    sentence: str = Field(default="", max_length=2000)
    provider: str = Field(..., min_length=1)
    api_key: str = Field(default="", alias="apiKey")
    model: str = Field(default="")


# ---------------------------------------------------------------------------
# API Endpoints
# ---------------------------------------------------------------------------


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {
        "ok": True,
        "version": APP_VERSION,
        "features": {
            "tts": tts.is_tts_available(),
            "parse": True,
            "lookup": True,
            "ai": bool(dictionary.get_server_gemini_key()),
        },
    }


@app.post("/api/parse")
async def parse_uploaded_book(file: UploadFile = File(...)) -> dict[str, Any]:
    filename = file.filename or "book.txt"
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds maximum size of {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.",
        )
    try:
        return parsers.parse_book_bytes(data, filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Failed to parse book: {exc}") from exc


@app.get("/api/lookup")
async def lookup(
    word: str = Query(..., min_length=1, max_length=120),
    context: str = Query(default="", max_length=2000),
) -> dict[str, Any]:
    try:
        return await dictionary.lookup_word(word, context=context)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/translate")
async def translate(body: TranslateRequest) -> dict[str, str]:
    return await dictionary.translate_text(
        body.text,
        src=body.from_lang,
        dest=body.to_lang,
    )


@app.post("/api/ai-explain")
async def ai_explain_endpoint(body: AIExplainRequest) -> dict[str, Any]:
    try:
        return await dictionary.ai_explain(
            word=body.word,
            sentence=body.sentence,
            provider=body.provider,
            api_key=body.api_key,
            model=body.model,
        )
    except dictionary.AIProviderError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.get("/api/tts")
async def tts_endpoint(
    text: str = Query(..., min_length=1, max_length=1200),
    accent: str = Query(default="us"),
    rate: float = Query(default=1.0, ge=0.5, le=2.0),
) -> Response:
    try:
        audio_bytes = await tts.synthesize_speech(text=text, accent=accent, rate=rate)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except tts.TTSUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    return Response(
        content=audio_bytes,
        media_type="audio/mpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )


# ---------------------------------------------------------------------------
# Static Frontend Serving (../web at /)
# ---------------------------------------------------------------------------


def _resolve_static_file(rel_path: str) -> Path | None:
    if not WEB_DIR.is_dir():
        return None
    clean_rel = rel_path.lstrip("/")
    if not clean_rel:
        clean_rel = "index.html"
    candidate = (WEB_DIR / clean_rel).resolve()
    try:
        candidate.relative_to(WEB_DIR)
    except ValueError:
        return None
    if candidate.is_file():
        return candidate
    if candidate.is_dir() and (candidate / "index.html").is_file():
        return candidate / "index.html"
    return None


@app.get("/", include_in_schema=False)
async def serve_index() -> Response:
    index_file = _resolve_static_file("index.html")
    if index_file is None:
        return Response(
            content="Folio API is running. Place frontend files in web/ to use the UI.",
            media_type="text/plain; charset=utf-8",
        )
    return FileResponse(
        path=str(index_file),
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "no-cache, must-revalidate"},
    )


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_static_asset(full_path: str) -> Response:
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found.")
    target = _resolve_static_file(full_path)
    if target is None:
        raise HTTPException(status_code=404, detail="File not found.")
    media_type, _ = mimetypes.guess_type(str(target))
    headers = {}
    if target.name == "sw.js" or target.suffix.lower() in NO_CACHE_EXTENSIONS:
        headers["Cache-Control"] = "no-cache, must-revalidate"
    return FileResponse(
        path=str(target),
        media_type=media_type or "application/octet-stream",
        headers=headers,
    )


if __name__ == "__main__":  # pragma: no cover
    import uvicorn

    uvicorn.run("server.main:app", host="127.0.0.1", port=8765, reload=False)
