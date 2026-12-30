import { describe, expect, it } from "vitest";
import { RIDGE, addBump, caretOffset, createRidge, edgeK, meltStep, queueMelt, resizeRidge, smoothed } from "./ridge";

const half = () => 0.5;
const max = (a: Float32Array) => a.reduce((m, v) => Math.max(m, v), -Infinity);
const min = (a: Float32Array) => a.reduce((m, v) => Math.min(m, v), Infinity);

describe("ridge", () => {
  it("starts with about 3 px of snow, none at the rounded corners", () => {
    const r = createRidge(400, half);
    expect(r.width).toBe(400);
    expect(r.h[200]).toBeCloseTo(3, 5);
    expect(r.h[0]).toBe(0);
    expect(r.h[399]).toBe(0);
  });

  it("landing snow never grows past MAXH, and less near the edges", () => {
    const r = createRidge(400, half);
    for (let i = 0; i < 1000; i++) addBump(r, 200, 0.55, 3.5);
    for (let i = 0; i < 1000; i++) addBump(r, 5, 0.55, 3.5);
    expect(max(r.h)).toBeLessThanOrEqual(RIDGE.MAXH + 1e-6);
    expect(r.h[5]).toBeLessThanOrEqual(RIDGE.MAXH * edgeK(400, 5) + 1e-6);
  });

  it("melts where the caret is, never below zero, and typing melts more than deleting", () => {
    const a = createRidge(400, half);
    const b = createRidge(400, half);
    const start = a.h[200];
    queueMelt(a, 200, true);
    queueMelt(b, 200, false);
    for (let i = 0; i < 100; i++) {
      meltStep(a, 0.016);
      meltStep(b, 0.016);
    }
    expect(a.melts.length).toBe(0);
    expect(b.melts.length).toBe(0);
    expect(min(a.h)).toBeGreaterThanOrEqual(0);
    expect(a.h[200]).toBeLessThan(start);
    expect(start - b.h[200]).toBeLessThan(start - a.h[200]);
  });

  it("a bump outside the bar changes nothing and does not throw", () => {
    const r = createRidge(400, half);
    const before = Array.from(r.h);
    addBump(r, -50, 1, 3.5);
    addBump(r, 1e6, 1, 3.5);
    expect(Array.from(r.h)).toEqual(before);
  });

  it("resizing keeps the profile's shape at the new width", () => {
    const r = createRidge(400, half);
    for (let i = 0; i < 50; i++) addBump(r, 200, 0.55, 3.5);
    const mid = r.h[200];
    const w = resizeRidge(r, 800);
    expect(w.width).toBe(800);
    expect(w.h.length).toBe(800);
    expect(Math.abs(w.h[400] - mid)).toBeLessThan(0.01);
    expect(() => resizeRidge(r, 1)).not.toThrow();
  });

  it("smoothing averages ±3 px", () => {
    const r = createRidge(100, () => 0);
    r.h.fill(0);
    r.h[50] = 7;
    const s = smoothed(r);
    expect(s[50]).toBeCloseTo(1, 5);
    expect(s[53]).toBeCloseTo(1, 5);
    expect(s[54]).toBe(0);
  });
});

describe("caretOffset", () => {
  it("is the caret's visible x in the bar, clamped to the field", () => {
    expect(caretOffset({ textWidth: 900, scrollLeft: 0, inputLeft: 60, inputWidth: 500, barLeft: 10 })).toBe(550);
    expect(caretOffset({ textWidth: 900, scrollLeft: 600, inputLeft: 60, inputWidth: 500, barLeft: 10 })).toBe(350);
    expect(caretOffset({ textWidth: 5, scrollLeft: 50, inputLeft: 60, inputWidth: 500, barLeft: 10 })).toBe(50);
  });

  it("smoothing can reuse the caller's buffer, with the same result", () => {
    const r = createRidge(300, half);
    addBump(r, 150, 2, 4);
    const out = new Float32Array(300);
    expect(smoothed(r, out)).toBe(out);
    expect(Array.from(out)).toEqual(Array.from(smoothed(r)));
  });
});
