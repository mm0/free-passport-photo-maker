import { state, setState } from "./state.js";
import { wireUpload } from "./upload.js";
import { startCamera, stopCamera, toggleFacingMode, captureFrame, isCameraSupported } from "./camera.js";
import { detectFace, cropToFace, drawCrop, centerCropBox, deriveBox, isFaceModelReady, loadFaceModel } from "./faceCrop.js";
import { whitenBackground, isSegmenterReady, loadSegmenter } from "./bgRemoval.js";
import { SPECS, FORMAT_PRESETS } from "./formats.js";
import { buildSheet, buildCombinedSheet } from "./sheetLayout.js";
import { checkCompliance } from "./compliance.js";
import { downloadSheet } from "./exportPrint.js";
import { renderDonateQr, getAddress } from "./donate.js";

const $ = (id) => document.getElementById(id);

const steps = ["source", "capture", "crop", "background", "sheet", "export"];
const stepEls = {
  source: $("step-source"),
  capture: $("step-capture"),
  crop: $("step-crop"),
  background: $("step-background"),
  sheet: $("step-sheet"),
  export: $("step-export"),
};

function goTo(step) {
  setState({ step });
  for (const s of steps) stepEls[s].hidden = s !== step;
  if (step !== "capture") stopCamera();
  window.scrollTo({ top: stepEls[step].offsetTop - 16, behavior: "smooth" });
  if (step === "crop") enterCropStep();
  if (step === "background") enterBackgroundStep();
  if (step === "sheet") enterSheetStep();
  if (step === "export") enterExportStep();
}

// ---- Settings bar --------------------------------------------------------

function primarySpec() {
  return SPECS[FORMAT_PRESETS[state.format].specs[0]];
}

$("format-toggle").addEventListener("click", (e) => {
  const btn = e.target.closest(".segmented-btn");
  if (!btn) return;
  document.querySelectorAll("#format-toggle .segmented-btn").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  const format = btn.dataset.format;
  const preset = FORMAT_PRESETS[format];
  const spec = SPECS[preset.specs[0]];
  setState({
    format,
    sheet: { ...state.sheet, sheetWIn: preset.sheetWIn, sheetHIn: preset.sheetHIn, photoWIn: spec.wIn, photoHIn: spec.hIn },
  });
  // Re-run the crop step if a photo is already loaded (the crop aspect changed).
  if (state.sourceImage && state.step !== "source" && state.step !== "capture") goTo("crop");
});

$("quality-toggle").addEventListener("click", (e) => {
  const btn = e.target.closest(".segmented-btn");
  if (!btn) return;
  document.querySelectorAll("#quality-toggle .segmented-btn").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  setState({ modelQuality: btn.dataset.quality });
  // Switching quality while already on a model-dependent step used to just
  // sit there with stale results (or a stale failure) until the user
  // navigated away and back — re-run detection/removal for the current
  // step immediately instead.
  if (state.step === "crop") enterCropStep();
  if (state.step === "background" && state.bgRemovalEnabled) renderBackgroundPreview();
});

$("show-boxes-toggle").addEventListener("change", (e) => {
  setState({ showDetectionBoxes: e.target.checked });
  if (state.step === "crop") drawCropCanvas();
});

// ---- Step: source ---------------------------------------------------------

$("btn-take-photo").addEventListener("click", async () => {
  if (!isCameraSupported()) {
    showError("source-error", "Camera not supported in this browser — try Upload Photo instead.");
    return;
  }
  goTo("capture");
  try {
    await startCamera($("camera-video"));
    hideError("camera-error");
  } catch (err) {
    const denied = err?.name === "NotAllowedError" || err?.name === "SecurityError";
    showError(
      "camera-error",
      denied
        ? "Camera access was blocked. On iPhone: Settings > Apps > Safari > Camera (set to Ask or Allow), or tap the aA icon in the address bar > Website Settings > Camera > Allow, then reload. You can also use the camera-app button below."
        : err?.name === "NotFoundError"
          ? "No camera found. Use the camera-app button below or Upload Photo."
          : "Couldn't start the camera (it may be in use by another app, or this in-app browser may not allow it). Use the camera-app button below, or open this page in Safari/Chrome."
    );
  }
});

