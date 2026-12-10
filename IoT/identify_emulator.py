"""Эмуляция IoT-устройства контроля доступа.

Бесконечный цикл: опрос камеры -> детекция лиц (YuNet) -> отбор кадра
(лицо >= 112 px по стороне и >= 15% площади кадра, приблизительно анфас) ->
выравнивание по arcface-шаблону (112x112) -> отправка кропа на Symfony POST
/api/identify (raw octet-stream, roomId в query) -> разбор ответа ->
PASS / NOT PASS в stdout.

Запуск (из любой директории, нужен venv IoT):
    IoT/bin/python3 IoT/identify_emulator.py --location-name "Аудитория 101" --deviceid 0

Параметры командной строки:
    --location-name  имя локации, где «находится» устройство (обязательный).
                     UUID локации эмулятор получает с GET /api/rooms?name=...
    --deviceid       номер камеры (по умолчанию 0)
    --api-url        адрес backend (по умолчанию http://127.0.0.1:8000)
"""

import argparse
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# Скрипт лежит в IoT/, а классы capture/detect/align и models/ резолвятся
# относительно корня проекта: добавляем IoT в sys.path и встаём в корень.
IOT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(IOT_DIR)
sys.path.insert(0, IOT_DIR)
os.chdir(PROJECT_ROOT)
os.environ.setdefault("OPENCV_LOG_LEVEL", "SILENT")
# Qt-бэкенд highgui: шрифты берём системные (в бандле cv2 их нет), а шум про
# отсутствующий wayland-плагин (сессия через XWayland) подавляем целиком.
if os.path.isdir("/usr/share/fonts"):
    os.environ.setdefault("QT_QPA_FONTDIR", "/usr/share/fonts")
os.environ.setdefault("QT_LOGGING_RULES", "qt.qpa.plugin=false")

import cv2 as cv
import numpy as np

# Double-tap по логам: OPENCV_LOG_LEVEL читается при импорте cv2, а
# setLogLevel гарантирует тишину, если модуль уже был загружен раньше.
try:
    cv.setLogLevel(cv.LOG_LEVEL_SILENT)
except AttributeError:
    pass

# Qt внутри бандла cv2 печатает «QFontDatabase: Cannot find font directory»
# каждый кадр; достаточно существования папки — шрифты берутся из fontconfig.
try:
    os.makedirs(os.path.join(os.path.dirname(cv.__file__), "qt", "fonts"), exist_ok=True)
except OSError:
    pass

from align.aligner import align_face
from capture.webcam import WebcamSource
from detect.detector import get_faces

# Значения задаются параметрами командной строки в main().
API_URL = "http://127.0.0.1:8000"
ROOM_ID = ""
LOCATION_NAME = ""
DEVICE_ID = 0

# Минимальная сторона бокса лица в пикселях. align_face делает аффинный warp
# в 112x112 (вход ArcFace) — если лицо в кадре мельче, кроп апскейлится и
# эмбеддинг деградирует. Это требование разрешения, а не доли кадра: на
# камере 4K человек может стоять далеко и всё равно давать >112 px.
MIN_FACE_SIDE_PX = 112
# Анти-фолспот: независимо от разрешения камеры лицо обязано занимать минимум
# эту долю площади кадра — отсекает плакаты/экраны/фигурки в глубине сцены,
# которые «острая» камера разглядывает в 112+ пикселей.
MIN_FACE_AREA_RATIO = 0.05
# «Приблизительно анфас»: проекция носа на линию глаз 0.4..0.6
# и наклон линии глаз не больше этого угла.
YAW_FRONT_MIN = 0.40
YAW_FRONT_MAX = 0.60
MAX_EYE_TILT_DEG = 15.0
# Сколько секунд лицо должно удерживать анфас перед отправкой.
HOLD_SECONDS = 0.7
# Пауза между отправками, чтобы device не долбил сервер каждым кадром.
SEND_COOLDOWN_SECONDS = 3.0
REQUEST_TIMEOUT_SECONDS = 10.0


def pick_largest_face(faces: np.ndarray) -> np.ndarray | None:
    if faces is None or len(faces) == 0:
        return None
    areas = faces[:, 2] * faces[:, 3]
    return faces[int(np.argmax(areas))]


