import { FaceDetector, FilesetResolver } from "https://esm.sh/@mediapipe/tasks-vision@latest";
import { renderAlignedCrop } from "./align.js";

// Порог уверенности детектора, ниже которого лицо игнорируется.
const MIN_FACE_SCORE = 0.5;
// Минимальная высота лица относительно кадра — иначе кроп будет мыльным.
const MIN_FACE_HEIGHT_RATIO = 0.25;
// Сколько миллисекунд нужно удерживать ракурс перед снимком.
const HOLD_MS = 1000;
// Сглаживание отрисовки рамки и ключевых точек (только UX, детект не меняется).
const DISPLAY_SMOOTHING = 0.25;
// Скачок больше этой доли ширины рамки — реальное движение, а не дрожание.
const DISPLAY_SNAP_RATIO = 0.3;

// Границы ракурсов по проекции носа на линию глаз (0 — нос у левого глаза,
// 1 — у правого).
const YAW_LEFT = 0.72;
const YAW_RIGHT = 0.24;
const YAW_FRONT_MIN = 0.4;
const YAW_FRONT_MAX = 0.6;

// Куда отправляются собранные кропы.
const UPLOAD_URL = "/register";

// Ракурсы заданы относительно человека перед камерой: превью зеркалится,
// поэтому «влево» — это поворот головы в свою левую сторону.
// По сырому кадру такой поворот даёт yaw <= YAW_RIGHT.
const TARGETS = [
  {
    id: "front",
    label: "Анфас",
    hint: "Смотрите прямо в камеру",
    test: (yaw) => yaw > YAW_FRONT_MIN && yaw < YAW_FRONT_MAX,
  },
  {
    id: "left",
    label: "Вид слева",
    hint: "Поверните голову влево",
    test: (yaw) => yaw <= YAW_RIGHT,
  },
  {
    id: "right",
    label: "Вид справа",
    hint: "Поверните голову вправо",
    test: (yaw) => yaw >= YAW_LEFT,
  },
];

const video = document.getElementById("video");
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");

const statusEl = document.getElementById("status");
const yawMarker = document.getElementById("yaw-marker");
const nameInput = document.getElementById("name");
const submitButton = document.getElementById("submit");
const resetButton = document.getElementById("reset");
const uploadStatusEl = document.getElementById("upload-status");
const slotElements = [...document.querySelectorAll("[data-target]")];

// Снимки: {blob, yaw} или null. Ключи совпадают с id ракурсов.
const shots = { front: null, left: null, right: null };
// Состояние текущего кадра для отрисовки и логики удержания.
const frameState = {
  faces: [],
  face: null,
  yaw: null,
  candidate: null,
  holdProgress: 0,
};
// Удержание ракурса: какой ракурс держим и с какого момента.
let hold = { targetId: null, startedAt: 0 };
// Сглаженные координаты главного лица — используются только для отрисовки.
let displayFace = null;
let lastVideoTime = -1;
let lastDetectTimestamp = 0;
let uploading = false;
let activeTargetId = null;
let cycleToken = 0;

/**
 * Показывает подсказку над видео.
 * @param {string} text текст подсказки
 * @param {"info"|"warn"|"error"|"ok"|"progress"} [kind] стиль плашки
 */
function setStatus(text, kind = "info") {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
}

/**
 * Показывает результат отправки на сервер.
 * @param {string} text текст сообщения
 * @param {"info"|"ok"|"error"} [kind] стиль сообщения
 */
function setUploadStatus(text, kind = "info") {
  uploadStatusEl.textContent = text;
  uploadStatusEl.dataset.kind = kind;
}

/**
 * Проверяет, есть ли валидный кроп для ракурса.
 * @param {{id: string}} target ракурс
 * @returns {boolean} true, если кроп уже собран
 */
function isReady(target) {
  return Boolean(shots[target.id]?.blob);
}

/**
 * Проверяет, собраны ли все три валидных кропа.
 * @returns {boolean} true, если можно отправлять на сервер
 */
function isComplete() {
  return TARGETS.every(isReady);
}

