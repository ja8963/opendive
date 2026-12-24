const test = require("node:test");
const assert = require("node:assert/strict");
const {
  roundingSlack,
  pointerStayed,
  screenSlack,
  alignWindowsPointer,
  waitForEnterRelease,
} = require("../app/input-guard");

// Electron 45 / Chromium 156 on Windows, one display at the origin:
// dipToScreenPoint rounds the JS point to whole DIP, then rounds DIP * scale
// (kUseRoundedPointConversion). getCursorScreenPoint floors pixel / scale.
// Both multiply in single precision.
function chromium(scale) {
  const s = Math.fround(scale);
  const inverse = Math.fround(1 / s);
  let pixel = { x: 0, y: 0 };
  const toDip = (v) => Math.floor(Math.fround(v * inverse));
  const toPixel = (v) => Math.round(Math.fround(Math.round(v) * s));
  return {
    getDisplayNearestPoint: () => ({ scaleFactor: scale }),
    dipToScreenPoint: (p) => ({ x: toPixel(p.x), y: toPixel(p.y) }),
    getCursorScreenPoint: () => ({ x: toDip(pixel.x), y: toDip(pixel.y) }),
    setPixel: (p) => {
      pixel = { ...p };
    },
    pixel: () => pixel,
    toDip,
    toPixel,
  };
}

test("only fractional display scales get a rounding allowance", () => {
  for (const scale of [1, 2, 3]) assert.equal(roundingSlack(scale), 0, scale);
  for (const scale of [1.25, 1.5, 1.75, 2.25, 2.5])
    assert.equal(roundingSlack(scale), 1, scale);
  // Text scaling multiplies the factor, e.g. 125% x 110%.
  assert.equal(roundingSlack(1.25 * 1.1), 1);
  for (const scale of [undefined, null, 0, -1, NaN, "1.25"])
    assert.equal(roundingSlack(scale), 0, String(scale));
});

test("at 125% physical 17 reads as 13, put back lands on 16 and reads 12", () => {
  const screen = chromium(1.25);
  assert.equal(screen.toDip(17), 13);
  assert.equal(screen.toPixel(13), 16);
  assert.equal(screen.toDip(16), 12);
  const slack = roundingSlack(1.25);
  // Exact equality called this a takeover. It's Open Dive's own move.
  assert.equal(pointerStayed({ x: 705, y: 13 }, { x: 704, y: 12 }, 0), false);
  assert(pointerStayed({ x: 705, y: 13 }, { x: 704, y: 12 }, slack));
});

test("every own move reads back within the slack, and exactly at whole scales", () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5]) {
    const screen = chromium(scale);
    const slack = roundingSlack(scale);
    let off = 0;
    for (let d = 0; d < 4000; d++) {
      const back = screen.toDip(screen.toPixel(d));
      assert(Math.abs(back - d) <= slack, `${scale}: ${d} -> ${back}`);
      if (back !== d) off++;
    }
    if (slack === 0) assert.equal(off, 0, String(scale));
    // 125% and 175% leave one value in four a pixel short.
    if (scale === 1.25 || scale === 1.75) assert.equal(off, 1000);
    if (scale === 1.5) assert.equal(off, 0);
    // A user's resting pixel survives a round trip through DIP too.
    for (let p = 0; p < 4000; p++) {
      const d = screen.toDip(p);
      const back = screen.toDip(screen.toPixel(d));
      assert(pointerStayed({ x: d, y: d }, { x: back, y: back }, slack));
    }
  }
});

test("a fractional stored point compares as the whole DIP Electron moves to", () => {
  // screenToDipPoint(17) at 125% is 13.6. Electron moves to DIP 14.
  const screen = chromium(1.25);
  const back = screen.toDip(screen.toPixel(13.6));
  assert.equal(back, 14);
  assert(pointerStayed({ x: 13.6, y: 13.6 }, { x: back, y: back }, 0));
  assert(pointerStayed({ x: 13.6, y: 0 }, { x: 13, y: 0 }, 1));
  assert(!pointerStayed({ x: 13.6, y: 0 }, { x: 12, y: 0 }, 1));
});

