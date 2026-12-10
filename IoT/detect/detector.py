import os

# Гасим внутренние WARN OpenCV (в т.ч. setPreferableTarget) до импорта cv2.
os.environ.setdefault("OPENCV_LOG_LEVEL", "SILENT")

import cv2
import numpy

# Детектор дорогущий (распаковка ONNX-графа), а создавался на каждый кадр.
# Кэшируем на уровне модуля; пересоздаём только при смене размера входного кадра.
_MODEL_PATH = "models/face_detection_yunet_2023mar.onnx"
_detector = None
_detector_size = None


def _get_detector(width: int, height: int):
    global _detector, _detector_size
    if _detector is None or _detector_size != (width, height):
        _detector = cv2.FaceDetectorYN.create(
            model=_MODEL_PATH,
            config="",
            input_size=(width, height),
            score_threshold=0.6,
            nms_threshold=0.3,
            top_k=5000,
        )
        _detector_size = (width, height)
    return _detector


def get_faces(frame) -> [] | None:
    height, width = frame.shape[:2]
    detector = _get_detector(width, height)
    retval, faces = detector.detect(frame)
    return faces if retval else None