/**
 * Сбрасывает прогресс удержания ракурса.
 */
function resetHold() {
  hold = { targetId: null, startedAt: 0 };
}

/**
 * Отбирает валидные детекции и выбирает самое крупное лицо в кадре.
 * @param {Array|undefined} detections результат detectForVideo
 * @returns {{faces: Array, face: Object|null}} все валидные лица и главное лицо
 */
function findFace(detections) {
  const faces = (detections ?? []).filter(
    (face) => (face.categories?.[0]?.score ?? 0) >= MIN_FACE_SCORE,
  );
  if (faces.length === 0) {
    return { faces, face: null };
  }
  const area = (face) =>
    (face.boundingBox?.width ?? 0) * (face.boundingBox?.height ?? 0);
  const face = faces.reduce((best, current) =>
    area(current) > area(best) ? current : best,
  );
  return { faces, face };
}

/**
 * Считает yaw как проекцию носа на линию глаз: 0.5 — анфас, к 1/0 — поворот.
 * @param {Object} face детекция лица MediaPipe
 * @returns {number|null} значение yaw или null, если точек недостаточно
 */
function computeYaw(face) {
  const keypoints = face.keypoints;
  if (!keypoints || keypoints.length < 3) {
    return null;
  }
  const [rightEye, leftEye, nose] = keypoints;
  const ex = rightEye.x - leftEye.x;
  const ey = rightEye.y - leftEye.y;
  const eyeLengthSq = ex * ex + ey * ey;
  if (eyeLengthSq < 1e-6) {
    return null;
  }
  const vx = nose.x - leftEye.x;
  const vy = nose.y - leftEye.y;
  return (vx * ex + vy * ey) / eyeLengthSq;
}

/**
 * Подбирает цвет рамки лица по текущему ракурсу.
 * @param {number|null} yaw значение yaw
 * @returns {string} CSS-цвет
 */
function yawColor(yaw) {
  if (yaw === null) {
    return "#fbbf24";
  }
  if (yaw >= YAW_LEFT || yaw <= YAW_RIGHT) {
    return "#39d705";
  }
  if (yaw > YAW_FRONT_MIN && yaw < YAW_FRONT_MAX) {
    return "#ffffff";
  }
  return "#fb923c";
}

/**
 * Возвращает подсказку для следующего несобранного ракурса.
 * @param {number|null} yaw текущий ракурс
 * @returns {string} текст подсказки
 */
function nextTargetHint(yaw) {
  const remaining = TARGETS.filter((target) => !isReady(target));
  if (remaining.length === 0) {
    return "Все три ракурса готовы — можно отправлять";
  }
  const find = (id) => remaining.find((target) => target.id === id);
  if (yaw === null) {
    return remaining[0].hint;
  }
  // Подсказываем продолжать поворот в ту сторону, куда голова уже смотрит.
  if (yaw < YAW_FRONT_MIN) {
    return (find("left") ?? find("front") ?? find("right")).hint;
  }
  if (yaw > YAW_FRONT_MAX) {
    return (find("right") ?? find("front") ?? find("left")).hint;
  }
  return (find("front") ?? remaining[0]).hint;
}

/**
 * Сглаживает координаты рамки и ключевых точек главного лица для отрисовки.
 * Детекция, yaw и съёмка кропа продолжают использовать сырые значения,
 * поэтому сглаживание влияет только на внешний вид оверлея.
 * @param {Object|null} face главное лицо в кадре
 */