wireUpload(
  $("file-input"),
  $("drop-zone"),
  (img) => {
    hideError("source-error");
    setState({ sourceImage: img });
    goTo("crop");
  },
  (msg) => showError("source-error", msg)
);

// Fallback that never needs getUserMedia permission: hands off to the OS camera app.
$("btn-camera-app").addEventListener("click", () => $("camera-app-input").click());
$("camera-app-input").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    setState({ sourceImage: img });
    goTo("crop");
  };
  img.onerror = () => showError("camera-error", "Couldn't load that photo — try Upload Photo instead.");
  img.src = url;
});

function showError(id, msg) {
  const el = $(id);
  el.textContent = msg;
  el.hidden = false;
}
function hideError(id) {
  $(id).hidden = true;
}

// ---- Step: capture ---------------------------------------------------------

$("btn-shutter").addEventListener("click", () => {
  const frame = captureFrame($("camera-video"));
  setState({ sourceImage: frame });
  goTo("crop");
});

$("btn-switch-camera").addEventListener("click", async () => {
  try {
    await toggleFacingMode($("camera-video"));
  } catch {
    showError("camera-error", "Couldn't switch camera.");
  }
});

$("btn-cancel-camera").addEventListener("click", () => goTo("source"));

// ---- Step: crop -------------------------------------------------------

const cropCanvas = $("crop-canvas");
const cropCtx = cropCanvas.getContext("2d");
let cropPreviewScale = 1; // preview px per source px
let dragOffset = null;

async function runFaceDetection(quality, img, loadingText) {
  if (!isFaceModelReady(quality)) {
    loadingText.textContent =
      quality === "accurate"
        ? "Downloading face model (first run only, ~4MB)…"
        : "Downloading face model (first run only, ~0.5MB)…";
    await loadFaceModel(quality);
  }
  loadingText.textContent = "Detecting face…";
  return detectFace(img, quality);
}

async function enterCropStep() {
  const loadingText = $("crop-loading-text");
  $("crop-loading").hidden = false;
  $("crop-warning").hidden = true;

  const img = state.sourceImage;
  const imgW = img.naturalWidth ?? img.width;
  const imgH = img.naturalHeight ?? img.height;

  const maxPreview = 480;
  cropPreviewScale = Math.min(1, maxPreview / Math.max(imgW, imgH));
  cropCanvas.width = Math.round(imgW * cropPreviewScale);
  cropCanvas.height = Math.round(imgH * cropPreviewScale);

  let face = null;
  let usedFallback = false;
  let bothCrashed = false;
  try {
    face = await runFaceDetection(state.modelQuality, img, loadingText);
  } catch (err) {
    console.error(`Face detection (${state.modelQuality}) crashed:`, err);
  }
  // Retry with the other quality whenever the first attempt came back
  // empty — whether it cleanly found no face, or crashed. A crash isn't
  // necessarily model-specific (WebAssembly/WebGL issues have shown up on
  // both), so it's still worth trying the other one rather than assuming.
  if (!face) {
    const otherQuality = state.modelQuality === "accurate" ? "fast" : "accurate";
    loadingText.textContent = `Retrying with ${otherQuality === "accurate" ? "Accurate" : "Fast"}…`;
    try {
      face = await runFaceDetection(otherQuality, img, loadingText);
      usedFallback = !!face;
    } catch (err) {
      console.error(`Face detection (${otherQuality}) crashed:`, err);
      bothCrashed = true;
    }
  }
  loadingText.textContent = "Cropping…";
  $("crop-loading").hidden = true;
  setState({ lastFaceBox: face });

  const spec = primarySpec();
  const altSpec = state.format === "both" ? SPECS.schengen : null;
  let box, warning, altAuto = null;
  if (face) {
    ({ box, warning } = cropToFace(face, imgW, imgH, spec));
    if (altSpec) altAuto = cropToFace(face, imgW, imgH, altSpec).box;
    if (usedFallback) {
      warning = warning
        ? `Switched detection quality to find a face. ${warning}`
        : "Switched detection quality to find a face.";
    }
  } else {
    box = centerCropBox(imgW, imgH, spec.wIn / spec.hIn);
    if (altSpec) altAuto = centerCropBox(imgW, imgH, altSpec.wIn / altSpec.hIn);
    warning = bothCrashed
      ? "Face detection isn't working in this browser — using a plain center crop. This can happen with " +
        "strict privacy/fingerprinting protection (e.g. Brave Shields, or similar settings in other " +
        "browsers) interfering with WebAssembly image processing; try turning that off for this site, " +
        "or use a different browser. You can still drag the box below to crop manually."
      : "No face detected — using a plain center crop. Drag the box below to adjust manually.";
  }
  setState({ cropBox: box, cropWarning: warning, autoBoxes: { primary: box, alt: altAuto } });
  if (warning) {
    $("crop-warning").textContent = warning;
    $("crop-warning").hidden = false;
  }

  const aspect = box.w / box.h;
  const maxH = Math.min(imgH, imgW / aspect);
  const slider = $("crop-size-slider");
  slider.min = Math.round(maxH * 0.2);
  slider.max = Math.round(maxH);
  slider.value = box.h;
  slider.oninput = () => {
    const h = Number(slider.value);
    const w = h * aspect;
    const b = state.cropBox;
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    setState({
      cropBox: { w, h, x: clamp(cx - w / 2, 0, imgW - w), y: clamp(cy - h / 2, 0, imgH - h) },
    });
    drawCropCanvas();
  };

  drawCropCanvas();
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(v, hi));
}