test("a move of 2 or 3 pixels, or 1 past the target, still counts as a takeover", () => {
  for (const scale of [1, 1.25, 1.5]) {
    const slack = roundingSlack(scale);
    const at = { x: 400, y: 300 };
    for (const [dx, dy] of [
      [3, 0],
      [0, 3],
      [-3, 0],
      [0, -3],
      [2, 0],
      [0, -2],
      [2, 2],
      [-3, 3],
    ])
      assert(
        !pointerStayed(at, { x: at.x + dx, y: at.y + dy }, slack),
        `${scale}: ${dx},${dy}`,
      );
    assert(pointerStayed(at, { ...at }, slack));
    // Rounding only ever reads back short, so one pixel short is Open Dive's
    // own move at a fractional scale, and one pixel past never is.
    assert.equal(
      pointerStayed(at, { x: 399, y: 299 }, slack),
      slack >= 1,
      String(scale),
    );
    for (const past of [
      { x: 401, y: 300 },
      { x: 400, y: 301 },
      { x: 399, y: 301 },
    ])
      assert(!pointerStayed(at, past, slack), `${scale}: ${past.x},${past.y}`);
  }
});

test("the display scale comes from the display under the point", () => {
  const seen = [];
  const screen = {
    getDisplayNearestPoint: (p) => {
      seen.push(p);
      return { scaleFactor: p.x < 0 ? 1.5 : 1 };
    },
  };
  assert.equal(screenSlack(screen, { x: -10.4, y: 3.6 }), 1);
  assert.equal(screenSlack(screen, { x: 10, y: 3 }), 0);
  assert.deepEqual(seen[0], { x: -10, y: 4 });
  // Without a display, keep the exact comparison.
  assert.equal(screenSlack({}, { x: 1, y: 1 }), 0);
  const broken = {
    getDisplayNearestPoint: () => {
      throw Error("no display");
    },
  };
  assert.equal(screenSlack(broken, { x: 1, y: 1 }), 0);
});

test("Windows click alignment accepts its own pixel at 125% and still fails closed", () => {
  const screen = chromium(1.25);
  const moves = [];
  const move = (p) => {
    moves.push(p);
    screen.setPixel(p);
  };
  // DIP 13 (and 705) put on pixels 16 (and 881) read back as 12 (and 704).
  const target = { x: 705, y: 13 };
  screen.setPixel({ x: 300, y: 300 });
  alignWindowsPointer(
    target,
    screen.getCursorScreenPoint(),
    screen,
    move,
    "standard",
  );
  assert.deepEqual(moves, [{ x: 881, y: 16 }]);
  assert.deepEqual(screen.getCursorScreenPoint(), { x: 704, y: 12 });
  // A reading one short re-sends the same pixel instead of pausing.
  alignWindowsPointer(target, { x: 704, y: 12 }, screen, move, "standard");
  assert.deepEqual(moves, [
    { x: 881, y: 16 },
    { x: 881, y: 16 },
  ]);
  // A hand one pixel past the target still stops the click.
  const past = { ...screen, getCursorScreenPoint: () => ({ x: 706, y: 13 }) };
  assert.throws(
    () => alignWindowsPointer(target, { x: 706, y: 13 }, past, () => {}),
    /off target/,
  );
  // Someone holding the pointer three pixels away still stops the click.
  const held = { ...screen, getCursorScreenPoint: () => ({ x: 708, y: 13 }) };
  assert.throws(
    () => alignWindowsPointer(target, { x: 708, y: 13 }, held, () => {}),
    /off target/,
  );
  assert.throws(
    () =>
      alignWindowsPointer(
        target,
        { x: 708, y: 13 },
        held,
        () => {},
        "standard",
      ),
    /off target/,
  );
});

