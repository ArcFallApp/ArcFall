/**
 * When each key of the opening words lands: the cursor
 * blinks 1700 ms, then each key comes 10% quicker than a real typist, a little longer on a space;
 * a pause and the cursor moving down at a line break; the cursor goes 120 ms after the last key.
 * Every key gets its own small push, tilt and ink (a type bar never strikes twice the same).
 */
export const SOZ_LINES = ["Egemenlik kayıtsız şartsız", "milletindir."] as const;

export const FIRST_KEY_MS = 1700;
const LINE_HOLD_MS = 380;
const LINE_MOVE_MS = 260;
const CURSOR_GO_MS = 120;

export interface TypedChar { ch: string; line: number; index: number; at: number; dy: number; rot: number; op: number }

export function typeSchedule(lines: readonly string[], rand: () => number = Math.random): {
  chars: TypedChar[];
  cursorMoves: Array<{ line: number; at: number }>;
  endAt: number;
} {
  const chars: TypedChar[] = [];
  const cursorMoves: Array<{ line: number; at: number }> = [];
  let t = FIRST_KEY_MS;
  lines.forEach((text, line) => {
    [...text].forEach((ch, index) => {
      const dy = (rand() - 0.5) * 1.6;
      const rot = (rand() - 0.5) * 1.8;
      const op = 0.8 + rand() * 0.2;
      chars.push({ ch, line, index, at: t, dy, rot, op });
      t += 0.9 * (ch === " " ? 150 + rand() * 60 : 85 + rand() * 70);
    });
    if (line < lines.length - 1) {
      cursorMoves.push({ line: line + 1, at: t + LINE_HOLD_MS });
      t += LINE_HOLD_MS + LINE_MOVE_MS;
    }
  });
  return { chars, cursorMoves, endAt: t + CURSOR_GO_MS };
}
