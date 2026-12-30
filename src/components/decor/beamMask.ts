/**
 * Where the beam's light lands on Türük, one alpha per pixel (0–255), from the image's RGBA.
 * Stronger near the letters' edges (lowest alpha in a small ring of 8 directions) and on the
 * stone's highlights; none on the black shadow or transparent parts. Same maths as the approved trial.
 */
export function beamMaskAlpha(rgba: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const n = w * h;
  const A = new Float32Array(n);
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    A[i] = rgba[i * 4 + 3] / 255;
    L[i] = (0.3 * rgba[i * 4] + 0.59 * rgba[i * 4 + 1] + 0.11 * rgba[i * 4 + 2]) / 255;
  }
  const out = new Uint8ClampedArray(n);
  const R = Math.max(2, Math.round(w / 180));
  const ring = Array.from({ length: 8 }, (_, k) => [Math.round(Math.cos((k * Math.PI) / 4) * R), Math.round(Math.sin((k * Math.PI) / 4) * R)]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (A[i] < 0.02) continue;
      let mn = 1;
      for (const [dx, dy] of ring) {
        const xx = Math.min(w - 1, Math.max(0, x + dx));
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        mn = Math.min(mn, A[yy * w + xx]);
      }
      const edge = 1 - mn;
      const hi = Math.pow(L[i], 2.2);
      const stone = Math.min(1, Math.max(0, (rgba[i * 4] / 255 - 0.1) / 0.18));
      out[i] = Math.min(1, 0.16 + edge * 0.85 + hi * 0.55) * A[i] * stone * 255;
    }
  }
  return out;
}
