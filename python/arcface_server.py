"""ArcFace ONNX inference HTTP server.

Accepts raw binary image bodies (multipart/form-data) rather than base64 JSON,
which is more efficient for PHP HttpClient integration.

Run:
    pip install fastapi uvicorn onnxruntime opencv-python-headless numpy pillow python-multipart
    ARCFACE_MODEL=/path/to/arcface.onnx python python/arcface_server.py

Endpoints:
    POST /embed       - raw binary image body -> one embedding
    POST /embed-batch - multipart files crop1/crop2/crop3 -> list of embeddings
    GET  /health      - health check
"""

import os
import cv2
import numpy as np
import onnxruntime as ort
from fastapi import FastAPI, Request, UploadFile, File, HTTPException
from fastapi.responses import JSONResponse

app = FastAPI(title="ArcFace Embedding Service")

SESSION = None
INPUT_NAME = None
EMBEDDING_DIM = 512


def load_model() -> None:
    global SESSION, INPUT_NAME
    model_path = os.getenv("ARCFACE_MODEL", "arcface.onnx")
    if not os.path.exists(model_path):
        raise FileNotFoundError(f"Model file not found: {model_path}")
    SESSION = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
    INPUT_NAME = SESSION.get_inputs()[0].name


@app.on_event("startup")
def _startup() -> None:
    load_model()


def preprocess(image_bytes: bytes) -> np.ndarray:
    """Decode image bytes and prepare for ArcFace ONNX (112x112, RGB, [-1,1])."""
    nparr = np.frombuffer(image_bytes, np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("cannot decode image")

    img = cv2.resize(img, (112, 112), interpolation=cv2.INTER_LINEAR)
    img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    img = img.astype(np.float32)
    img = (img - 127.5) / 128.0  # normalize to [-1, 1]
    # Keep HWC (NHWC) format: [1, 112, 112, 3]
    img = np.expand_dims(img, axis=0)  # add batch dimension
    return img


def l2_normalize(embedding: np.ndarray) -> np.ndarray:
    norm = np.linalg.norm(embedding)
    if norm == 0:
        return embedding
    return embedding / norm


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "model_loaded": SESSION is not None}


@app.post("/embed")
async def embed(request: Request) -> JSONResponse:
    """Accept one raw binary image body -> one 512-dim embedding.

    Used by the IoT identify flow: camera posts a single crop per frame.
    """
    contents = await request.body()
    if not contents:
        raise HTTPException(status_code=400, detail="empty body")

    try:
        input_tensor = preprocess(contents)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    outputs = SESSION.run(None, {INPUT_NAME: input_tensor})
    embedding = outputs[0][0]  # (512,)
    embedding = l2_normalize(embedding)
    return JSONResponse({"embedding": embedding.tolist()})


@app.post("/embed-batch")
async def embed_batch(
    crop1: UploadFile = File(...),
    crop2: UploadFile = File(...),
    crop3: UploadFile = File(...),
) -> JSONResponse:
    """Accept three raw binary image files (multipart/form-data).

    Returns list of three 512-dimensional embeddings, one per crop.
    """
    results = []
    for upload in (crop1, crop2, crop3):
        contents = await upload.read()
        if not contents:
            raise HTTPException(status_code=400, detail=f"empty body for {upload.filename}")

        try:
            input_tensor = preprocess(contents)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        outputs = SESSION.run(None, {INPUT_NAME: input_tensor})
        embedding = outputs[0][0]  # (512,)
        embedding = l2_normalize(embedding)
        results.append(embedding.tolist())

    return JSONResponse({"embeddings": results})


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("ARCFACE_PORT", "8001"))
    uvicorn.run(app, host="0.0.0.0", port=port)
