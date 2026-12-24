const test = require("node:test");
const assert = require("node:assert/strict");
const { ControlChoice, hoveredControl } = require("../app/control-choice");
test("a tiny label change can confirm a named click only on the same low-risk button", async () => {
  const { buttonRenamed } = require("../app/evidence");
  const item = (name, id = "b", window = "w", left = 0) => ({
    name,
    role: "button",
    left,
    top: 0,
    w: 50,
    h: 50,
    target: { window, control: { id } },
  });
  const before = { window: "w", map: [item("Review")] };
  const step = {
    action: "click",
    target: "Review",
    ordinalOnly: true,
    x: 25,
    y: 25,
  };
  const changed = item("Reviewed");
  const run = (items, patch = {}) =>
    buttonRenamed(
      { ...step, ...patch },
      before,
      { activeWindow: () => "w", map: async () => items },
      new AbortController().signal,
    );
  assert.ok(await run([changed]));
  for (const items of [
    [],
    before.map,
    [item("Reviewed", "a")],
    [item("Reviewed", "b", "no")],
    [item("Reviewed", "b", "w", 60)],
    [changed, changed],
    [changed, item("cover", "a")],
  ])
    assert.equal(await run(items), false);
  assert.equal(await run([changed], { effect: "send" }), false);
  assert.equal(await run([changed], { goal: true }), false);
});
test("click it requires the immediately preceding hovered control, an unchanged pointer and a fresh answer", () => {
  let time = 0;
  const choice = new ControlChoice(() => time);
  const control = { id: "x", name: "Review", role: "button", selected: false };
  const target = { window: "w", control },
    point = { x: 120, y: 150 };
  const item = { target };
  const other = { target: { window: "w", control: { ...control, id: "y" } } };
  assert.equal(choice.match("click it"), undefined);
  choice.remember(target, point);
  choice.finish();
  for (const bad of [
    "don't click it",
    "ispe click mat karo",
    "click it and send",
    "type click it",
    "left",
    "right wala",
  ])
    assert.equal(choice.match(bad), undefined);
  const task = choice.match("Ab ispe click kar do.");
  assert.equal(task.gesture, "click");
  assert.equal(choice.match("अब इस पर क्लिक करो").anchor, task.anchor);
  assert.ok(choice.accept(task));
  assert.equal(choice.accept(task), false);
  assert.equal(hoveredControl([other, item], task.anchor, point), item);
  assert.throws(() => hoveredControl([item], task.anchor, { x: 120, y: 151 }));
  for (const changed of [
    [],
    [other],
    [item, item],
    [{ target: { window: "z", control } }],
    ...[{ name: "Send" }, { role: "link" }, { selected: true }].map((patch) => [
      { target: { window: "w", control: { ...control, ...patch } } },
    ]),
  ])
    assert.throws(() => hoveredControl(changed, task.anchor, point));
  choice.remember(target, point);
  const late = choice.match("click it");
  time = 15000;
  assert.equal(choice.accept(late), false);
});
const {
  glide,
  track,
  pageWheel,
  clickReload,
} = require("../app/pointer-tracking");
const noop = () => {};
const delay = async () => {};
test("glide stays on the path, ending exactly, and checks takeover before each move", async () => {
  const moves = [];
  let checks = 0;
  const from = { x: -333, y: 170 },
    to = { x: 755, y: 49 };
  const options = {
    delay,
    now: () => 0,
    check() {
      checks++;
    },
    move(p) {
      moves.push(p);
    },
  };
  await glide(from, to, options);
  assert.equal(moves.length, checks);
  assert.ok(moves.length > 5);
  assert.deepEqual(moves.at(-1), to);
  for (const [i, p] of moves.entries()) {
    const prev = moves[i - 1] || from;
    assert.ok(prev.x <= p.x && p.x <= to.x && p.y <= prev.y && p.y >= to.y);
  }
  moves.length = 0;
  await assert.rejects(
    glide(from, to, {
      ...options,
      check() {
        if (moves.length === 3) throw Error("Stop");
      },
    }),
    /Stop/,
  );
  assert.equal(moves.length, 3);
});
function fixture() {
  const controller = new AbortController();
  const item = (x, id = "b") => ({
    x,
    y: 100,
    left: x - 10,
    top: 90,
    w: 20,
    h: 20,
    target: {
      window: "chrome",
      control: {
        id,
        name: "Connect",
        role: "button",
        selected: null,
        x: x - 10,
      },
    },
  });
  const next = item(300),
    first = item(100);
  const guard = {
    signal: controller.signal,
    activeWindow: () => 22,
    observation: { window: 22, frame: "1", map: [first] },
    read: async () => "2",
    map: async () => [next],
    access: { run: async (_method, t) => t.control.x === 290 },
  };
  const moved = [],
    before = { target: first.target, frame: "1" },
    step = { action: "click", x: 100, y: 100 };
  const start = () =>
    track(guard, before, step, {
      check: noop,
      delay,
      travel: (s) => moved.push(s.x),
      point: () => ({ x: moved.at(-1), y: 100 }),
    });
  return { guard, first, next, before, moved, start, controller, item };
}
test("follow the same verified native identity after reflow, using a fresh screenshot", async () => {
  const f = fixture();
  const result = await f.start();
  assert.deepEqual(f.moved, [100, 300]);
  assert.equal(result.before.target, f.next.target);
  assert.equal(result.step.x, 300);
  assert.equal(f.guard.observation.frame, "2");
});
test("a lookalike, stale frame, active window change or cancellation cannot authorize a correction", async () => {
  for (const cause of [
    "id",
    "name",
    "role",
    "state",
    "window",
    "overlap",
    "cancel",
    "frame",
    "focus",
  ]) {
    const f = fixture(),
      c = f.next.target.control;
    if (cause === "id") c.id = "fake";
    if (cause === "name") c.name = "Disconnect";
    if (cause === "role") c.role = "link";
    if (cause === "state") c.selected = true;
    if (cause === "window") f.next.target.window = "other";
    if (cause === "overlap")
      f.guard.map = async () => [f.next, f.item(305, "fake")];
    if (cause === "cancel")
      f.guard.read = async () => {
        f.controller.abort();
        return "2";
      };
    if (cause === "frame") f.guard.read = async () => null;
    if (cause === "focus") f.guard.activeWindow = () => 3;
    await assert.rejects(f.start(), /Nothing was clicked/, cause);
    assert.deepEqual(f.moved, [100]);
  }
});
test("reviewed targets never change location and a moving control cannot trap the pointer", async () => {
  const f = fixture();
  f.before.reviewed = true;
  assert.equal((await f.start()).before, f.before);
  assert.deepEqual(f.moved, [100]);
  const g = fixture();
  g.guard.map = async () => [g.item(g.moved.length * 50 + 100)];
  g.guard.access.run = async (_method, t) => !t.point;
  await assert.rejects(g.start(), /Nothing was clicked/);
  assert.deepEqual(g.moved, [100, 150, 200]);
});
test("reload is a single click on a stable toolbar control in one window and selected tab", async () => {
  for (const mode of ["ok", "disabled", "other tab", "new window", "covered"]) {
    let times = 0;
    const clicks = [];
    const read = async () => {
      const again = times++ > 0;
      return {
        window: again && mode === "new window" ? "y" : "x",
        tabs: [
          { id: again && mode === "other tab" ? "b" : "a", selected: true },
        ],
        reload:
          mode === "disabled"
            ? null
            : again && mode === "covered"
              ? [20, 30]
              : [1, 2],
      };
    };
    const result = clickReload({
      reader: { read },
      move: noop,
      click: (p) => clicks.push(p),
      check: noop,
    });
    if (mode === "ok") assert.match(await result, /Reload/);
    else await assert.rejects(result);
    assert.deepEqual(clicks, mode === "ok" ? [[1, 2]] : []);
  }
});
test("scroll amount follows usable height and stays bounded", () => {
  assert.equal(pageWheel(0.5, 840), 360);
  assert.equal(pageWheel(1, 840), 720);
  assert.equal(pageWheel(-2, 840), -1440);
  assert.equal(pageWheel(5, 2000), 3000);
  for (const p of [NaN, 0, Infinity, 400])
    assert.throws(() => pageWheel(p, 900));
});
test("the immediate answer to a duplicate label is single use, short-lived and never a direction inside a sentence", () => {
  let now = 0;
  const choice = new ControlChoice(() => now);
  const ids = [
    { window: "same", id: "a" },
    { window: "same", id: "b" },
  ];
  const ask = () =>
    choice.offer(
      { kind: "target", label: "save", gesture: "move" },
      ids.map((c) => ({ ...c })),
    );
  assert.ok(ask());
  choice.finish();
  for (const bad of [
    "left click",
    "do not click right",
    "left wala mat karo",
    "turn right",
    "type right",
    "left and right",
  ])
    assert.equal(choice.match(bad), undefined);
  assert.equal(choice.match("बाएँ वाला").position, "left");
  const answer = choice.match("Right wala.");
  assert.equal(answer.position, "right");
  assert.equal(answer.gesture, "move");
  assert.ok(choice.accept(answer));
  assert.equal(choice.accept(answer), false);
  ask();
  const late = choice.match("top");
  now = 16000;
  assert.equal(choice.match("right"), undefined);
  assert.equal(choice.accept(late), false);
  ask();
  choice.finish();
  choice.finish();
  assert.equal(choice.match("the left one"), undefined);
});