function updateDisplayFace(face) {
  if (!face?.boundingBox || !face.keypoints) {
    displayFace = null;
    return;
  }

  const rawBox = face.boundingBox;
  const rawKeypoints = face.keypoints;

  if (!displayFace) {
    displayFace = {
      boundingBox: { ...rawBox },
      keypoints: rawKeypoints.map(({ x, y }) => ({ x, y })),
    };
    return;
  }

  // Большой скачок — это движение человека, его сглаживать не нужно.
  const jump = Math.hypot(
    rawBox.originX - displayFace.boundingBox.originX,
    rawBox.originY - displayFace.boundingBox.originY,
  );
  const alpha =
    jump > Math.max(displayFace.boundingBox.width, 1) * DISPLAY_SNAP_RATIO
      ? 1
      : DISPLAY_SMOOTHING;

  for (const key of ["originX", "originY", "width", "height"]) {
    displayFace.boundingBox[key] +=
      (rawBox[key] - displayFace.boundingBox[key]) * alpha;
  }

  // Число точек у детектора стабильно, но на всякий случай сверяем длину.
  if (displayFace.keypoints.length !== rawKeypoints.length) {
    displayFace.keypoints = rawKeypoints.map(({ x, y }) => ({ x, y }));
    return;
  }
  displayFace.keypoints.forEach((point, index) => {
    point.x += (rawKeypoints[index].x - point.x) * alpha;
    point.y += (rawKeypoints[index].y - point.y) * alpha;
  });
}

/**
 * Разбирает текущий кадр: валидирует лицо, считает yaw, обновляет прогресс
 * удержания и делает снимок, когда ракурс удержан HOLD_MS миллисекунд.
 * @param {Array|undefined} detections результат detectForVideo
 */
function evaluateFrame(detections) {
  const { faces, face } = findFace(detections);
  frameState.faces = faces;
  frameState.face = face;
  frameState.yaw = face ? computeYaw(face) : null;
  frameState.candidate = null;
  frameState.holdProgress = 0;
  const yaw = frameState.yaw;

  updateDisplayFace(face);

  // Маркер тоже ведём по сглаженным точкам, логика ниже остаётся на сырых.
  const displayYaw = displayFace ? computeYaw(displayFace) : null;
  if (displayYaw !== null) {
    yawMarker.style.left = `${Math.min(Math.max(displayYaw, 0), 1) * 100}%`;
  } else {
    yawMarker.style.left = "50%";
  }

  if (!face || yaw === null) {
    resetHold();
    setStatus("Лицо не найдено — встаньте перед камерой", "warn");
    return;
  }

  if (faces.length > 1) {
    resetHold();
    setStatus("В кадре несколько лиц — останьтесь один", "warn");
    return;
  }

  const faceHeight = face.boundingBox?.height ?? 0;
  if (faceHeight < canvas.height * MIN_FACE_HEIGHT_RATIO) {
    resetHold();
    setStatus("Подойдите ближе к камере", "warn");
    return;
  }

  if (isComplete()) {
    resetHold();
    setStatus("Все три ракурса готовы — можно отправлять", "ok");
    return;
  }

  const target = TARGETS.find((item) => !shots[item.id] && item.test(yaw));
  if (!target) {
    resetHold();
    setStatus(nextTargetHint(yaw), "info");
    return;
  }

  const now = performance.now();
  if (hold.targetId !== target.id) {
    hold = { targetId: target.id, startedAt: now };
  }
  const elapsed = now - hold.startedAt;
  const progress = Math.min(elapsed / HOLD_MS, 1);

  frameState.candidate = target;
  frameState.holdProgress = progress;

  if (elapsed >= HOLD_MS) {
    resetHold();
    captureShot(target, face);
    return;
  }

  setStatus(
    `Держите: ${target.label} — ${(progress * 100).toFixed(0)}%`,
    "progress",
  );
}

/**
 * Делает выровненный кроп 112×112 и сохраняет его в слот ракурса.
 * @param {{id: string, label: string}} target ракурс
 * @param {Object} face детекция лица, по которой строится кроп
 */
async function captureShot(target, face) {
  if (shots[target.id]) {
    return;
  }

  const cropCanvas = document.createElement("canvas");
  if (!renderAlignedCrop(video, face.keypoints, cropCanvas)) {
    setStatus("Не удалось выровнять лицо — попробуйте ещё раз", "warn");
    return;
  }

  const yaw = frameState.yaw;
  // Помечаем слот сразу, чтобы не снять его повторно, пока идёт toBlob.
  shots[target.id] = { pending: true, yaw };
  refreshSlots();

  const blob = await new Promise((resolve) =>
    cropCanvas.toBlob(resolve, "image/jpeg", 0.95),
  );

  // Пока шёл toBlob, слот могли сбросить (кнопка «Сбросить»).
  if (!shots[target.id]?.pending) {
    return;
  }

  if (!blob) {
    shots[target.id] = null;
    refreshSlots();
    setStatus("Не удалось сохранить снимок — попробуйте ещё раз", "warn");
    return;
  }

  shots[target.id] = { blob, yaw };
  refreshSlots();
  setStatus(`Снимок «${target.label}» сохранён. ${nextTargetHint(null)}`, "ok");
}