test("Windows click alignment stays exact at a whole-number scale", () => {
  const screen = chromium(2);
  const target = { x: 13, y: 13 };
  const stuck = {
    ...screen,
    getCursorScreenPoint: () => ({ x: 12, y: 13 }),
  };
  assert.throws(
    () => alignWindowsPointer(target, { x: 12, y: 13 }, stuck, () => {}),
    /off target/,
  );
});

test("a pause while waiting for keys to lift reports why, with key codes only", async () => {
  const run = async (samples, interruptAt) => {
    let index = 0;
    const notes = [];
    const held = (key) =>
      samples[Math.min(index, samples.length - 1)].includes(key) ? -32768 : 0;
    await assert.rejects(
      waitForEnterRelease(held, {
        signal: new AbortController().signal,
        interrupted: () => index === interruptAt,
        now: () => index * 12,
        delay: async () => {
          index++;
        },
        note: (why) => notes.push(why),
      }),
      /You took control/,
    );
    return notes;
  };
  assert.deepEqual(await run([[13], [13, 65]]), [
    { reason: "key", button: undefined, key: 65 },
  ]);
  assert.deepEqual(await run([[13], [13, 1]]), [
    { reason: "button", button: 1, key: 13 },
  ]);
  assert.deepEqual(await run([[13], [13]], 1), [
    { reason: "interrupted", button: undefined, key: 13 },
  ]);
  assert.deepEqual(await run([[13]]), [
    { reason: "timeout", button: undefined, key: 13 },
  ]);
  // A broken note never hides the pause.
  await assert.rejects(
    waitForEnterRelease(() => -32768, {
      signal: new AbortController().signal,
      interrupted: () => false,
      now: () => 0,
      delay: async () => {},
      note: () => {
        throw Error("disk full");
      },
    }),
    /You took control/,
  );
});

test("main.js's own-move check tolerates only Windows rounding", () => {
  const { ownPointerStayed } = require("../app/input-guard");
  const at = (scaleFactor) => ({
    getDisplayNearestPoint: () => ({ scaleFactor }),
  });
  const win125 = { platform: "win32", compositor: false, screen: at(1.25) };
  const target = { x: 395, y: 21 };
  // The incident: DIP 21 lands on pixel 26, which reads back as 20.
  assert.equal(ownPointerStayed(win125, target, { x: 395, y: 20 }), true);
  assert.equal(ownPointerStayed(win125, target, { x: 395, y: 21 }), true);
  // A real hand: one pixel the other way, or two pixels, still pauses.
  assert.equal(ownPointerStayed(win125, target, { x: 395, y: 22 }), false);
  assert.equal(ownPointerStayed(win125, target, { x: 395, y: 19 }), false);
  assert.equal(ownPointerStayed(win125, target, { x: 393, y: 21 }), false);
  // Whole-number scales round-trip exactly, so they stay exact.
  const win100 = { platform: "win32", compositor: false, screen: at(1) };
  assert.equal(ownPointerStayed(win100, target, { x: 395, y: 20 }), false);
  // macOS, Linux and compositor drivers keep the exact comparison.
  for (const other of [
    { platform: "darwin", compositor: false, screen: at(1.25) },
    { platform: "linux", compositor: false, screen: at(1.25) },
    { platform: "win32", compositor: true, screen: at(1.25) },
  ]) {
    assert.equal(ownPointerStayed(other, target, { x: 395, y: 20 }), false);
    assert.equal(ownPointerStayed(other, target, target), true);
  }
  // An unreadable display falls back to exact.
  const broken = {
    platform: "win32",
    compositor: false,
    screen: {
      getDisplayNearestPoint() {
        throw Error("no display");
      },
    },
  };
  assert.equal(ownPointerStayed(broken, target, { x: 395, y: 20 }), false);
});
