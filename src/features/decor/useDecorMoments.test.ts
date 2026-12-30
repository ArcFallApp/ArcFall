import { beforeEach, describe, expect, it } from "vitest";
import { useDecorMoments } from "./useDecorMoments";

describe("useDecorMoments", () => {
  beforeEach(() => {
    useDecorMoments.setState({ opening: null, standstill: false });
  });
  it("patches the opening without losing its other fields", () => {
    const s = useDecorMoments.getState();
    s.setOpening({ kind: "oct29", heroHidden: false, quietHidden: true, quick: false });
    useDecorMoments.getState().patchOpening({ heroHidden: true });
    expect(useDecorMoments.getState().opening).toEqual({ kind: "oct29", heroHidden: true, quietHidden: true, quick: false });
    useDecorMoments.getState().setOpening(null);
    expect(useDecorMoments.getState().opening).toBeNull();
  });
  it("patching with no opening does nothing", () => {
    useDecorMoments.getState().patchOpening({ heroHidden: true });
    expect(useDecorMoments.getState().opening).toBeNull();
  });
  it("sets the standstill", () => {
    useDecorMoments.getState().setStandstill(true);
    expect(useDecorMoments.getState().standstill).toBe(true);
  });
});
