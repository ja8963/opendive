const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { Speech } = require("../app/speech");
const { Gemini } = require("../app/gemini");
const { defaults } = require("../app/providers");
const { LocalCommands } = require("../app/commands");

function clip(phrases) {
  const calls = [],
    turns = [],
    commands = new LocalCommands();
  const speech = new Speech(
    () => {},
    async (audio, pending) =>
      turns.push(
        await speech.transcript(audio, new AbortController().signal, pending),
      ),
  );
  speech.useLocalTranscription(
    async (_audio, signal) => {
      calls.push(signal);
      return phrases[calls.length - 1];
    },
    undefined,
    (text) => commands.complete(text, "auto"),
  );
  async function feed(frames, level = 0) {
    for (let i = 0; i < frames; ++i) speech.push(Buffer.alloc(960, level));
    await tick();
  }
  return { feed, calls, turns, speech };
}

test("a 400 ms mid-sentence pause does not dispatch the first clause", async () => {
  for (const first of [
    "scroll down",
    "scroll kar do",
    "open a new tab",
    "open Chrome",
    "open Paint",
    "naye tab khol lo",
  ]) {
    const final = first + " aur phir neeche scroll karo";
    const { feed, turns, calls } = clip([first, final]);
    await feed(28, 19);
    await feed(12);
    await feed(8);
    assert.deepEqual(turns, [], first);
    await feed(9, 17);
    assert.ok(calls[0].aborted, first);
    await feed(47);
    assert.deepEqual(turns, [final], first);
  }
});

test("a short Hinglish prefix waits for a correction, but a short explicit direction stays fast", async () => {
  const prefix = clip(["scroll kar do"]);
  const direction = clip(["scroll up"]);
  for (const { feed } of [prefix, direction]) {
    await feed(9, 17);
    await feed(13);
  }
  assert.deepEqual(direction.turns, ["scroll up"]);
  assert.deepEqual(prefix.turns, []);
  await prefix.feed(10);
  assert.deepEqual(prefix.turns, []);
  await prefix.feed(1);
  assert.deepEqual(prefix.turns, ["scroll kar do"]);
  assert.equal(prefix.calls.length, 1);
});

test("a syllable at the end of the long pause restarts the wait and Stop discards the clip", async () => {
  const { feed, turns, calls, speech } = clip(["Click", "Click Cancel"]);
  await feed(16, 18);
  await feed(44);
  await feed(2, 17);
  await feed(9);
  assert.deepEqual(turns, []);
  assert.ok(calls[0].aborted);
  speech.reset();
  assert.ok(calls[1].aborted);
  await feed(50);
  assert.deepEqual(turns, []);
});

const call = {
  id: "one",
  name: "desktop",
  args: { steps: [{ action: "click", x: 8, y: 40 }] },
};
function live(t) {
  const heard = [],
    performed = [],
    actions = [],
    chimes = [],
    played = [],
    answers = [],
    sent = [];
  const bot = new Gemini("test-key", {
    provider: "gemini",
    model: defaults.gemini,
    preferences: "",
    arm() {},
    cancel() {},
    status() {},
    stopAudio() {},
    heard: (text) => heard.push(text),
    done: (text) => answers.push(text),
    desktopRequest(text) {
      if (/^new tab$/i.test(text)) return { kind: "new_tab" };
      if (/^scroll (?:up|down)$/i.test(text))
        return { kind: "scroll", dy: /up/i.test(text) ? -600 : 600 };
      if (/^hover over save$/i.test(text))
        return { kind: "target", gesture: "move", label: "save" };
    },
    performDesktop: async (task) => {
      performed.push(task);
      return "Done";
    },
    act: async (steps) => {
      actions.push(steps);
      return "Executed";
    },
    acknowledge: () => chimes.push(true),
    playAudio: (data) => played.push(data),
  });
  bot.streaming = true;
  bot.send = (x) => sent.push(x);
  t.after(() => bot.close());
  return { bot, heard, performed, actions, chimes, played, answers, sent };
}
const phrase = (transcript) => ({ spoken: true, transcript });
const end = { spoken: true, ended: true };

test("speech-end and a delayed tool cannot race a final negation", async (t) => {
  const { bot, performed, actions, chimes, played } = live(t);
  await bot.receive({ started: true });
  await bot.receive(phrase("new tab"));
  const pending = bot.receive(end);
  await bot.receive({ calls: [call], audio: [Buffer.alloc(24, 19)] });
  await bot.receive(phrase("mat kholo"));
  await pending;
  assert.deepEqual([...performed, ...actions, ...chimes, ...played], []);
});

test("a tool before the transcript waits, then follows the final direction once", async (t) => {
  const { bot, performed, actions, heard, played, chimes, sent } = live(t);
  await bot.receive({ started: true });
  await bot.receive({ calls: [call], audio: [Buffer.alloc(24, 12)] });
  const pending = bot.receive(end);
  await bot.receive(phrase("Scroll"));
  await bot.receive(phrase("up"));
  await bot.receive({ done: true });
  await pending;
  assert.equal(heard.at(-1), "Scroll up");
  assert.deepEqual(performed, [{ kind: "scroll", dy: -600 }]);
  assert.deepEqual([...actions, ...played], []);
  assert.equal(chimes.length, 1);
  assert.equal(sent[0].toolResponse.functionResponses[0].id, call.id);
});

test("a repeated cumulative transcript and duplicate end markers cannot create a second action", async (t) => {
  const { bot, performed, actions, chimes, heard } = live(t);
  for (let i = 0; i < 2; i++) {
    await bot.receive({ started: true });
    await bot.receive(phrase("New"));
    const final = { ...end, transcript: "new tab" };
    await bot.receive(final);
    await bot.receive(final);
    await bot.receive(end);
    await bot.receive({ calls: [{ ...call, id: "late" + i }] });
    assert.equal(heard.at(-1), "new tab");
    assert.equal(performed.length, i + 1);
    assert.equal(chimes.length, i + 1);
    assert.equal(bot.turn, null);
  }
  assert.deepEqual(actions, []);
});

test("Stop or interruption during the grace period cancels a hover request and ignores stale input", async (t) => {
  for (const stop of ["close", "barge", "cancel"]) {
    const { bot, actions, performed, chimes } = live(t);
    await bot.receive({ started: true });
    await bot.receive(phrase("hover over save"));
    await bot.receive({ calls: [call] });
    const pending = bot.receive(end);
    if (stop === "cancel") await bot.receive({ cancelled: [call.id] });
    else bot[stop]();
    await pending;
    assert.deepEqual([...actions, ...performed, ...chimes], []);
  }
});

test("a tool cannot click from an empty end marker or a stale partial proposal", async (t) => {
  for (const first of [null, "click"]) {
    const { bot, actions, performed, chimes, played } = live(t);
    if (first) {
      await bot.receive({ started: true });
      await bot.receive(phrase(first));
      await bot.receive({ calls: [call] });
      await bot.receive(phrase(" something else"));
    }
    const boundary = bot.receive(end);
    if (!first)
      await bot.receive({ calls: [call], audio: [Buffer.alloc(24, 17)] });
    await bot.receive({ done: true });
    await boundary;
    assert.deepEqual([...actions, ...performed, ...chimes, ...played], []);
  }
});

test("literal repeated dictation and fragmented app names stay unchanged", async (t) => {
  for (const [first, second] of [
    ["Type yes", " yes"],
    ["Open Note", "pad"],
    ["Type up", "down"],
  ]) {
    const { bot, heard } = live(t);
    await bot.receive(phrase(first));
    await bot.receive(phrase(second));
    assert.equal(heard.at(-1), first + second);
  }
});
