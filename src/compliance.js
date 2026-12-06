// Port of check_compliance() as an in-UI advisory panel — informational
// only, never a blocker, matching the CLI's --check behavior.

export function checkCompliance(face, photoCanvas, dpi, spec) {
  const w = photoCanvas.width;
  const h = photoCanvas.height;
  const lines = [];

  const minW = Math.round(spec.wIn * dpi);
  const minH = Math.round(spec.hIn * dpi);
  if (w < minW || h < minH) {
    lines.push({
      ok: false,
      text: `Below recommended ${spec.label} @ ${dpi} DPI (${minW}x${minH}px). Result may print soft.`,
    });
  } else {
    lines.push({ ok: true, text: `Meets ${spec.label} @ ${dpi} DPI (${minW}x${minH}px).` });
  }

  if (!face) {
    lines.push({ ok: false, text: "No face detected — check lighting/framing, or that the subject is front-facing." });
    return lines;
  }

  const headHeightPx = face.chinY - face.hairlineY;
  const headHeightInEst = headHeightPx / (h / spec.hIn);
  lines.push({
    ok: headHeightInEst >= spec.headMin && headHeightInEst <= spec.headMax,
    text: `Estimated head height: ${headHeightInEst.toFixed(2)}" (spec: ${spec.specText}).`,
  });

  const faceCxFrac = face.cx / w;
  lines.push({
    ok: Math.abs(faceCxFrac - 0.5) <= 0.08,
    text:
      Math.abs(faceCxFrac - 0.5) > 0.08
        ? `Face is off-center horizontally (${Math.round(faceCxFrac * 100)}% across) — consider recentering.`
        : "Face roughly centered horizontally.",
  });

  return lines;
}
