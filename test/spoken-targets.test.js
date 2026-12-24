const test = require("node:test");
const assert = require("node:assert/strict");
const { controlMap, nameScore } = require("../app/controls/map");
const { spokenControl, mediaControl } = require("../app/controls/spoken");
const { identify } = require("../app/visual-target");
const { expectation, proves } = require("../app/evidence");

const bounds = { x: -1250, y: 0, width: 1250, height: 1000 };
function button(name, x = 80, y = 180, id = "a", role = "button") {
  return { name, id, role, x: bounds.x + x, y, width: 110, height: 44 };
}
const map = (...controls) => controlMap({ window: "app", controls }, bounds);
const ignore = async () => {};
function rig(items) {
  const selected = [];
  const controller = new AbortController();
  const guard = {
    activeWindow: () => "app",
    observation: { map: items },
    select: async (item) => {
      selected.push(item);
    },
    read: async () => "test image",
    observe: ignore,
    delay: ignore,
    signal: controller.signal,
  };
  return {
    guard,
    controller,
    selected,
    resolve: (label, params = {}, smart = true, check = ignore) =>
      identify(
        guard,
        { kind: "target", label, ...params },
        { action: params.gesture || "click", target: label },
        check,
        smart,
        ignore,
        "app",
      ),
  };
}
test("a unique spoken control is selected by verified identity in physical display coordinates", async () => {
  for (const phrase of [
    "Connect wale button",
    "कनेक्ट बटन",
    "conect",
    "Konekt",
    "कनेक्त",
    "con nect",
    "conenct",
  ]) {
    const first = button("Connect (Ctrl+Shift+K)");
    const app = rig(map(first, button("Disconnect", 470, 280, "b")));
    const selected = await app.resolve(phrase);
    assert.equal(selected.target, first.name);
    assert.equal(selected.ordinalOnly, true);
    assert.equal(selected.goal, true);
    assert.equal(selected.x, 108);
    assert.equal(selected.y, 202);
    assert.deepEqual(
      app.selected.map((c) => c.target.control.id),
      ["a"],
    );
    const goal = expectation(selected, null, app.guard.observation.map);
    assert.equal(proves(goal, map({ ...first, name: "Connected" })), true);
    assert.equal(
      proves(goal, map({ ...first, name: "Connected", id: "other" })),
      false,
    );
  }
});
test("an exact match outranks an ASR correction, Hindi vowel signs remain distinct", () => {
  const controls = map(button("कनेक्ट"), button("Connect", 260, 180, "b"));
  assert.equal(spokenControl(controls, { label: "कनेक्ट" }, true), controls[0]);
  assert.equal(spokenControl(controls, { label: "Konekt" }, false), undefined);
  assert.equal(nameScore("बिल", "बाल"), 0);
  assert.equal(nameScore("बिल", "बिल"), 3);
});
test("no substring, arbitrary near-spelling, role change or high-cost inference", async () => {
  for (const [spoken, visible, role] of [
    ["connect", "Disconnect"],
    ["disconnect", "Connect"],
    ["konekt", "Connect and pay"],
    ["contact", "Connect"],
    ["concert", "Connect"],
    ["connect", "Reconnect"],
    ["send", "Send all"],
    ["seend", "Send"],
    ["deleet", "Delete"],
    ["py", "Pay"],
    ["konekt", "Connect", "field"],
    ["save", "Save as"],
    ["copy", "Copy link"],
  ]) {
    const found = spokenControl(
      map(button(visible, 80, 180, "a", role)),
      { label: spoken },
      true,
    );
    assert.equal(found, undefined, spoken + " to " + visible);
  }
  const app = rig(map(button("Connect", 80, 180, "a", "link")));
  await assert.rejects(app.resolve("connect", { role: "button" }), /identify/);
  assert.deepEqual(app.selected, []);
});
test("duplicate labels require an unambiguous side and no occlusion", async () => {
  const items = map(button("Connect"), button("Connect", 620, 180, "b"));
  const app = rig(items);
  await assert.rejects(app.resolve("connect"), { code: "AMBIGUOUS_CONTROL" });
  await assert.rejects(app.resolve("connect", { position: "bottom" }), {
    code: "AMBIGUOUS_CONTROL",
  });
  for (const [position, index] of [
    ["right", 1],
    ["left", 0],
  ]) {
    const step = await app.resolve("connect button", { position });
    assert.equal(step.x, items[index].x);
    assert.equal(app.selected.at(-1), items[index]);
  }
  const stacked = rig(map(button("Connect"), button("Connect", 85, 440, "b")));
  await assert.rejects(stacked.resolve("Konekt", { position: "left" }), {
    code: "AMBIGUOUS_CONTROL",
  });
  for (const [position, id] of [
    ["top", "a"],
    ["bottom", "b"],
  ]) {
    await stacked.resolve("konekt", { position });
    assert.equal(stacked.selected.at(-1).target.control.id, id);
  }
  const overlapping = rig(
    map(button("Connect"), button("Delete", 85, 180, "b")),
  );
  await assert.rejects(overlapping.resolve("Connect"), /covered/);
  assert.deepEqual(overlapping.selected, []);
});
test("hover resolves an accessible position, never a default pointer or an implicit click", async () => {
  const app = rig(
    map(
      button("Search", 60, 180, "a", "field"),
      button("Search", 340, 180, "b"),
    ),
  );
  const move = await app.resolve("search", { gesture: "move" });
  assert.equal(move.action, "move");
  assert.equal(move.x, 316);
  assert.equal(app.selected[0].role, "button");
  await assert.rejects(app.resolve("Missing", { gesture: "move" }), /identify/);
  assert.equal(app.selected.length, 1);
});
test("a clarification can select only an original native control in the same window", async () => {
  const left = button("Connect"),
    right = button("Connect", 680, 180, "b");
  const first = rig(map(left, right));
  let choices;
  await assert.rejects(first.resolve("connect"), (err) => {
    choices = err.choices;
    return err.code === "AMBIGUOUS_CONTROL";
  });
  assert.deepEqual(choices, [
    { window: "app", id: "a" },
    { window: "app", id: "b" },
  ]);
  const follow = { choices, position: "left" };
  // A rerender can reorder the native snapshot. Check identities, not indexes.
  const moved = rig(map(right, { ...left, x: left.x + 22 }));
  await moved.resolve("connect", follow);
  assert.equal(moved.selected[0].target.control.id, "a");
  for (const items of [
    map({ ...left, id: "new" }, right),
    map(right),
    map(left, { ...right, id: "a" }),
    map(left, right, button("Connect", 880, 180, "third")),
    controlMap({ window: "another", controls: [left, right] }, bounds),
  ]) {
    const app = rig(items);
    await assert.rejects(app.resolve("connect", follow), {
      code: "STALE_CONTROL_CHOICES",
    });
    assert.deepEqual(app.selected, []);
  }
  for (const smart of [true, false]) {
    const empty = rig([]);
    empty.guard.read = async () => "data:image/png;base64,must-not-be-decoded";
    await assert.rejects(
      empty.resolve("connect", { choices }, smart),
      /identify/,
    );
    assert.deepEqual(empty.selected, []);
  }
});
test("window change or cancellation before target selection stops the lookup", async () => {
  const app = rig(map(button("Connect")));
  let count = 0;
  await assert.rejects(
    app.resolve("connect", {}, true, () => {
      if (++count === 2) app.guard.activeWindow = () => "wrong";
    }),
    /active window changed/,
  );
  assert.deepEqual(app.selected, []);
  const other = rig(map(button("Connect")));
  await assert.rejects(
    other.resolve("connect", {}, true, () => other.controller.abort()),
    { name: "AbortError" },
  );
  assert.deepEqual(other.selected, []);
});
test("a player action is idempotent and requires the same player control to change", async () => {
  for (const [request, before, after] of [
    ["pause", "Pause (k)", "Play (k)"],
    ["play", "Play video", "Pause video"],
    ["mute", "Mute (m)", "Unmute (m)"],
    ["unmute", "Unmute video", "Mute video"],
    ["pause", "रोकें (k)", "चलाएं (k)"],
    ["mute", "म्यूट करें (m)", "अनम्यूट करें (m)"],
  ]) {
    const base = button(before);
    const items = map(base);
    const app = rig(items);
    const step = await app.resolve(request, { media: true });
    assert.equal(step.media, request);
    assert.equal(step.target, before);
    assert.equal(step.ordinalOnly, true);
    const goal = expectation(step, null, items);
    assert.equal(goal.kind, "media");
    const inverse = { ...base, name: after };
    assert.equal(proves(goal, map(inverse)), true);
    assert.equal(proves(goal, items), false);
    assert.equal(proves(goal, map({ ...inverse, id: "other" })), false);
    assert.equal(proves(goal, map({ ...inverse, y: 580 })), false);
    assert.equal(
      proves(
        goal,
        controlMap({ window: "other", controls: [inverse] }, bounds),
      ),
      false,
    );
    const done = rig(map(inverse));
    assert.equal(await done.resolve(request, { media: true }), null);
    assert.equal(done.selected.length, 1);
  }
});
test("ambiguous players and microphone controls fail closed", async () => {
  const duplicate = rig(
    map(button("Pause (k)"), button("Play (k)", 480, 180, "b")),
  );
  await assert.rejects(duplicate.resolve("pause", { media: true }), {
    code: "AMBIGUOUS_CONTROL",
  });
  for (const title of [
    "Mute",
    "Mute microphone",
    "Unmute mic",
    "Mute tab",
    "Mute (k)",
    "Mute all",
  ]) {
    assert.equal(
      mediaControl(map(button(title)), { label: "mute" }),
      undefined,
    );
  }
  const controls = map(button("Pause"), button("Mute", 220, 180, "audio"));
  assert.equal(mediaControl(controls, { label: "mute" }).item, controls[1]);
  assert.equal(mediaControl(controls, { label: "unmute" }).satisfied, true);
  assert.equal(
    mediaControl(map(button("Mute", 80, 180, "a", "link")), { label: "mute" }),
    undefined,
  );
});
test("Hinglish click and hover phrases retain role, gesture and position through selection", async () => {
  const { planRequest } = require("../app/task-plan");
  const { desktopRequest } = require("../app/desktop-voice");
  const targets = map(
    button("Desk Connect"),
    button("Desk Connect", 620, 180, "b"),
  );
  for (const [phrase, gesture, id] of [
    ["right wale Desk Connect button pe click kar do", "click", "b"],
    ["left Desk Konekt button pe click kar do", "click", "a"],
    ["move the mouse to the right Desk Connect button", "move", "b"],
  ]) {
    const task =
      planRequest(phrase, "win32") || desktopRequest(phrase, "win32");
    assert.equal(task?.kind, "target", phrase);
    const app = rig(targets);
    const step = await app.resolve(task.label, task);
    assert.equal(step.action, gesture, phrase);
    assert.equal(app.selected[0].target.control.id, id, phrase);
    assert.equal(step.target, "Desk Connect");
  }
});