/** In "both" mode: the Schengen box, following the user's adjustments to the US box. */
function altBox() {
  const auto = state.autoBoxes;
  if (state.format !== "both" || !auto?.alt || !state.cropBox) return null;
  return deriveBox(state.cropBox, auto.primary, auto.alt, state.sourceImage.naturalWidth ?? state.sourceImage.width, state.sourceImage.naturalHeight ?? state.sourceImage.height);
}

function drawCropCanvas() {
  const img = state.sourceImage;
  cropCtx.clearRect(0, 0, cropCanvas.width, cropCanvas.height);
  cropCtx.drawImage(img, 0, 0, cropCanvas.width, cropCanvas.height);

  if (state.showDetectionBoxes && state.lastFaceBox) {
    const f = state.lastFaceBox;
    cropCtx.strokeStyle = "#e0433a";
    cropCtx.lineWidth = 2;
    cropCtx.strokeRect(f.x * cropPreviewScale, f.y * cropPreviewScale, f.w * cropPreviewScale, f.h * cropPreviewScale);
  }

  const b = state.cropBox;
  if (b) {
    cropCtx.strokeStyle = "#2f6fed";
    cropCtx.lineWidth = 2;
    cropCtx.setLineDash([6, 4]);
    cropCtx.strokeRect(
      b.x * cropPreviewScale,
      b.y * cropPreviewScale,
      b.w * cropPreviewScale,
      b.h * cropPreviewScale
    );
    const alt = altBox();
    if (alt) {
      cropCtx.strokeStyle = "#2fa86b";
      cropCtx.strokeRect(
        alt.x * cropPreviewScale,
        alt.y * cropPreviewScale,
        alt.w * cropPreviewScale,
        alt.h * cropPreviewScale
      );
    }
    cropCtx.setLineDash([]);
  }
}

function cropPointerPos(e) {
  const rect = cropCanvas.getBoundingClientRect();
  const scaleX = cropCanvas.width / rect.width;
  const scaleY = cropCanvas.height / rect.height;
  return {
    x: (e.clientX - rect.left) * scaleX,
    y: (e.clientY - rect.top) * scaleY,
  };
}

cropCanvas.addEventListener("pointerdown", (e) => {
  const b = state.cropBox;
  if (!b) return;
  const p = cropPointerPos(e);
  const bx = b.x * cropPreviewScale;
  const by = b.y * cropPreviewScale;
  const bw = b.w * cropPreviewScale;
  const bh = b.h * cropPreviewScale;
  if (p.x >= bx && p.x <= bx + bw && p.y >= by && p.y <= by + bh) {
    dragOffset = { dx: p.x - bx, dy: p.y - by };
    cropCanvas.setPointerCapture(e.pointerId);
  }
});

