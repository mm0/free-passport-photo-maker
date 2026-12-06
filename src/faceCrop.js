// Face detection + passport-proportion crop math.
// Port of detect_face()/auto_crop_to_face() from passport_photo_sheet.py.
//
// Two selectable backends (see state.modelQuality):
//   "fast"     -> FaceDetector (BlazeFace short-range). Gives a bounding box,
//                 same shape as the Python Haar-cascade box, so we reuse the
//                 exact same multiplier heuristics (-0.35h / +0.20h / +0.42h).
//   "accurate" -> FaceLandmarker (full face mesh). Gives real landmarks, so
//                 hairline/chin/eye-line are derived from actual geometry
//                 instead of guessed multipliers on a box.

import { FaceDetector, FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";

const WASM_BASE = `${import.meta.env.BASE_URL}mediapipe-wasm`;

let fileset = null;
let faceDetector = null;
let faceLandmarker = null;

async function getFileset() {
  if (!fileset) fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
  return fileset;
}

async function getFaceDetector() {
  if (faceDetector) return faceDetector;
  const vision = await getFileset();
  faceDetector = await FaceDetector.createFromOptions(vision, {
    baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}models/blaze_face_short_range.tflite` },
    runningMode: "IMAGE",
  });
  return faceDetector;
}

/** True once the model for `quality` is loaded and cached — lets the UI show
 * an accurate "downloading model" vs. "detecting" progress message. */
export function isFaceModelReady(quality) {
  return quality === "accurate" ? !!faceLandmarker : !!faceDetector;
}

/** Explicitly load (and cache) the model for `quality`, without detecting yet. */
export async function loadFaceModel(quality) {
  return quality === "accurate" ? getFaceLandmarker() : getFaceDetector();
}

async function getFaceLandmarker() {
  if (faceLandmarker) return faceLandmarker;
  const vision = await getFileset();
  faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}models/face_landmarker.task` },
    runningMode: "IMAGE",
    numFaces: 1,
  });
  return faceLandmarker;
}

/**
 * Detect the largest/most confident face.
 * Returns { x, y, w, h, eyeY, hairlineY, chinY } in source-image pixel
 * coords, or null if no face found. eyeY/hairlineY/chinY are only precise
 * (landmark-derived) in "accurate" mode; in "fast" mode they're filled in
 * by the same box-multiplier heuristics the Python version uses, applied
 * later in cropToFace() so both backends share one code path there.
 */
export async function detectFace(imgOrCanvas, quality = "fast") {
  if (quality === "accurate") {
    const landmarker = await getFaceLandmarker();
    const result = landmarker.detect(imgOrCanvas);
    const lm = result.faceLandmarks?.[0];
    if (!lm) return null;

    const w = imgOrCanvas.naturalWidth ?? imgOrCanvas.width;
    const h = imgOrCanvas.naturalHeight ?? imgOrCanvas.height;
    const px = (p) => ({ x: p.x * w, y: p.y * h });

    // Landmark indices: 10 = forehead/hairline-ish top, 152 = chin,
    // 33/263 = outer eye corners, 234/454 = left/right face edge (cheeks).
    const top = px(lm[10]);
    const chin = px(lm[152]);
    const leftEye = px(lm[33]);
    const rightEye = px(lm[263]);
    const leftEdge = px(lm[234]);
    const rightEdge = px(lm[454]);

    const xs = lm.map((p) => p.x * w);
    const ys = lm.map((p) => p.y * h);
    const boxX = Math.min(...xs);
    const boxY = Math.min(...ys);
    const boxW = Math.max(...xs) - boxX;
    const boxH = Math.max(...ys) - boxY;

    return {
      x: boxX,
      y: boxY,
      w: boxW,
      h: boxH,
      // Landmark 10 sits at the hairline-adjacent top of forehead already,
      // but real hair extends a bit further up — small heuristic margin,
      // much smaller than the box-multiplier version needs since this is
      // anchored to real geometry, not extrapolated from eyebrow height.
      hairlineY: top.y - 0.22 * boxH,
      chinY: chin.y,
      eyeY: (leftEye.y + rightEye.y) / 2,
      cx: (leftEdge.x + rightEdge.x) / 2,
    };
  }

  const detector = await getFaceDetector();
  const result = detector.detect(imgOrCanvas);
  const dets = result.detections;
  if (!dets || dets.length === 0) return null;

  // Largest box wins, same tie-break as the Python version.
  dets.sort((a, b) => b.boundingBox.width * b.boundingBox.height - a.boundingBox.width * a.boundingBox.height);
  const box = dets[0].boundingBox;
  const { originX: x, originY: y, width: w, height: h } = box;

  return {
    x,
    y,
    w,
    h,
    // Was -0.35h — real-world testing showed hair getting clipped by
    // default (fine once dragged up manually), meaning this margin was too
    // tight for typical hair volume. Erring toward more headroom is the
    // safer default: too much is a one-drag fix, too little crops hair off.
    hairlineY: y - 0.5 * h,
    chinY: y + h + 0.2 * h,
    eyeY: y + 0.42 * h,
    cx: x + w / 2,
  };
}

