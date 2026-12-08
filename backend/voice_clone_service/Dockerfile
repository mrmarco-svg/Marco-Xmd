FROM python:3.12.3-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HOME=/model-cache/huggingface \
    QWEN_MODEL_ID=Qwen/Qwen3-TTS-12Hz-0.6B-Base \
    QWEN_MODEL_REVISION=5d83992436eae1d760afd27aff78a71d676296fc \
    PORT=8020

WORKDIR /service
COPY requirements.in requirements.lock.txt ./
RUN python -m pip install --no-cache-dir --require-hashes -r requirements.lock.txt \
    && useradd --system --uid 10001 --create-home voiceworker \
    && mkdir -p /model-cache \
    && chown -R voiceworker:voiceworker /service /model-cache
COPY --chown=voiceworker:voiceworker app.py ./app.py
USER 10001:10001
EXPOSE 8020
CMD ["python", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8020", "--workers", "1"]
