// Photo format specs. Dimensions in inches; head/eye values drive auto-crop
// framing, headMin/headMax drive the advisory compliance check.

const MM = 1 / 25.4;

export const SPECS = {
  us: {
    id: "us",
    label: `2x2"`,
    wIn: 2,
    hIn: 2,
    headIn: 1.2, // hairline-to-chin target
    headMin: 1.0,
    headMax: 1.375,
    eyeLineIn: 1.2, // eye line height up from the bottom edge
    specText: `1.0"-1.375"`,
  },
  schengen: {
    id: "schengen",
    label: "35x45mm",
    wIn: 35 * MM,
    hIn: 45 * MM,
    headIn: 33 * MM, // ICAO/Schengen: 32-36mm chin-to-crown; aim low-mid so beards/hair fit
    headMin: 32 * MM,
    headMax: 36 * MM,
    eyeLineIn: 24 * MM, // ~3mm above the hairline, leaving ~9mm below the detected chin
    specText: "32-36mm",
  },
};

// Sheet presets per format choice. "both" is laid out by buildCombinedSheet.
export const FORMAT_PRESETS = {
  us: { specs: ["us"], sheetWIn: 4, sheetHIn: 6 },
  // Rotated sheet (6x4 landscape) fits 4x2 = 8 vs. 2x3 = 6 in portrait.
  schengen: { specs: ["schengen"], sheetWIn: 6, sheetHIn: 4 },
  both: { specs: ["us", "schengen"], sheetWIn: 4, sheetHIn: 6 },
};
