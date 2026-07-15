#!/usr/bin/env python3
"""Local-only OpenAI-compatible server for mlx-qwen3-asr.

Both the ASR model and forced aligner must be local directories. This avoids
implicit downloads when verbose_json word timestamps are requested.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import tempfile
import time
from pathlib import Path

import uvicorn
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile

from mlx_qwen3_asr import ForcedAligner, Session
from mlx_qwen3_asr.audio import load_audio_np


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="本地 Qwen3-ASR 服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--model", required=True)
    parser.add_argument("--aligner", required=True)
    parser.add_argument("--api-key", default=os.getenv("LOCAL_ASR_API_KEY", ""))
    return parser.parse_args()


ARGS = parse_args()
MODEL_DIR = Path(ARGS.model).expanduser().resolve()
ALIGNER_DIR = Path(ARGS.aligner).expanduser().resolve()

if not MODEL_DIR.is_dir():
    raise RuntimeError(f"ASR 模型目录不存在：{MODEL_DIR}")
if not ALIGNER_DIR.is_dir():
    raise RuntimeError(f"ForcedAligner 模型目录不存在：{ALIGNER_DIR}")
if not ARGS.api_key:
    raise RuntimeError("缺少本地服务访问令牌。")

STARTED_AT = time.time()
SESSION = Session(model=str(MODEL_DIR))
ALIGNER = ForcedAligner(model_path=str(ALIGNER_DIR))
app = FastAPI(title="Local Qwen3-ASR", docs_url=None, redoc_url=None)


def require_token(authorization: str | None) -> None:
    expected = f"Bearer {ARGS.api_key}"
    if not authorization or authorization != expected:
        raise HTTPException(status_code=401, detail="本地服务访问令牌无效。")


@app.get("/health")
async def health() -> dict:
    return {
        "status": "ready",
        "model": str(MODEL_DIR),
        "aligner": str(ALIGNER_DIR),
        "uptimeSeconds": round(time.time() - STARTED_AT, 1),
    }


@app.get("/v1/models")
async def models(authorization: str | None = Header(default=None)) -> dict:
    require_token(authorization)
    return {
        "object": "list",
        "data": [{"id": str(MODEL_DIR), "object": "model", "owned_by": "local"}],
    }


@app.post("/v1/audio/transcriptions")
async def transcriptions(
    file: UploadFile = File(...),
    model: str = Form(default=""),
    prompt: str = Form(default=""),
    language: str | None = Form(default=None),
    response_format: str = Form(default="json"),
    authorization: str | None = Header(default=None),
):
    require_token(authorization)
    if response_format not in {"json", "verbose_json"}:
        raise HTTPException(status_code=400, detail="只支持 json 和 verbose_json。")
    if model and model not in {str(MODEL_DIR), MODEL_DIR.name}:
        raise HTTPException(status_code=400, detail="请求的模型与本地加载模型不一致。")

    suffix = Path(file.filename or "audio.wav").suffix or ".wav"
    temp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(prefix="meeting_asr_", suffix=suffix, delete=False) as temp:
            temp_path = temp.name
            while chunk := await file.read(1024 * 1024):
                temp.write(chunk)

        need_timestamps = response_format == "verbose_json"
        result = SESSION.transcribe(
            temp_path,
            context=prompt or "",
            language=language or None,
            return_timestamps=need_timestamps,
            return_chunks=True,
            forced_aligner=ALIGNER if need_timestamps else None,
        )

        if response_format == "json":
            return {"text": result.text}

        words = [
            {"word": segment["text"], "start": segment["start"], "end": segment["end"]}
            for segment in (result.segments or [])
        ]
        chunks = [
            {
                "id": chunk.get("chunk_index", index),
                "start": chunk["start"],
                "end": chunk["end"],
                "text": chunk["text"],
            }
            for index, chunk in enumerate(result.chunks or [])
        ]
        duration = max((item["end"] for item in words), default=0.0)
        return {
            "task": "transcribe",
            "language": (result.language or "").lower(),
            "duration": duration,
            "text": result.text,
            "words": words,
            "segments": chunks,
        }
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=500, detail=str(error)[:900]) from error
    finally:
        await file.close()
        if temp_path:
            try:
                os.unlink(temp_path)
            except FileNotFoundError:
                pass


@app.post("/v1/audio/alignments")
async def alignments(
    file: UploadFile = File(...),
    transcript: str = Form(...),
    language: str = Form(default="Chinese"),
    authorization: str | None = Header(default=None),
):
    require_token(authorization)
    text = transcript.strip()
    if not text:
        raise HTTPException(status_code=400, detail="缺少需要对齐的转写文字。")

    suffix = Path(file.filename or "audio.wav").suffix or ".wav"
    temp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(prefix="meeting_align_", suffix=suffix, delete=False) as temp:
            temp_path = temp.name
            while chunk := await file.read(1024 * 1024):
                temp.write(chunk)

        audio = load_audio_np(temp_path)
        aligned = ALIGNER.align(audio, text, language or "Chinese")
        words = [
            {"word": word.text, "start": word.start_time, "end": word.end_time}
            for word in aligned
        ]
        return {
            "text": text,
            "language": language or "Chinese",
            "duration": max((item["end"] for item in words), default=0.0),
            "words": words,
        }
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=500, detail=str(error)[:900]) from error
    finally:
        await file.close()
        if temp_path:
            try:
                os.unlink(temp_path)
            except FileNotFoundError:
                pass


if __name__ == "__main__":
    uvicorn.run(app, host=ARGS.host, port=ARGS.port, log_level="info")
