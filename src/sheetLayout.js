// Port of build_sheet()'s grid/DPI/margin/gap math from passport_photo_sheet.py.

/**
 * @param {HTMLCanvasElement} photoCanvas - square source photo (any size)
 * @param {object} opts - { dpi, photoWIn, photoHIn, sheetWIn, sheetHIn, cols, rows, marginIn, gapIn, guides }
 * @returns {{ canvas: HTMLCanvasElement, cols: number, rows: number, error: string|null }}
 */
const fmt = (n) => Number(n.toFixed(2));

export function buildSheet(photoCanvas, opts) {
  const { dpi, photoWIn, photoHIn, sheetWIn, sheetHIn, marginIn, gapIn, guides } = opts;

  const photoWPx = Math.round(photoWIn * dpi);
  const photoHPx = Math.round(photoHIn * dpi);
  const sheetWPx = Math.round(sheetWIn * dpi);
  const sheetHPx = Math.round(sheetHIn * dpi);
  const marginPx = Math.round(marginIn * dpi);
  const gapPx = Math.round(gapIn * dpi);

  const usableW = sheetWPx - 2 * marginPx;
  const usableH = sheetHPx - 2 * marginPx;
  const maxCols = Math.max(1, Math.floor((usableW + gapPx) / (photoWPx + gapPx)));
  const maxRows = Math.max(1, Math.floor((usableH + gapPx) / (photoHPx + gapPx)));
  const cols = opts.cols || maxCols;
  const rows = opts.rows || maxRows;

  const totalNeededW = cols * photoWPx + (cols - 1) * gapPx;
  const totalNeededH = rows * photoHPx + (rows - 1) * gapPx;
  if (totalNeededW > sheetWPx || totalNeededH > sheetHPx) {
    return {
      canvas: null,
      cols,
      rows,
      error: `${cols}x${rows} grid of ${fmt(photoWIn)}x${fmt(photoHIn)}" photos doesn't fit on a ${sheetWIn}x${sheetHIn}" sheet at ${dpi} DPI.`,
    };
  }

  const offsetX = Math.floor((sheetWPx - totalNeededW) / 2);
  const offsetY = Math.floor((sheetHPx - totalNeededH) / 2);

  const sheet = document.createElement("canvas");
  sheet.width = sheetWPx;
  sheet.height = sheetHPx;
  const ctx = sheet.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, sheetWPx, sheetHPx);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = offsetX + c * (photoWPx + gapPx);
      const y = offsetY + r * (photoHPx + gapPx);
      ctx.drawImage(photoCanvas, x, y, photoWPx, photoHPx);
      if (guides) {
        ctx.strokeStyle = "rgb(160,160,160)";
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, photoWPx - 1, photoHPx - 1);
      }
    }
  }

  return { canvas: sheet, cols, rows, error: null, sheetWPx, sheetHPx, dpi };
}

/**
 * Fixed 4x6 sheet with a row of `top` photos above a grid of `bottom`
 * photos (US 2x2" on top, Schengen 35x45mm below). Each is
 * { canvas, wIn, hIn }. Both blocks are horizontally centered; the stack is
 * vertically centered.
 */
export function buildCombinedSheet(top, bottom, opts) {
  const { dpi, sheetWIn, sheetHIn, marginIn, gapIn, guides } = opts;
  const px = (n) => Math.round(n * dpi);
  const sheetWPx = px(sheetWIn);
  const sheetHPx = px(sheetHIn);
  const marginPx = px(marginIn);
  const gapPx = px(gapIn);
  const usableW = sheetWPx - 2 * marginPx;
  const usableH = sheetHPx - 2 * marginPx;

  const tW = px(top.wIn), tH = px(top.hIn), bW = px(bottom.wIn), bH = px(bottom.hIn);
  const tCols = Math.max(1, Math.floor((usableW + gapPx) / (tW + gapPx)));
  const bCols = Math.max(1, Math.floor((usableW + gapPx) / (bW + gapPx)));
  const bRows = Math.floor((usableH - tH - gapPx + gapPx) / (bH + gapPx));
  if (bRows < 1) {
    return { canvas: null, error: "The combined layout doesn't fit — try reducing the margin or gap." };
  }

  const stackH = tH + gapPx + bRows * bH + (bRows - 1) * gapPx;
  let y0 = Math.floor((sheetHPx - stackH) / 2);

  const sheet = document.createElement("canvas");
  sheet.width = sheetWPx;
  sheet.height = sheetHPx;
  const ctx = sheet.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, sheetWPx, sheetHPx);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  const place = (img, x, y, w, h) => {
    ctx.drawImage(img, x, y, w, h);
    if (guides) {
      ctx.strokeStyle = "rgb(160,160,160)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }
  };

  const tx0 = Math.floor((sheetWPx - (tCols * tW + (tCols - 1) * gapPx)) / 2);
  for (let c = 0; c < tCols; c++) place(top.canvas, tx0 + c * (tW + gapPx), y0, tW, tH);

  const by0 = y0 + tH + gapPx;
  const bx0 = Math.floor((sheetWPx - (bCols * bW + (bCols - 1) * gapPx)) / 2);
  for (let r = 0; r < bRows; r++)
    for (let c = 0; c < bCols; c++) place(bottom.canvas, bx0 + c * (bW + gapPx), by0 + r * (bH + gapPx), bW, bH);

  return { canvas: sheet, count: tCols + bCols * bRows, summary: `${tCols} + ${bCols * bRows}`, error: null, sheetWPx, sheetHPx };
}
