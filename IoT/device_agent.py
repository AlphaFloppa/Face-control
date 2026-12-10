#!/usr/bin/env python3
"""
Агент IoT-устройства: обнаружение и пинг через Mercure.

Устройство само открывает исходящее SSE-соединение к Mercure Hub.
IP устройства серверу не нужен и нигде не хранится.

Топики:
  /devices/heartbeat          — агент каждые N секунд сообщает, что он жив;
                                по этим событиям админка строит список устройств.
  /devices/{id}/commands      — агент слушает команды (ping).
  /devices/{id}/telemetry     — агент публикует ответ pong.

Запуск:
    python3 IoT/device_agent.py --device-id d1
    python3 IoT/device_agent.py --device-id d2 --name "Камера в библиотеке"

Зависимости: только стандартная библиотека.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import socket
import sys
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def make_jwt(secret: str, claims: dict) -> str:
    header = {"alg": "HS256", "typ": "JWT"}
    enc_header = b64url(json.dumps(header, separators=(",", ":")).encode())
    enc_payload = b64url(json.dumps(claims, separators=(",", ":")).encode())
    signing_input = f"{enc_header}.{enc_payload}".encode()
    signature = hmac.new(secret.encode(), signing_input, hashlib.sha256).digest()
    return f"{enc_header}.{enc_payload}.{b64url(signature)}"


def publish(hub: str, token: str, topic: str, payload: dict) -> None:
    body = urllib.parse.urlencode(
        {"topic": topic, "data": json.dumps(payload, separators=(",", ":"))}
    ).encode()
    request = urllib.request.Request(
        hub,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Authorization": f"Bearer {token}",
        },
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        response.read()


def subscribe(hub: str, token: str, topic: str):
    """Бесконечно читает SSE-поток и отдаёт распарсенные события (dict)."""
    url = f"{hub}?topic={urllib.parse.quote(topic, safe='')}&authorization={urllib.parse.quote(token, safe='')}"
    request = urllib.request.Request(url, headers={"Accept": "text/event-stream"})
    with urllib.request.urlopen(request, timeout=120) as response:
        data_lines: list[str] = []
        while True:
            raw = response.readline()
            if not raw:
                return
            line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            if line == "":
                if data_lines:
                    try:
                        yield json.loads("\n".join(data_lines))
                    except json.JSONDecodeError:
                        pass
                    data_lines = []
                continue
            if line.startswith("data:"):
                data_lines.append(line[5:].lstrip())


def heartbeat_loop(hub: str, token: str, device_id: str, name: str, interval: float, stop: threading.Event) -> None:
    while not stop.is_set():
        try:
            publish(hub, token, "/devices/heartbeat", {
                "type": "heartbeat",
                "deviceId": device_id,
                "name": name,
                "host": socket.gethostname(),
                "ts": datetime.now(timezone.utc).isoformat(),
            })
        except Exception as exc:  # noqa: BLE001 - демонстрационный агент
            print(f"[agent] heartbeat failed: {exc}", flush=True)
        stop.wait(interval)


def main() -> int:
    parser = argparse.ArgumentParser(description="IoT device agent (Mercure heartbeat/ping)")
    parser.add_argument("--device-id", default="d1")
    parser.add_argument("--name", default=None, help="Человекочитаемое имя устройства")
    parser.add_argument("--hub", default="http://127.0.0.1:3000/.well-known/mercure")
    parser.add_argument("--secret", default="dev-mercure-secret-change-me-32-bytes-min")
    parser.add_argument("--heartbeat", type=float, default=5.0, help="Интервал heartbeat, сек")
    args = parser.parse_args()

    device_id = args.device_id
    name = args.name or device_id
    commands_topic = f"/devices/{device_id}/commands"
    telemetry_topic = f"/devices/{device_id}/telemetry"

    token = make_jwt(args.secret, {
        "mercure": {
            "publish": ["/devices/heartbeat", telemetry_topic],
            "subscribe": [commands_topic],
        }
    })

    print(f"[agent] device={device_id} name={name} hub={args.hub}", flush=True)
    print(f"[agent] listen {commands_topic}", flush=True)

    stop = threading.Event()
    threading.Thread(
        target=heartbeat_loop,
        args=(args.hub, token, device_id, name, args.heartbeat, stop),
        daemon=True,
    ).start()

    try:
        while True:
            try:
                for event in subscribe(args.hub, token, commands_topic):
                    if event.get("type") != "ping":
                        continue
                    request_id = event.get("requestId")
                    received = time.monotonic()
                    print(f"[agent] ping requestId={request_id}", flush=True)

                    publish(args.hub, token, telemetry_topic, {
                        "type": "pong",
                        "deviceId": device_id,
                        "name": name,
                        "requestId": request_id,
                        "ts": datetime.now(timezone.utc).isoformat(),
                        "host": socket.gethostname(),
                    })
                    print(f"[agent] pong sent in {(time.monotonic() - received) * 1000:.1f} ms", flush=True)
            except Exception as exc:  # noqa: BLE001
                print(f"[agent] reconnecting: {exc}", flush=True)
                time.sleep(2)
    except KeyboardInterrupt:
        stop.set()
        print("[agent] stopped", flush=True)
        return 0


if __name__ == "__main__":
    sys.exit(main())
