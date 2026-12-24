const test = require("node:test"),
  assert = require("node:assert/strict");
const { Listener } = require("../app/wake");
const { local } = require("../app/commands");
test("live wake accepts a named shortcut but never arms unprefixed follow-ups", () => {
  const s = new Listener();
  assert.equal(s.hear("Hey Open Dive, open Chrome", 1, true), "open chrome");
  assert.equal(s.hear("open calculator", 2, true), undefined);
  assert.equal(s.hear("Hey Open Dive", 3, true), "wake");
  assert.equal(s.hear("stop", 4, true), "stop");
});
test("standby ignores incidental commands", () => {
  const s = new Listener();
  assert.equal(s.hear("open chrome"), undefined);
  assert.equal(s.hear("hey open dive don't open chrome"), undefined);
});
test("wake and follow-ups expire after silence", () => {
  const s = new Listener();
  assert.equal(s.hear("Hey Open Dive", 0), "wake");
  assert.equal(s.hear("open calculator", 29000), "open calculator");
  assert.equal(s.hear("scroll down", 46000), "scroll down");
  assert.equal(s.hear("open chrome", 76001), undefined);
});
test("combined, capability question, sleep and stop", () => {
  const s = new Listener();
  assert.equal(s.hear("Hey Open Dive, notepad kholo"), "open notepad");
  assert.equal(s.hear("what can you do"), "help");
  assert.equal(s.hear("go to sleep"), "sleep");
  assert.equal(s.hear("open notepad"), undefined);
  assert.equal(s.hear("stop"), "stop");
});
test("only known non-destructive shortcuts accepted", () => {
  const s = new Listener();
  s.hear("hey open dive");
  for (const x of [
    "open notepad",
    "open calculator",
    "open chrome",
    "scroll down",
    "scroll up",
  ])
    assert.ok(local(s.hear(x)));
  for (const x of ["click", "type yes", "press enter", "delete", "send"])
    assert.equal(s.hear(x), undefined);
});

test("Hi Open Dive and Hello Open Dive wake Open Dive too", () => {
  const { Listener } = require("../app/wake");
  const listener = new Listener();
  assert.equal(listener.hear("Hi Open Dive", 0), "wake");
  assert.equal(
    listener.hear("hello open dive open notepad", 1),
    "open notepad",
  );
});