cropCanvas.addEventListener("pointermove", (e) => {
  if (!dragOffset) return;
  const img = state.sourceImage;
  const imgW = img.naturalWidth ?? img.width;
  const imgH = img.naturalHeight ?? img.height;
  const p = cropPointerPos(e);
  const b = state.cropBox;
  const newX = clamp((p.x - dragOffset.dx) / cropPreviewScale, 0, imgW - b.w);
  const newY = clamp((p.y - dragOffset.dy) / cropPreviewScale, 0, imgH - b.h);
  setState({ cropBox: { ...b, x: newX, y: newY } });
  drawCropCanvas();
});

cropCanvas.addEventListener("pointerup", () => (dragOffset = null));
cropCanvas.addEventListener("pointercancel", () => (dragOffset = null));

$("btn-crop-back").addEventListener("click", () => goTo("source"));
$("btn-crop-next").addEventListener("click", async () => {
  const cropped = drawCrop(state.sourceImage, state.cropBox, 800);
  const alt = altBox();
  const croppedAlt = alt ? drawCrop(state.sourceImage, alt, 800) : null;
  setState({ croppedCanvas: cropped, finalPhotoCanvas: cropped, croppedAlt, finalAlt: croppedAlt });
  // Recompute face against the final square crop for the compliance panel,
  // mirroring the Python CLI (which re-runs detect_face on the already-
  // cropped image inside check_compliance / build_sheet).
  try {
    const face = await detectFace(cropped, state.modelQuality);
    setState({ finalFace: face });
  } catch {
    setState({ finalFace: null });
  }
  try {
    setState({ finalAltFace: croppedAlt ? await detectFace(croppedAlt, state.modelQuality) : null });
  } catch {
    setState({ finalAltFace: null });
  }
  goTo("background");
});

// ---- Step: background ---------------------------------------------------

// Tracks the in-flight renderBackgroundPreview() call, if any, so "Next"
// can wait for it instead of letting the user race past it — clicking Next
// while segmentation was still running used to silently ship the
// pre-removal (still-cropped, not-whitened) canvas to the sheet, since
// finalPhotoCanvas hadn't been updated yet by the time the sheet was built.
let bgRenderPromise = null;

async function enterBackgroundStep() {
  $("bg-toggle").checked = state.bgRemovalEnabled;
  await renderBackgroundPreview();
}

async function runBackgroundRemoval(quality, src, loadingText) {
  if (!isSegmenterReady(quality)) {
    loadingText.textContent =
      quality === "accurate"
        ? "Downloading background model (first run only, ~16MB)…"
        : "Downloading background model (first run only, ~0.3MB)…";
    await loadSegmenter(quality);
  }
  loadingText.textContent = "Removing background…";
  return whitenBackground(src, quality);
}

function renderBackgroundPreview() {
  bgRenderPromise = doRenderBackgroundPreview();
  return bgRenderPromise;
}