/**
 * Обновляет индикаторы ракурсов: красный — кропа нет, зелёный — готов.
 */
function refreshSlots() {
  for (const element of slotElements) {
    const targetId = element.dataset.target;
    const shot = shots[targetId];
    element.classList.toggle("ready", Boolean(shot?.blob));
  }

  syncActiveSlot();

  submitButton.disabled = uploading || !isComplete();
}

/**
 * Подсвечивает ракурс, который сейчас удерживается.
 */
function syncActiveSlot() {
  const nextActive = frameState.candidate?.id ?? null;
  if (nextActive === activeTargetId) {
    return;
  }
  for (const element of slotElements) {
    element.classList.toggle("active", element.dataset.target === nextActive);
  }
  activeTargetId = nextActive;
}

/**
 * Рисует текущий кадр с оверлеем: рамка лица, глаза, линия взгляда и
 * прогресс удержания ракурса.
 */
function drawScene() {
  if (!video.videoWidth || !video.videoHeight) {
    return;
  }
  if (
    canvas.width !== video.videoWidth ||
    canvas.height !== video.videoHeight
  ) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  ctx.lineWidth = Math.max(3, canvas.width / 400);

  for (const face of frameState.faces) {
    const isMain = face === frameState.face;
    // Главное лицо рисуем по сглаженным координатам, остальных — как есть.
    const display = isMain && displayFace ? displayFace : face;
    const { boundingBox, keypoints } = display;
    if (!boundingBox || !keypoints || keypoints.length < 4) {
      continue;
    }
    const { originX, originY, width, height } = boundingBox;

    const yaw = computeYaw(display);
    const color = isMain ? yawColor(yaw) : "#fbbf24";
    ctx.strokeStyle = color;

    // Общий контур лица.
    ctx.strokeRect(originX, originY, width, height);

    const [rightEye, leftEye, nose] = keypoints;
    // Глаза.
    const eyeSize = Math.max(12, canvas.width / 90);
    for (const eye of [rightEye, leftEye]) {
      ctx.strokeRect(
        eye.x * canvas.width - eyeSize / 2,
        eye.y * canvas.height - eyeSize / 2,
        eyeSize,
        eyeSize,
      );
    }

    // Линия глаз.
    ctx.beginPath();
    ctx.moveTo(rightEye.x * canvas.width, rightEye.y * canvas.height);
    ctx.lineTo(leftEye.x * canvas.width, leftEye.y * canvas.height);
    ctx.stroke();

    // Проекция носа на линию глаз.
    ctx.beginPath();
    ctx.moveTo(nose.x * canvas.width, nose.y * canvas.height);
    const eyesOrd = (rightEye.y + leftEye.y) / 2;
    ctx.lineTo(nose.x * canvas.width, eyesOrd * canvas.height);
    ctx.stroke();

    // Прогресс удержания ракурса.
    if (isMain && frameState.holdProgress > 0) {
      ctx.fillStyle = color;
      ctx.fillRect(
        originX,
        originY,
        width * frameState.holdProgress,
        Math.max(4, height * 0.03),
      );
    }
  }
}

/**
 * Запускает детектор на текущем кадре видео.
 * @param {FaceDetector} model загруженная модель
 * @returns {Array|undefined} список детекций лица
 */
function detect(model) {
  if (!video.videoWidth || !video.videoHeight) {
    return undefined;
  }
  // Время для детектора должно строго возрастать.
  const timestamp = Math.max(performance.now(), lastDetectTimestamp + 1);
  lastDetectTimestamp = timestamp;
  return model.detectForVideo(video, timestamp).detections;
}

