// Выравнивание лица под вход ArcFace: кроп 112x112 по 5 точкам.
// Референсный шаблон из insightface (arcface_src, image_size = 112).

export const CROP_SIZE = 112;

export const ARCFACE_TEMPLATE = [
  [38.2946, 51.6963], // глаз слева на изображении
  [73.5318, 51.5014], // глаз справа на изображении
  [56.0252, 71.7366], // кончик носа
  [41.5493, 92.3655], // левый (на изображении) угол рта
  [70.7299, 92.2041], // правый (на изображении) угол рта
];

// Ширина рта относительно расстояния между глазами в шаблоне ArcFace.
const MOUTH_HALF_WIDTH = (70.7299 - 41.5493) / 2 / (73.5318 - 38.2946);

/**
 * Переводит нормализованную точку MediaPipe в пиксели кадра.
 * @param {{x: number, y: number}} keypoint точка с координатами 0..1
 * @param {number} width ширина кадра в пикселях
 * @param {number} height высота кадра в пикселях
 * @returns {{x: number, y: number}} точка в пикселях
 */
function toPixel(keypoint, width, height) {
  return { x: keypoint.x * width, y: keypoint.y * height };
}

/**
 * Собирает 5 точек для выравнивания из keypoints BlazeFace
 * (right eye, left eye, nose tip, mouth center, right ear, left ear).
 * Углы рта детектор не отдаёт, поэтому они оцениваются вдоль линии глаз.
 * Возвращает null, если точек недостаточно для устойчивого расчёта.
 */
export function buildSourcePoints(keypoints, width, height) {
  if (!keypoints || keypoints.length < 4) {
    return null;
  }

  const eyeA = toPixel(keypoints[0], width, height);
  const eyeB = toPixel(keypoints[1], width, height);
  const nose = toPixel(keypoints[2], width, height);
  const mouth = toPixel(keypoints[3], width, height);

  // Порядок точек должен совпадать с шаблоном: слева направо по изображению.
  const [eyeLeft, eyeRight] = eyeA.x <= eyeB.x ? [eyeA, eyeB] : [eyeB, eyeA];

  const eyeDx = eyeRight.x - eyeLeft.x;
  const eyeDy = eyeRight.y - eyeLeft.y;
  const eyeDistance = Math.hypot(eyeDx, eyeDy);
  if (!Number.isFinite(eyeDistance) || eyeDistance < 8) {
    return null;
  }

  const ux = eyeDx / eyeDistance;
  const uy = eyeDy / eyeDistance;
  const halfWidth = MOUTH_HALF_WIDTH * eyeDistance;

  return [
    eyeLeft,
    eyeRight,
    nose,
    { x: mouth.x - ux * halfWidth, y: mouth.y - uy * halfWidth },
    { x: mouth.x + ux * halfWidth, y: mouth.y + uy * halfWidth },
  ];
}

/**
 * Подгоняет преобразование подобия (поворот + масштаб + сдвиг)
 * q = [a, -b; b, a] * p + [tx, ty] методом наименьших квадратов.
 * Возвращает null, если точки вырождены.
 */
export function estimateSimilarity(src, dst) {
  if (src.length !== dst.length || src.length < 2) {
    return null;
  }

  let srcMeanX = 0;
  let srcMeanY = 0;
  let dstMeanX = 0;
  let dstMeanY = 0;
  for (let i = 0; i < src.length; i += 1) {
    srcMeanX += src[i].x;
    srcMeanY += src[i].y;
    dstMeanX += dst[i][0];
    dstMeanY += dst[i][1];
  }
  srcMeanX /= src.length;
  srcMeanY /= src.length;
  dstMeanX /= dst.length;
  dstMeanY /= dst.length;

  let numCos = 0;
  let numSin = 0;
  let denominator = 0;
  for (let i = 0; i < src.length; i += 1) {
    const sx = src[i].x - srcMeanX;
    const sy = src[i].y - srcMeanY;
    const dx = dst[i][0] - dstMeanX;
    const dy = dst[i][1] - dstMeanY;
    numCos += sx * dx + sy * dy;
    numSin += sx * dy - sy * dx;
    denominator += sx * sx + sy * sy;
  }

  if (denominator < 1e-6) {
    return null;
  }

  const a = numCos / denominator;
  const b = numSin / denominator;
  const scale = Math.hypot(a, b);
  if (!Number.isFinite(scale) || scale < 1e-6) {
    return null;
  }

  return {
    a,
    b,
    tx: dstMeanX - (a * srcMeanX - b * srcMeanY),
    ty: dstMeanY - (b * srcMeanX + a * srcMeanY),
  };
}

/**
 * Рисует выровненный кроп лица 112x112 из текущего кадра video.
 * Возвращает true, если кроп удалось построить.
 */
export function renderAlignedCrop(video, keypoints, targetCanvas) {
  const source = buildSourcePoints(
    keypoints,
    video.videoWidth,
    video.videoHeight,
  );
  if (source === null) {
    return false;
  }

  const transform = estimateSimilarity(source, ARCFACE_TEMPLATE);
  if (transform === null) {
    return false;
  }

  targetCanvas.width = CROP_SIZE;
  targetCanvas.height = CROP_SIZE;
  const cropCtx = targetCanvas.getContext("2d");
  cropCtx.save();
  cropCtx.imageSmoothingEnabled = true;
  cropCtx.imageSmoothingQuality = "high";
  cropCtx.setTransform(
    transform.a,
    transform.b,
    -transform.b,
    transform.a,
    transform.tx,
    transform.ty,
  );
  cropCtx.drawImage(video, 0, 0);
  cropCtx.restore();
  return true;
}
