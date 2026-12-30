import { describe, expect, it } from "vitest";
import penJson from "../../../../assets/decor/ataturk-imza-pen.json";
import { penTimeline, prepareStrokes, reachedIndex, type PenData } from "./penPlan";

const pen = penJson as PenData;
const straight: PenData = { w: 10, h: 10, strokes: [{ n: "s", p: [[0, 0, 1], [1, 0, 1], [2, 0, 1], [3, 0, 1], [4, 0, 1]] }] };

describe("prepareStrokes", () => {
  it("keeps the signature's 13 strokes with rising time along each", () => {
    const s = prepareStrokes(pen);
    expect(s.length).toBe(13);
    for (const st of s) {
      expect(st.t[0]).toBe(0);
      for (let i = 1; i < st.t.length; i++) expect(st.t[i]).toBeGreaterThan(st.t[i - 1]);
      expect(st.T).toBe(st.t[st.t.length - 1]);
    }
  });

  it("slows the pen at a stroke's ends", () => {
    const [st] = prepareStrokes(straight);
    const step = (i: number) => st.t[i] - st.t[i - 1];
    expect(step(1)).toBeGreaterThan(step(2));
    expect(step(4)).toBeGreaterThan(step(2));
  });

  it("slows the pen in a turn", () => {
    const turn: PenData = { w: 10, h: 10, strokes: [{ n: "t", p: [[0, 0, 1], [1, 0, 1], [2, 0, 1], [2, 1, 1], [2, 2, 1]] }] };
    const [a] = prepareStrokes(straight);
    const [b] = prepareStrokes(turn);
    expect(b.t[3] - b.t[2]).toBeGreaterThan(a.t[3] - a.t[2]);
  });
});

describe("penTimeline", () => {
  const two: PenData = { w: 10, h: 10, strokes: [straight.strokes[0], { n: "b", p: [[0, 5, 1], [4, 5, 1]] }] };

  it("lifts the pen 110 ms between strokes and ends with the last one", () => {
    const s = prepareStrokes(two);
    const { plan, total } = penTimeline(s);
    expect(plan[0].a).toBe(0);
    expect(plan[0].b).toBeCloseTo(s[0].T / 1.1);
    expect(plan[1].a).toBeCloseTo(plan[0].b + 110);
    expect(total).toBeCloseTo(plan[1].b);
  });

  it("tells how far each stroke has been drawn", () => {
    const s = prepareStrokes(two);
    const { plan } = penTimeline(s);
    expect(reachedIndex(s[1], plan[1], plan[1].a - 1)).toBe(-1);
    expect(reachedIndex(s[1], plan[1], plan[1].a)).toBe(0);
    expect(reachedIndex(s[0], plan[0], plan[0].b)).toBe(4);
    expect(reachedIndex(s[0], plan[0], 1e9)).toBe(4);
  });
});
