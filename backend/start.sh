#!/usr/bin/env bash
set -euo pipefail

BACKEND_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$BACKEND_DIR")"

PYTHON_PORT=8001
SYMFONY_PORT=8000
PYTHON_SERVER_PID=""
SYMFONY_PID=""

echo "================================================"
echo "  Face Control — запуск серверов для тестирования"
echo "================================================"
echo ""

# Функция очистки при выходе
cleanup() {
  echo ""
  echo "Остановка серверов..."
  if [[ -n "${PYTHON_SERVER_PID:-}" ]]; then
    kill "$PYTHON_SERVER_PID" 2>/dev/null || true
    echo "  Python сервер остановлен (PID $PYTHON_SERVER_PID)"
  fi
  if [[ -n "${SYMFONY_PID:-}" ]]; then
    kill "$SYMFONY_PID" 2>/dev/null || true
    echo "  Symfony сервер остановлен (PID $SYMFONY_PID)"
  fi
  exit 0
}
trap cleanup INT TERM

# Проверка модели ArcFace
MODEL_PATH="$PROJECT_DIR/models/arcface.onnx"
if [[ ! -f "$MODEL_PATH" ]]; then
  echo "ОШИБКА: Модель не найдена: $MODEL_PATH"
  exit 1
fi

# Запуск Python HTTP-сервера (ArcFace ONNX)
echo "-> Запуск Python сервера эмбеддингов на порту $PYTHON_PORT..."
cd "$PROJECT_DIR"
ARCFACE_MODEL="$MODEL_PATH" ARCFACE_PORT="$PYTHON_PORT" \
  nohup python3 -m uvicorn python.arcface_server:app \
    --host 127.0.0.1 --port "$PYTHON_PORT" > /tmp/facecontrol_python.log 2>&1 &
PYTHON_SERVER_PID=$!
echo "  PID: $PYTHON_SERVER_PID"

# Ждём готовности Python сервера
echo "   Ожидание готовности Python сервера..."
for i in $(seq 1 30); do
  if curl -sf http://127.0.0.1:$PYTHON_PORT/health > /dev/null 2>&1; then
    echo "   Python сервер готов."
    break
  fi
  sleep 1
done

if ! curl -sf http://127.0.0.1:$PYTHON_PORT/health > /dev/null 2>&1; then
  echo "   ОШИБКА: Python сервер не запустился за 30 секунд. Смотрите /tmp/facecontrol_python.log"
fi

# Запуск Symfony сервера
echo ""
echo "-> Запуск Symfony сервера на порту $SYMFONY_PORT..."
cd "$BACKEND_DIR"

export DATABASE_DSN="${DATABASE_DSN:-pgsql:host=127.0.0.1;port=5432;dbname=facecontrol}"
export DATABASE_USER="${DATABASE_USER:-facecontrol}"
export DATABASE_PASSWORD="${DATABASE_PASSWORD:-facecontrol}"
export PYTHON_EMBEDDING_SERVER_URL="http://127.0.0.1:$PYTHON_PORT"

nohup php -S 127.0.0.1:$SYMFONY_PORT -t public > /tmp/facecontrol_symfony.log 2>&1 &
SYMFONY_PID=$!
echo "  PID: $SYMFONY_PID"

# Ждём готовности Symfony
echo "   Ожидание готовности Symfony сервера..."
for i in $(seq 1 30); do
  if curl -sf http://127.0.0.1:$SYMFONY_PORT/api/users > /dev/null 2>&1; then
    echo "   Symfony сервер готов."
    break
  fi
  sleep 1
done

if ! curl -sf http://127.0.0.1:$SYMFONY_PORT/api/users > /dev/null 2>&1; then
  echo "   ОШИБКА: Symfony сервер не запустился за 30 секунд. Смотрите /tmp/facecontrol_symfony.log"
fi

echo ""
echo "================================================"
echo "  Оба сервера запущены:"
echo "    Symfony бэкенд:  http://127.0.0.1:$SYMFONY_PORT"
echo "    Python эмбеддинги: http://127.0.0.1:$PYTHON_PORT"
echo "    Фронтенд:        открыть frontend/index.html в браузере"
echo ""
echo "  Роут регистрации:  POST http://127.0.0.1:$SYMFONY_PORT/register"
echo "  Роут списка:       GET  http://127.0.0.1:$SYMFONY_PORT/api/users"
echo ""
echo "  Нажмите Ctrl+C для остановки обоих серверов."
echo "================================================"

# Ждём бесконечно (скрипт удерживает процессы)
wait