async function doRenderBackgroundPreview() {
  const canvas = $("bg-canvas");
  const src = state.croppedCanvas;
  canvas.width = src.width;
  canvas.height = src.height;

  if (state.bgRemovalEnabled) {
    const loadingText = $("bg-loading-text");
    hideError("bg-error");
    $("bg-loading").hidden = false;
    $("btn-bg-next").disabled = true;
    $("bg-toggle").disabled = true;
    let result;
    try {
      result = await runBackgroundRemoval(state.modelQuality, src, loadingText);
    } catch (err) {
      console.error(`Background removal (${state.modelQuality}) crashed:`, err);
    }
    // Same reasoning as face detection: a crash isn't necessarily specific
    // to whichever model was selected (WASM/WebGL issues have shown up on
    // both fast and accurate), so try the other one before giving up.
    if (!result) {
      const otherQuality = state.modelQuality === "accurate" ? "fast" : "accurate";
      loadingText.textContent = `Retrying with ${otherQuality === "accurate" ? "Accurate" : "Fast"}…`;
      try {
        result = await runBackgroundRemoval(otherQuality, src, loadingText);
        if (result) {
          showError("bg-error", `The ${state.modelQuality} background model isn't working — used ${otherQuality} instead.`);
        }
      } catch (err) {
        console.error(`Background removal (${otherQuality}) crashed too:`, err);
      }
    }

    let resultAlt = null;
    if (result && state.croppedAlt) {
      try {
        resultAlt = await runBackgroundRemoval(state.modelQuality, state.croppedAlt, loadingText);
      } catch (err) {
        console.error("Background removal (second photo) crashed:", err);
      }
      if (!resultAlt) result = null;
    }

    if (result) {
      setState({ finalPhotoCanvas: result, finalAlt: resultAlt });
      canvas.getContext("2d").drawImage(result, 0, 0);
    } else {
      showError(
        "bg-error",
        "Background removal isn't working in this browser — continuing without it. This can happen with " +
          "strict privacy/fingerprinting protection (e.g. Brave Shields, or similar settings in other " +
          "browsers) interfering with WebAssembly image processing; try turning that off for this site, " +
          "or use a different browser."
      );
      setState({ finalPhotoCanvas: src, finalAlt: state.croppedAlt, bgRemovalEnabled: false });
      $("bg-toggle").checked = false;
      canvas.getContext("2d").drawImage(src, 0, 0);
    }
    $("bg-loading").hidden = true;
    $("btn-bg-next").disabled = false;
    $("bg-toggle").disabled = false;
  } else {
    setState({ finalPhotoCanvas: src, finalAlt: state.croppedAlt });
    canvas.getContext("2d").drawImage(src, 0, 0);
  }
}

$("bg-toggle").addEventListener("change", async (e) => {
  setState({ bgRemovalEnabled: e.target.checked });
  await renderBackgroundPreview();
});

$("btn-bg-back").addEventListener("click", () => goTo("crop"));
$("btn-bg-next").addEventListener("click", () => goTo("sheet"));

// ---- Step: sheet settings ------------------------------------------------

function enterSheetStep() {
  $("opt-dpi").value = state.sheet.dpi;
  $("opt-sheet-w").value = state.sheet.sheetWIn;
  $("opt-sheet-h").value = state.sheet.sheetHIn;
  $("opt-photo-w").value = Number(state.sheet.photoWIn.toFixed(3));
  $("opt-photo-h").value = Number(state.sheet.photoHIn.toFixed(3));
  const both = state.format === "both";
  for (const id of ["opt-photo-w-label", "opt-photo-h-label"]) $(id).hidden = both;
  $("opt-margin").value = state.sheet.marginIn;
  $("opt-gap").value = state.sheet.gapIn;
  $("opt-guides").checked = state.sheet.guides;
  hideError("sheet-error");
}

$("btn-sheet-back").addEventListener("click", () => goTo("background"));
$("btn-sheet-next").addEventListener("click", () => {
  const dpi = clamp(Number($("opt-dpi").value) || 300, 72, 600);
  setState({
    sheet: {
      ...state.sheet,
      dpi,
      sheetWIn: Number($("opt-sheet-w").value) || 4,
      sheetHIn: Number($("opt-sheet-h").value) || 6,
      photoWIn: Number($("opt-photo-w").value) || 2,
      photoHIn: Number($("opt-photo-h").value) || 2,
      marginIn: Number($("opt-margin").value) || 0,
      gapIn: Number($("opt-gap").value) || 0,
      guides: $("opt-guides").checked,
    },
  });
  goTo("export");
});

// ---- Step: export -----------------------------------------------------

