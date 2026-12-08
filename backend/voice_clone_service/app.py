"""Private Qwen3-TTS worker. Bind only to a private network; no API-key auth is provided."""
from __future__ import annotations

import io
import os
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

import numpy as np
import soundfile as sf
import torch
from huggingface_hub import snapshot_download
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool
from qwen_tts import Qwen3TTSModel

MODEL_ID = os.environ.get("QWEN_MODEL_ID", "Qwen/Qwen3-TTS-12Hz-0.6B-Base")
MODEL_REVISION = os.environ.get(
    "QWEN_MODEL_REVISION", "5d83992436eae1d760afd27aff78a71d676296fc"
)
MAX_UPLOAD_BYTES = 15 * 1024 * 1024
MAX_TEXT_CHARS = 5_000
MAX_REFERENCE_TEXT_CHARS = 2_000
ALLOWED_LANGUAGES = {
    "French", "English", "Chinese", "Japanese", "Korean", "German",
    "Russian", "Portuguese", "Spanish", "Italian",
}
model: Qwen3TTSModel | None = None
load_error: str | None = None


def load_model() -> Qwen3TTSModel:
    device = os.environ.get("QWEN_DEVICE", "auto").strip().lower()
    if device == "auto":
        device = "cuda:0" if torch.cuda.is_available() else "cpu"
    if device.startswith("cuda") and not torch.cuda.is_available():
        raise RuntimeError("QWEN_DEVICE requests CUDA but no CUDA device is available.")
    dtype = torch.bfloat16 if device.startswith("cuda") else torch.float32
    # Download the public checkpoint once to a persistent cache, then load both
    # model and processor from that immutable snapshot rather than a moving branch.
    local_model = snapshot_download(
        repo_id=MODEL_ID,
        revision=MODEL_REVISION,
        cache_dir=os.environ.get("HF_HOME", "/model-cache/huggingface"),
    )
    return Qwen3TTSModel.from_pretrained(
        local_model,
        device_map=device,
        dtype=dtype,
    )


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    global model, load_error
    try:
        model = await run_in_threadpool(load_model)
        load_error = None
    except Exception as exc:  # Report readiness without exposing internal details to clients.
        load_error = type(exc).__name__
        raise
    yield
    model = None


app = FastAPI(title="MarcoVoice Qwen Clone Worker", version="1.0.0", lifespan=lifespan)


@app.get("/health")
def health() -> dict[str, object]:
    return {
        "ready": model is not None,
        "engine": "qwen3-tts",
        "model": MODEL_ID,
        "error": load_error,
    }


def _synthesize(reference_path: str, text: str, reference_text: str, language: str) -> bytes:
    if model is None:
        raise RuntimeError("Model is not ready")
    waveforms, sample_rate = model.generate_voice_clone(
        text=text,
        language=language,
        ref_audio=reference_path,
        ref_text=reference_text,
    )
    output = io.BytesIO()
    sf.write(output, np.asarray(waveforms[0], dtype=np.float32), sample_rate, format="WAV")
    return output.getvalue()


@app.post("/v1/clone")
async def clone_voice(
    text: str = Form(...),
    ref_text: str = Form(...),
    language: str = Form("French"),
    consent: bool = Form(...),
    ref_audio: UploadFile = File(...),
) -> Response:
    clean_text = text.strip()
    clean_ref_text = ref_text.strip()
    if not consent:
        raise HTTPException(status_code=400, detail="Voice ownership or explicit permission must be confirmed.")
    if not clean_text or len(clean_text) > MAX_TEXT_CHARS:
        raise HTTPException(status_code=400, detail=f"Text must contain 1 to {MAX_TEXT_CHARS} characters.")
    if not clean_ref_text or len(clean_ref_text) > MAX_REFERENCE_TEXT_CHARS:
        raise HTTPException(status_code=400, detail=f"Reference transcript must contain 1 to {MAX_REFERENCE_TEXT_CHARS} characters.")
    if language not in ALLOWED_LANGUAGES:
        raise HTTPException(status_code=400, detail="Unsupported language.")
    if ref_audio.content_type not in {"audio/wav", "audio/x-wav", "audio/wave"}:
        raise HTTPException(status_code=415, detail="Upload a WAV reference recording.")
    if model is None:
        raise HTTPException(status_code=503, detail="Clone engine is not ready.")

    payload = await ref_audio.read(MAX_UPLOAD_BYTES + 1)
    if len(payload) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Reference recording exceeds 15 MB.")
    if len(payload) < 44 or payload[:4] != b"RIFF" or payload[8:12] != b"WAVE":
        raise HTTPException(status_code=400, detail="Invalid WAV recording.")

    tmp_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile(prefix="marcovoice-ref-", suffix=".wav", delete=False) as tmp:
            tmp.write(payload)
            tmp_name = tmp.name
        try:
            metadata = sf.info(tmp_name)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Unreadable WAV recording.") from exc
        if metadata.channels not in (1, 2) or metadata.duration < 1 or metadata.duration > 30:
            raise HTTPException(status_code=400, detail="Use a clear 1–30 second mono or stereo recording.")

        try:
            wav_bytes = await run_in_threadpool(
                _synthesize, tmp_name, clean_text, clean_ref_text, language
            )
        except Exception as exc:
            raise HTTPException(status_code=502, detail="Voice synthesis failed.") from exc
        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )
    finally:
        if tmp_name:
            Path(tmp_name).unlink(missing_ok=True)
        await ref_audio.close()