/**
 * Crop framed per passport-photo proportions for `spec` (see formats.js):
 * head (hairline-to-chin) fills spec.headIn of the photo height, eyes sit
 * spec.eyeLineIn up from the bottom edge. Clamp-and-warn logic ported from
 * auto_crop_to_face().
 *
 * Returns { box: {x,y,w,h}, warning: string|null }.
 */
export function cropToFace(face, imgW, imgH, spec) {
  const aspect = spec.wIn / spec.hIn;
  const headHeightPx = face.chinY - face.hairlineY;
  let cropH = headHeightPx / (spec.headIn / spec.hIn);

  let warning = null;
  const maxH = Math.min(imgH, imgW / aspect);
  if (cropH > maxH) {
    cropH = maxH;
    const actualHeadFrac = headHeightPx / cropH;
    if (actualHeadFrac > spec.headMax / spec.hIn) {
      warning =
        "Not enough surrounding image to frame the head at the target size with headroom/shoulder " +
        `margin — the source photo is already tightly cropped on the face (${imgW}x${imgH}px). ` +
        "Result may look over-zoomed with the head too large in frame. Retake with the camera " +
        "farther back for a better result.";
    }
  }
  const cropW = cropH * aspect;

  const targetEyeFracFromTop = 1 - spec.eyeLineIn / spec.hIn;
  let cropTop = face.eyeY - targetEyeFracFromTop * cropH;
  let cropLeft = face.cx - cropW / 2;

  cropLeft = Math.max(0, Math.min(cropLeft, imgW - cropW));
  cropTop = Math.max(0, Math.min(cropTop, imgH - cropH));

  return {
    box: { x: Math.round(cropLeft), y: Math.round(cropTop), w: Math.round(cropW), h: Math.round(cropH) },
    warning,
  };
}

/** Draw imgOrCanvas cropped to `box` onto a new canvas `outH` px tall (width follows the box aspect). */
export function drawCrop(imgOrCanvas, box, outH) {
  const out = document.createElement("canvas");
  out.height = outH;
  out.width = Math.round((outH * box.w) / box.h);
  const ctx = out.getContext("2d");
  ctx.drawImage(imgOrCanvas, box.x, box.y, box.w, box.h, 0, 0, out.width, out.height);
  return out;
}

/** Plain center-crop at `aspect` (w/h), no face detection — fallback path. */
export function centerCropBox(imgW, imgH, aspect = 1) {
  const h = Math.min(imgH, imgW / aspect);
  const w = h * aspect;
  return { x: Math.round((imgW - w) / 2), y: Math.round((imgH - h) / 2), w: Math.round(w), h: Math.round(h) };
}

/**
 * Derive the box for another aspect from the user-adjusted primary box, by
 * applying the same shift/zoom the user made relative to the auto boxes.
 */
export function deriveBox(primary, autoPrimary, autoOther, imgW, imgH) {
  const k = primary.h / autoPrimary.h;
  const aspect = autoOther.w / autoOther.h;
  let h = Math.min(autoOther.h * k, imgH, imgW / aspect);
  let w = h * aspect;
  const cx = autoOther.x + autoOther.w / 2 + (primary.x + primary.w / 2 - (autoPrimary.x + autoPrimary.w / 2));
  const cy = autoOther.y + autoOther.h / 2 + (primary.y + primary.h / 2 - (autoPrimary.y + autoPrimary.h / 2));
  return {
    x: Math.round(Math.max(0, Math.min(cx - w / 2, imgW - w))),
    y: Math.round(Math.max(0, Math.min(cy - h / 2, imgH - h))),
    w: Math.round(w),
    h: Math.round(h),
  };
}
