#!/usr/bin/env python3
"""Единый launcher виртуального edge-устройства.

Запускает два процесса эмулятора:
  * identify_emulator.py — опрос камеры и распознавание (foreground);
  * device_agent.py      — Mercure-слушатель (heartbeat + ping/pong).

Режимы:
  --new --name X --location-name "Аудитория 101" [--camera N]   создать профиль и запустить агента;
  --start --name X                       запустить агента по профилю;
  --restart --name X                     убить оба процесса и запустить агента;
  (без флага) --name X                   запустить эмулятор камеры (агент
                                          поднимется автоматически, если не жив).

Профили и PID хранятся в одном файле IoT/devices.json.
Идентификатор устройства детерминирован:
    uuid5(NAMESPACE_URL, "facecontrol:<hostname>:<name>")
то есть переживает рестарт без отдельного хранилища.

Запускать через venv проекта (нужен cv2 для эмулятора):
    IoT/bin/python3 IoT/run_edge.py --new --name "Камера №1" --location-name "Аудитория 101"
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from contextlib import contextmanager
from pathlib import Path

IOT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = IOT_DIR.parent

AGENT_SCRIPT = IOT_DIR / "device_agent.py"
EMULATOR_SCRIPT = IOT_DIR / "identify_emulator.py"
REGISTRY = IOT_DIR / "devices.json"
LOCK = IOT_DIR / "devices.lock"

AGENT_MARKER = "device_agent.py"
EMULATOR_MARKER = "identify_emulator.py"

VENV_PYTHON = IOT_DIR / "bin" / "python3"
PYTHON = str(VENV_PYTHON) if VENV_PYTHON.exists() else sys.executable

DEFAULT_API_URL = "http://127.0.0.1:8000"
DEFAULT_HUB = "http://127.0.0.1:3000/.well-known/mercure"
DEFAULT_SECRET = "dev-mercure-secret-change-me-32-bytes-min"

# Код возврата identify_emulator.py, когда камера занята/недоступна.
CAMERA_UNAVAILABLE_EXIT = 2


class LauncherError(RuntimeError):
    """Ожидаемая ошибка launcher'а (печатается без traceback)."""


# ---------------------------------------------------------------- профили

def _read_registry() -> dict:
    if not REGISTRY.exists():
        return {}
    try:
        raw = REGISTRY.read_text(encoding="utf-8").strip()
    except OSError:
        return {}
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}


def _write_registry(data: dict) -> None:
    tmp = REGISTRY.with_name(REGISTRY.name + ".tmp")
    tmp.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    os.replace(tmp, REGISTRY)


@contextmanager
def registry():
    """Эксклюзивный доступ к devices.json (межпроцессный flock)."""
    REGISTRY.parent.mkdir(parents=True, exist_ok=True)
    with open(LOCK, "a+", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file, fcntl.LOCK_EX)
        data = _read_registry()
        try:
            yield data
        except BaseException:
            raise
        else:
            _write_registry(data)
        finally:
            fcntl.flock(lock_file, fcntl.LOCK_UN)


def get_profile(name: str) -> dict | None:
    with registry() as data:
        profile = data.get(name)
        return dict(profile) if isinstance(profile, dict) else None


def update_profile(name: str, **fields) -> None:
    with registry() as data:
        profile = data.get(name)
        if profile is None:
            raise LauncherError(f"профиль «{name}» не найден")
        profile.update(fields)


def set_pid(name: str, key: str, value: int | None) -> None:
    with registry() as data:
        profile = data.get(name)
        if profile is not None:
            profile[key] = value


# ---------------------------------------------------------------- процессы

def _proc_state(pid: int) -> str | None:
    try:
        raw = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
    except OSError:
        return None
    # Поле 3 (state) идёт после "pid (comm) ".
    try:
        return raw.rsplit(") ", 1)[1].split(" ", 1)[0]
    except (IndexError, ValueError):
        return None


def process_alive(pid: int | None, marker: str) -> bool:
    if not pid or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    if _proc_state(pid) == "Z":
        return False
    cmdline = Path(f"/proc/{pid}/cmdline")
    if cmdline.exists():
        try:
            parts = cmdline.read_bytes().decode("utf-8", "replace").split("\0")
        except OSError:
            return True
        return any(marker in part for part in parts)
    return True


def stop_pid(pid: int | None, marker: str, timeout: float = 5.0) -> bool:
    if not process_alive(pid, marker):
        return False
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        return False
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not process_alive(pid, marker):
            return True
        time.sleep(0.1)
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
    return True


def stop_profile(name: str) -> list[tuple[str, int]]:
    with registry() as data:
        profile = data.get(name)
        if profile is None:
            raise LauncherError(f"профиль «{name}» не найден")
        stopped: list[tuple[str, int]] = []
        for key, marker in (("emulatorPid", EMULATOR_MARKER), ("agentPid", AGENT_MARKER)):
            pid = profile.get(key)
            if process_alive(pid, marker):
                stop_pid(pid, marker)
                stopped.append((key, pid))
            profile[key] = None
        return stopped