def is_frontal(face: np.ndarray, frame_shape: tuple) -> bool:
    """Проверка «разрешение + близость + анфас» по выходу YuNet.

    YuNet отдаёт на строку: x, y, w, h + 5 landmark-ов
    (left eye, right eye, nose, mouth left, mouth right) — плоский массив.
    """
    x, y, w, h = face[:4]
    frame_h, frame_w = frame_shape[:2]

    # 1) Разрешение: сторона лица должна покрывать 112-пиксельный вход ArcFace
    #    без апскейла при выравнивании.
    if w < MIN_FACE_SIDE_PX or h < MIN_FACE_SIDE_PX:
        return False

    # 2) Анти-фолспот: независимо от камеры лицо обязано быть заметной частью
    #    кадра (плакаты и экраны в глубине отсекаются именно здесь).
    if (w * h) < MIN_FACE_AREA_RATIO * (frame_w * frame_h):
        return False

    landmarks = face[4:14].reshape(5, 2)
    le_x, le_y = landmarks[0]
    re_x, re_y = landmarks[1]
    nose_x, _ = landmarks[2]

    eye_distance = re_x - le_x
    if eye_distance <= 0:
        return False

    # Доля, на которой нос проецируется на линию глаз: 0.5 = идеально анфас.
    yaw_ratio = (nose_x - le_x) / eye_distance
    if not (YAW_FRONT_MIN <= yaw_ratio <= YAW_FRONT_MAX):
        return False

    tilt_deg = math.degrees(math.atan2(re_y - le_y, eye_distance))
    return abs(tilt_deg) <= MAX_EYE_TILT_DEG


def resolve_location(api_url: str, location_name: str) -> tuple[str, str]:
    """Получить UUID локации по имени через GET /api/rooms?name=..."""
    url = f"{api_url}/api/rooms?{urllib.parse.urlencode({'name': location_name})}"
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise RuntimeError(f"локация «{location_name}» не найдена") from exc
        if exc.code == 400:
            raise RuntimeError(f"некорректное имя локации: «{location_name}»") from exc
        raise RuntimeError(f"backend вернул HTTP {exc.code} при проверке локации") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise RuntimeError(f"backend недоступен ({api_url}): {exc}") from exc

    room_id = str(payload.get("id") or "")
    if room_id == "":
        raise RuntimeError("backend не вернул UUID локации")
    return room_id, str(payload.get("name") or location_name)