/**
 * Главный цикл: на каждом новом кадре запускает детект и перерисовывает сцену.
 * @param {FaceDetector|null} model загруженная модель или null
 * @param {number} token номер поколения цикла для остановки старых циклов
 */
function cycle(model, token) {
  if (token !== cycleToken) {
    return;
  }
  if (video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    // Нет модели или нового кадра — нет детекта, только перерисовка.
    if (model) {
      evaluateFrame(detect(model));
    }
    syncActiveSlot();
  }
  drawScene();
  requestAnimationFrame(() => cycle(model, token));
}

/**
 * Запускает новый цикл отрисовки и останавливает предыдущий.
 * @param {FaceDetector|null} model загруженная модель или null
 */
function restartCycle(model) {
  cycleToken += 1;
  lastVideoTime = -1;
  requestAnimationFrame(() => cycle(model, cycleToken));
}

/**
 * Загружает модель FaceDetector из MediaPipe.
 * @returns {Promise<FaceDetector>} готовая модель
 */
function startModel() {
  setStatus("Загрузка модели…", "info");
  return FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm",
  ).then((wasmFiles) =>
    FaceDetector.createFromOptions(wasmFiles, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
      },
      runningMode: "VIDEO",
    }),
  );
}

/**
 * Запрашивает камеру, дожидается первого кадра и подгоняет размеры канваса
 * под разрешение видео.
 */
async function startCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    },
  });
  video.srcObject = stream;
  await new Promise((resolve) => {
    if (video.readyState >= 2) {
      resolve();
      return;
    }
    video.addEventListener("loadeddata", resolve, { once: true });
  });
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  // Пропорции видео нужны CSS, чтобы канвас занимал 80% высоты экрана.
  document.documentElement.style.setProperty(
    "--video-aspect",
    (video.videoWidth / video.videoHeight).toFixed(4),
  );
}

/**
 * Отправляет ФИО и три кропа на сервер в multipart/form-data.
 */
async function submitShots() {
  if (uploading || !isComplete()) {
    return;
  }
  uploading = true;
  refreshSlots();
  setUploadStatus("Отправка…", "info");

  const form = new FormData();
  const fio = nameInput.value.trim();
  const parts = fio.split(/\s+/).filter(Boolean);
  if (parts.length < 2) {
    setUploadStatus("Введите имя и фамилию", "error");
    uploading = false;
    refreshSlots();
    return;
  }
  // Отправляем только два первых слова: фамилия, имя. Остальные игнорируются.
  const surname = parts[0];
  const name = parts[1];
  form.append("name", name);
  form.append("surname", surname);
  // TARGETS порядок: front, left, right -> crop1, crop2, crop3
  TARGETS.forEach((target, i) => {
    form.append(`crop${i + 1}`, shots[target.id].blob, `crop${i + 1}.jpg`);
  });

  try {
    const response = await fetch(UPLOAD_URL, { method: "POST", body: form });
    if (!response.ok) {
      throw new Error(`сервер ответил ${response.status}`);
    }
    setUploadStatus("Снимки отправлены на сервер", "ok");
  } catch (error) {
    console.error("Не удалось отправить снимки:", error);
    setUploadStatus(`Не удалось отправить: ${error.message}`, "error");
  } finally {
    uploading = false;
    refreshSlots();
  }
}

/**
 * Сбрасывает все снимки и прогресс, возвращает форму в исходное состояние.
 */
function resetAll() {
  for (const target of TARGETS) {
    shots[target.id] = null;
  }
  resetHold();
  refreshSlots();
  setUploadStatus("");
  setStatus("Готово к съёмке", "info");
}

submitButton.addEventListener("click", submitShots);
resetButton.addEventListener("click", resetAll);

refreshSlots();

try {
  const [model] = await Promise.all([startModel(), startCamera()]);
  setStatus("Готово к съёмке", "info");
  restartCycle(model);
} catch (error) {
  console.error(error);
  setStatus(`Ошибка: ${error.message}`, "error");
}