def find_live_emulator(exclude: str) -> str | None:
    with registry() as data:
        for name, profile in data.items():
            if name == exclude or not isinstance(profile, dict):
                continue
            if process_alive(profile.get("emulatorPid"), EMULATOR_MARKER):
                return name
    return None


def _terminate(proc: subprocess.Popen, timeout: float = 5.0) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


def run_foreground(cmd: list[str], on_start=None, on_exit=None) -> int:
    proc = subprocess.Popen(cmd, cwd=str(PROJECT_ROOT))
    if on_start:
        on_start(proc.pid)

    # В обработчике сигнала нельзя вызывать методы subprocess (они берут
    # внутренний lock, который уже удерживает прерванный wait) — только флаг.
    received: dict[str, int | None] = {"signal": None}

    def _on_signal(signum, _frame):
        received["signal"] = signum

    old_int = signal.signal(signal.SIGINT, _on_signal)
    old_term = signal.signal(signal.SIGTERM, _on_signal)
    try:
        while True:
            try:
                code = proc.wait(timeout=0.2)
                # Отрицательный код — процесс убит сигналом; приводим к 128+N.
                return 128 - code if code < 0 else code
            except subprocess.TimeoutExpired:
                if received["signal"] is not None:
                    _terminate(proc)
                    return 128 + int(received["signal"])
    finally:
        signal.signal(signal.SIGINT, old_int)
        signal.signal(signal.SIGTERM, old_term)
        if proc.poll() is None:
            _terminate(proc)
        if on_exit:
            on_exit()


def spawn_detached(cmd: list[str]) -> subprocess.Popen:
    return subprocess.Popen(
        cmd,
        cwd=str(PROJECT_ROOT),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )


# ---------------------------------------------------------------- утилиты

def device_id_for(name: str) -> str:
    key = f"facecontrol:{socket.gethostname()}:{name}"
    return str(uuid.uuid5(uuid.NAMESPACE_URL, key))


def resolve_location(api_url: str, location_name: str) -> tuple[str, str]:
    """Проверяет имя локации через GET /api/rooms?name=...; возвращает (uuid, имя)."""
    query = urllib.parse.urlencode({"name": location_name})
    url = f"{api_url.rstrip('/')}/api/rooms?{query}"
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            payload = json.loads(response.read().decode("utf-8"))
        room_id = str(payload.get("id") or "")
        if room_id == "":
            raise LauncherError("backend не вернул UUID локации")
        return room_id, str(payload.get("name") or location_name)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise LauncherError(f"локация «{location_name}» не найдена в базе") from exc
        if exc.code == 400:
            raise LauncherError(f"некорректное имя локации: «{location_name}»") from exc
        raise LauncherError(
            f"backend вернул HTTP {exc.code} при проверке локации"
        ) from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise LauncherError(f"backend недоступен ({api_url}): {exc}") from exc


def agent_command(name: str, device_id: str, args: argparse.Namespace) -> list[str]:
    return [
        PYTHON,
        str(AGENT_SCRIPT),
        "--device-id", device_id,
        "--name", name,
        "--hub", args.hub,
        "--secret", args.secret,
        "--heartbeat", str(args.heartbeat),
    ]


def emulator_command(location_name: str, camera: int, api_url: str) -> list[str]:
    return [
        PYTHON,
        str(EMULATOR_SCRIPT),
        "--location-name", location_name,
        "--deviceid", str(camera),
        "--api-url", api_url,
    ]


def _resolve_room_camera(
    args: argparse.Namespace,
    profile: dict,
    name: str,
) -> tuple[str, str, int]:
    location_name = args.location_name or profile.get("locationName")
    if not location_name:
        raise LauncherError(
            f"в профиле «{name}» нет locationName; "
            f"пересоздайте профиль через --new --location-name <имя>"
        )
    camera = args.camera if args.camera is not None else profile.get("camera", 0)
    room_id, room_name = resolve_location(args.api_url, location_name)
    update_profile(
        name,
        locationName=location_name,
        roomId=room_id,
        camera=camera,
    )
    print(f"[edge] локация = {room_name} ({room_id}), камера = {camera}")
    return location_name, room_id, camera


def run_agent(name: str, device_id: str, args: argparse.Namespace) -> int:
    print(f"[edge] запуск Mercure-слушателя: device={device_id} name={name}")
    return run_foreground(
        agent_command(name, device_id, args),
        on_start=lambda pid: set_pid(name, "agentPid", pid),
        on_exit=lambda: set_pid(name, "agentPid", None),
    )


# ---------------------------------------------------------------- режимы

def cmd_new(args: argparse.Namespace, name: str, device_id: str) -> int:
    if not args.location_name:
        raise LauncherError("--new требует --location-name <имя локации>")
    location_name = args.location_name.strip()
    if not location_name:
        raise LauncherError("--location-name не может быть пустым")
    camera = args.camera if args.camera is not None else 0
    room_id, room_name = resolve_location(args.api_url, location_name)

    def _create(data: dict) -> None:
        if name in data:
            raise LauncherError(
                f"профиль «{name}» уже существует; используйте --start или --restart"
            )
        data[name] = {
            "locationName": location_name,
            "roomId": room_id,
            "camera": camera,
            "agentPid": None,
            "emulatorPid": None,
        }

    with registry() as data:
        _create(data)

    print(f"[edge] создан профиль «{name}»")
    print(f"[edge] device id = {device_id}")
    print(f"[edge] локация   = {room_name} ({room_id})")
    print(f"[edge] камера    = {camera}")
    return run_agent(name, device_id, args)