def post_crop(aligned: np.ndarray) -> tuple[int, dict]:
    """Отправить 112x112 кроп на /api/identify как raw binary, roomId в query."""
    ok, buf = cv.imencode(".png", aligned)
    if not ok:
        return 0, {"error": "crop encode failed"}

    url = f"{API_URL}/api/identify?roomId={ROOM_ID}"
    request = urllib.request.Request(
        url,
        data=buf.tobytes(),
        headers={"Content-Type": "application/octet-stream"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(body)
        except json.JSONDecodeError:
            payload = {"error": body}
        return exc.code, payload
    except (urllib.error.URLError, TimeoutError) as exc:
        return 0, {"error": f"server unreachable: {exc.reason if hasattr(exc, 'reason') else exc}"}


def verdict(status: int, payload: dict) -> str:
    if status == 200:
        return "PASS"
    if status == 403:
        return "NOT PASS (access denied)"
    if status == 404:
        return "NOT PASS (not recognized)"
    return f"ERROR (http={status})"


def report(status: int, payload: dict) -> str:
    stamp = time.strftime("%H:%M:%S")
    if status == 200:
        print(
            f"[{stamp}] PASS  userid={payload.get('userid')} "
            f"similarity={payload.get('similarity')} room={ROOM_ID}",
            flush=True,
        )
    elif status == 403:
        print(
            f"[{stamp}] NOT PASS (access denied)  userid={payload.get('userid')} "
            f"room={ROOM_ID}: {payload.get('error')}",
            flush=True,
        )
    elif status == 404:
        print(f"[{stamp}] NOT PASS (face not recognized)  {payload.get('error')}", flush=True)
    else:
        print(f"[{stamp}] ERROR (http={status})  {payload.get('error')}", flush=True)
    return verdict(status, payload)


def draw_overlay(
    view,
    face,
    qualifies: bool,
    hold_started: float | None,
    now: float,
    last_verdict: str,
    cam_info: dict,
) -> None:
    """Рамка вокруг лица и статус — как в real-time_detection.py, но на копии кадра."""
    frame_h, frame_w = view.shape[:2]

    if face is not None:
        x, y, w, h = face[:4].astype(int)
        color = (0, 220, 0) if qualifies else (0, 180, 255)
        cv.rectangle(view, (x, y), (x + w, y + h), color, 2)
        pts = face[4:14].reshape(5, 2).astype(int)
        for px, py in pts:
            cv.circle(view, (px, py), 2, color, -1)

    if qualifies and hold_started is not None:
        progress = min((now - hold_started) / HOLD_SECONDS, 1.0)
        label, bar = f"hold {progress:0.0%}", progress
    elif face is None:
        label, bar = "no face", 0.0
    else:
        label, bar = "not qualified", 0.0

    lines = [f"location {LOCATION_NAME}", f"room {ROOM_ID[:8]}", label]
    if face is not None:
        fx, fy, fw, fh = face[:4]
        lines.insert(1, f"face {fw:.0f}x{fh:.0f}px  {fw * fh / (frame_w * frame_h):.1%} of frame")
    lines.append(f"limits: face >= {MIN_FACE_SIDE_PX}px, >= {MIN_FACE_AREA_RATIO:.0%} of frame")
    lines.append(
        f"cam: {cam_info.get('width', '?')}x{cam_info.get('height', '?')}"
        f" @ {cam_info.get('fps', 0):.0f}fps, dev {cam_info.get('device', '?')}"
    )
    if last_verdict:
        lines.append(f"last: {last_verdict}")

    for i, text in enumerate(lines):
        y = 25 + i * 24
        color = (255, 255, 255)
        scale, thickness = 0.55, 1
        if text.startswith("last:"):
            verdict = text[len("last: "):]
            if verdict == "PASS":
                color = (0, 220, 0)
            elif verdict.startswith("NOT PASS"):
                color = (0, 0, 220)
            elif verdict.startswith("ERROR"):
                color = (0, 120, 255)
            scale, thickness = 0.8, 2
        cv.putText(view, text, (10, y), cv.FONT_HERSHEY_SIMPLEX, scale, color, thickness)
    cv.rectangle(view, (0, frame_h - 6), (int(bar * frame_w), frame_h), (0, 220, 0), -1)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Эмуляция IoT-устройства контроля доступа",
    )
    parser.add_argument(
        "--location-name",
        required=True,
        help="имя локации, где находится устройство (UUID берётся из backend)",
    )
    parser.add_argument(
        "--deviceid",
        type=int,
        default=0,
        help="номер камеры (по умолчанию 0)",
    )
    parser.add_argument(
        "--api-url",
        default="http://127.0.0.1:8000",
        help="адрес backend (по умолчанию http://127.0.0.1:8000)",
    )
    return parser.parse_args()


def main() -> None:
    global API_URL, ROOM_ID, LOCATION_NAME, DEVICE_ID

    args = parse_args()
    API_URL = args.api_url.rstrip("/")
    LOCATION_NAME = args.location_name.strip()
    DEVICE_ID = args.deviceid

    if not LOCATION_NAME:
        print("location name must not be empty", file=sys.stderr)
        sys.exit(1)

    try:
        ROOM_ID, LOCATION_NAME = resolve_location(API_URL, LOCATION_NAME)
    except RuntimeError as exc:
        print(f"location validation failed: {exc}", file=sys.stderr)
        sys.exit(1)

    print(
        f"IoT identify emulator: api={API_URL} location={LOCATION_NAME} "
        f"room={ROOM_ID} device={DEVICE_ID}",
        flush=True,
    )
    try:
        cam = WebcamSource(device_id=DEVICE_ID, width=1280, height=720)
    except cv.error as exc:  # камера занята/нет прав/нет устройства
        print(f"camera unavailable: {exc}", file=sys.stderr)
        sys.exit(2)
    if not cam.is_active():
        # Код 2 — сигнал launcher'у, что камера занята или отсутствует.
        print("camera unavailable (busy or missing)", file=sys.stderr)
        cam.close()
        sys.exit(2)

    window = "IoT identify (q — выход)"
    hold_started: float | None = None
    last_sent = 0.0
    last_verdict = ""
    conn = cam.camera_connection
    cam_info = {
        "width": int(conn.get(cv.CAP_PROP_FRAME_WIDTH)),
        "height": int(conn.get(cv.CAP_PROP_FRAME_HEIGHT)),
        "fps": conn.get(cv.CAP_PROP_FPS),
        "device": DEVICE_ID,
    }

    try:
        while True:
            is_success, frame = cam.get_frame()
            if not is_success or frame is None:
                continue

            face = pick_largest_face(get_faces(frame))
            qualifies = face is not None and is_frontal(face, frame.shape)
            now = time.time()

            if not qualifies:
                hold_started = None
            elif hold_started is None:
                hold_started = now
            elif (
                now - hold_started >= HOLD_SECONDS
                and now - last_sent >= SEND_COOLDOWN_SECONDS
            ):
                landmarks = face[4:14].reshape(5, 2)
                aligned = align_face(frame, landmarks)
                if aligned is not None:
                    last_sent = now
                    hold_started = None
                    status, payload = post_crop(aligned)
                    last_verdict = report(status, payload)

            # Рендер на копии: в post_crop уходит чистый кадр, без рамки.
            view = frame.copy()
            draw_overlay(view, face, qualifies, hold_started, now, last_verdict, cam_info)
            cv.imshow(window, view)
            key = cv.waitKey(1) & 0xFF
            if key in (ord("q"), 27):
                break
    except KeyboardInterrupt:
        print("stopped", flush=True)
    finally:
        cam.close()
        cv.destroyAllWindows()


if __name__ == "__main__":
    main()
