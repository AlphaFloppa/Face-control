FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# libgomp1 нужен onnxruntime, libglib2.0-0 — opencv-python-headless.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libgomp1 \
        libglib2.0-0 \
        curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY docker/arcface/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY python/ ./python/

ENV ARCFACE_MODEL=/models/arcface.onnx \
    ARCFACE_PORT=8001

EXPOSE 8001

CMD ["python", "python/arcface_server.py"]