def cmd_start(args: argparse.Namespace, name: str, device_id: str) -> int:
    profile = get_profile(name)
    if profile is None:
        raise LauncherError(
            f"профиль «{name}» не найден; сначала выполните "
            f'--new --name "{name}" --location-name <имя локации>'
        )
    _location_name, _room_id, _camera = _resolve_room_camera(args, profile, name)
    if process_alive(profile.get("agentPid"), AGENT_MARKER):
        raise LauncherError(
            f"агент «{name}» уже запущен (pid={profile['agentPid']}); используйте --restart"
        )
    return run_agent(name, device_id, args)


def cmd_restart(args: argparse.Namespace, name: str, device_id: str) -> int:
    if get_profile(name) is None:
        raise LauncherError(
            f"профиль «{name}» не найден; сначала выполните "
            f'--new --name "{name}" --location-name <имя локации>'
        )
    stopped = stop_profile(name)
    if stopped:
        pretty = ", ".join(f"{key}={pid}" for key, pid in stopped)
        print(f"[edge] остановлены процессы: {pretty}")
    else:
        print("[edge] живых процессов не было")
    return cmd_start(args, name, device_id)


def cmd_camera(args: argparse.Namespace, name: str, device_id: str) -> int:
    profile = get_profile(name)
    if profile is None:
        raise LauncherError(
            f"профиль «{name}» не найден; сначала выполните "
            f'--new --name "{name}" --location-name <имя локации>'
        )

    other = find_live_emulator(exclude=name)
    if other is not None:
        raise LauncherError(
            f"камера уже используется профилем «{other}»; "
            "одновременно можно запускать только один recognize-эмулятор"
        )

    location_name, _room_id, camera = _resolve_room_camera(args, profile, name)

    if not process_alive(profile.get("agentPid"), AGENT_MARKER):
        print("[edge] агент не запущен — поднимаю Mercure-слушателя")
        proc = spawn_detached(agent_command(name, device_id, args))
        time.sleep(0.6)
        if proc.poll() is not None:
            raise LauncherError(
                "не удалось запустить Mercure-слушателя (проверьте, что хаб запущен)"
            )
        set_pid(name, "agentPid", proc.pid)
        print(f"[edge] агент запущен (pid={proc.pid}, device={device_id})")
    else:
        print(f"[edge] агент уже работает (pid={profile['agentPid']})")

    print("[edge] запуск эмулятора камеры (q — выход)")
    code = run_foreground(
        emulator_command(location_name, camera, args.api_url),
        on_start=lambda pid: set_pid(name, "emulatorPid", pid),
        on_exit=lambda: set_pid(name, "emulatorPid", None),
    )

    if code == CAMERA_UNAVAILABLE_EXIT:
        print(
            "[edge] камера занята или недоступна; агент продолжает работать",
            file=sys.stderr,
        )
    elif code >= 128:
        # Процесс остановлен сигналом (Ctrl+C / --restart) — это штатно.
        pass
    elif code != 0:
        print(f"[edge] identify_emulator завершился с кодом {code}", file=sys.stderr)
    return code


# ---------------------------------------------------------------- CLI

def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Единый launcher виртуального edge-устройства (камера + Mercure).",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--new", action="store_true", help="создать профиль и запустить агента")
    mode.add_argument("--start", action="store_true", help="запустить агента по профилю")
    mode.add_argument("--restart", action="store_true", help="убить процессы профиля и запустить агента")

    parser.add_argument("--name", required=True, help="имя устройства (видно в админке)")
    parser.add_argument(
        "--location-name",
        default=None,
        help="имя локации (обязательно для --new); UUID берётся из backend",
    )
    parser.add_argument("--camera", type=int, default=None, help="индекс камеры OpenCV (по умолчанию 0)")
    parser.add_argument("--api-url", default=DEFAULT_API_URL, help="адрес backend")
    parser.add_argument("--hub", default=DEFAULT_HUB, help="URL Mercure Hub")
    parser.add_argument("--secret", default=DEFAULT_SECRET, help="MERCURE_JWT_KEY")
    parser.add_argument("--heartbeat", type=float, default=5.0, help="интервал heartbeat, сек")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    name = args.name.strip()
    if not name:
        print("[edge] ошибка: --name не может быть пустым", file=sys.stderr)
        return 1

    device_id = device_id_for(name)

    try:
        if args.new:
            return cmd_new(args, name, device_id)
        if args.restart:
            return cmd_restart(args, name, device_id)
        if args.start:
            return cmd_start(args, name, device_id)
        return cmd_camera(args, name, device_id)
    except LauncherError as exc:
        print(f"[edge] ошибка: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