function enterExportStep() {
  let canvas, countText, error, sheetWPx, sheetHPx;
  if (state.format === "both") {
    const r = buildCombinedSheet(
      { canvas: state.finalPhotoCanvas, wIn: SPECS.us.wIn, hIn: SPECS.us.hIn },
      { canvas: state.finalAlt, wIn: SPECS.schengen.wIn, hIn: SPECS.schengen.hIn },
      state.sheet
    );
    ({ canvas, error, sheetWPx, sheetHPx } = r);
    countText = error ? "" : `${r.summary} = ${r.count} photos (2x2" + 35x45mm)`;
  } else {
    const r = buildSheet(state.finalPhotoCanvas, state.sheet);
    ({ canvas, error, sheetWPx, sheetHPx } = r);
    countText = `${r.cols}x${r.rows} = ${r.cols * r.rows} photos`;
  }
  if (error) {
    showError("sheet-error", error);
    goTo("sheet");
    return;
  }
  setState({ sheetCanvas: canvas });

  const outEl = $("sheet-canvas");
  outEl.width = canvas.width;
  outEl.height = canvas.height;
  outEl.getContext("2d").drawImage(canvas, 0, 0);

  $("sheet-meta").textContent =
    `${countText} · ${state.sheet.sheetWIn}x${state.sheet.sheetHIn}" ` +
    `at ${state.sheet.dpi} DPI (${sheetWPx}x${sheetHPx}px)`;

  let lines = checkCompliance(state.finalFace, state.finalPhotoCanvas, state.sheet.dpi, primarySpec());
  if (state.format === "both") {
    lines = [
      ...lines.map((l) => ({ ...l, text: `[2x2"] ${l.text}` })),
      ...checkCompliance(state.finalAltFace, state.finalAlt, state.sheet.dpi, SPECS.schengen).map((l) => ({
        ...l,
        text: `[35x45mm] ${l.text}`,
      })),
    ];
  }
  const list = $("compliance-list");
  list.innerHTML = "";
  for (const line of lines) {
    const li = document.createElement("li");
    li.textContent = (line.ok ? "✓ " : "⚠ ") + line.text;
    li.className = line.ok ? "ok" : "warn";
    list.appendChild(li);
  }
}

$("btn-download").addEventListener("click", () => {
  downloadSheet(state.sheetCanvas, state.sheet.sheetWIn, state.sheet.sheetHIn, state.sheet.dpi);
});
$("btn-export-back").addEventListener("click", () => goTo("sheet"));
$("btn-start-over").addEventListener("click", () => {
  setState({
    sourceImage: null,
    lastFaceBox: null,
    cropBox: null,
    cropWarning: null,
    croppedCanvas: null,
    finalFace: null,
    finalAltFace: null,
    croppedAlt: null,
    finalAlt: null,
    autoBoxes: null,
    bgRemovalEnabled: false,
    finalPhotoCanvas: null,
    sheetCanvas: null,
  });
  $("file-input").value = "";
  $("bg-toggle").checked = false;
  goTo("source");
});

// ---- Donate panel -----------------------------------------------------

let donateRendered = false;
let currentCoin = "btc";

function renderDonateCoin(coin) {
  currentCoin = coin;
  document
    .querySelectorAll("#donate-coins .donate-coin-btn")
    .forEach((b) => b.classList.toggle("active", b.dataset.coin === coin));
  renderDonateQr(coin, $("donate-qr"));
  $("donate-address").textContent = getAddress(coin);
}

$("donate-panel").addEventListener("toggle", () => {
  // Defer QR rendering until the panel is actually opened — no point
  // paying for it (or shipping the library's work) if nobody looks.
  if ($("donate-panel").open && !donateRendered) {
    donateRendered = true;
    renderDonateCoin(currentCoin);
  }
});

$("donate-coins").addEventListener("click", (e) => {
  const btn = e.target.closest(".donate-coin-btn");
  if (!btn) return;
  renderDonateCoin(btn.dataset.coin);
});

$("donate-copy").addEventListener("click", async () => {
  const address = getAddress(currentCoin);
  try {
    await navigator.clipboard.writeText(address);
    const btn = $("donate-copy");
    const original = btn.textContent;
    btn.textContent = "Copied!";
    setTimeout(() => (btn.textContent = original), 1500);
  } catch {
    // Clipboard API can be unavailable (permissions, insecure context) —
    // the address is already visible and selectable as plain text either way.
  }
});

// ---- init -----------------------------------------------------------------

goTo("source");
