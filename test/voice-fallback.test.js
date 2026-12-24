// A ChatGPT account without an audio model must not leave voice dead, and
// must not be reported as a microphone problem.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { setImmediate: tick } = require("node:timers/promises");
const { Subscription } = require("../app/codex");
const { trouble } = require("../app/trouble");
const { translate } = require("../app/i18n");

class VisionOnly {
  messages = [];
  account() {
    return true;
  }
  async request(method, p) {
    this.messages.push({ method, p });
    if (method === "model/list")
      return { data: [{ model: "vision", inputModalities: ["image"] }] };
    if (method === "thread/start") return { thread: { id: "test" } };
  }
  send() {}
  close() {}
}
function session(overrides) {
  const errors = [];
  const listed = [];
  const bot = new Subscription(
    null,
    {
      arm() {},
      cancel() {},
      status() {},
      preferences: "",
      voiceSession: true,
      catalog: (models) => listed.push(...models),
      error: (message) => errors.push(message),
      ...overrides,
    },
    VisionOnly,
  );
  return { bot, errors, listed };
}
const noAudio =
  "No ChatGPT model on this account accepts microphone audio. Use dictation or choose another voice provider.";

test("an account without an audio model hands voice back to the caller", async () => {
  const { bot, errors, listed } = session({ audioFallback: true });
  await assert.rejects(bot.voiceReady(), (e) => e.code === "noAudioModel");
  await tick();
  // No banner: the caller starts a session with speech on this PC instead.
  assert.deepEqual(errors, []);
  // The catalog was seen first, so the caller knows no model takes audio.
  assert.deepEqual(
    listed.filter((m) => m.audio),
    [],
  );
  assert.equal(listed.length, 1);
  // No thread was opened for a session that is about to be replaced.
  assert(!bot.server.messages.some((m) => m.method === "thread/start"));
  bot.close();
});

test("without speech on this PC the missing audio model is still reported", async () => {
  const { bot, errors } = session({});
  await assert.rejects(bot.voiceReady(), /accepts microphone audio/);
  await tick();
  assert.deepEqual(errors, [noAudio]);
  assert(bot.closed);
});

test("a local-speech session on the same account starts normally", async () => {
  const { bot, errors } = session({ audioFallback: true, localVoice: true });
  await bot.ready;
  assert.deepEqual(errors, []);
  assert.equal(bot.rate, 16000);
  assert.equal(bot.threadId, "test");
  bot.close();
});

test("the missing audio model is not shown as a microphone problem", () => {
  for (const lang of ["en", "ko", "zh-Hans", "zh-Hant"]) {
    const tr = (text, values) => translate(lang, text, values);
    const page = trouble(noAudio, {
      connection: "chatgpt",
      platform: "win32",
      tr,
    });
    assert.equal(page.id, "voiceModel", lang);
    assert.notEqual(page.title, tr("Open Dive can’t hear you"), lang);
    assert(!/\{computer\}|\{service\}/.test(page.text), lang);
  }
  const page = trouble(noAudio, {
    connection: "chatgpt",
    platform: "win32",
    tr: (text, values) => translate("en", text, values),
  });
  assert.match(page.text, /Use direct ChatGPT audio/);
  assert.match(page.text, /this PC/);
  // A real microphone problem keeps its own page.
  assert.equal(
    trouble("Open Dive couldn’t open the microphone.", {
      connection: "chatgpt",
      platform: "win32",
      tr: (text) => text,
    }).id,
    "microphone",
  );
});

test("voice start retries with speech on this PC and logs both ends", () => {
  const main = readFileSync(join(__dirname, "../app/main.js"), "utf8");
  const start = main.slice(main.indexOf("async function startListening("));
  const body = start.slice(0, start.indexOf("\n}\n"));
  // The retry runs only for this error, only while the request is current,
  // and only when the new session would use local speech.
  assert.match(body, /error\?\.code !== "noAudioModel"/);
  assert.match(body, /requested !== epoch/);
  assert.match(body, /!localSpeech\(\)/);
  assert.match(body, /client = connect\(true\);\s+await client\.voiceReady\(\);/);
  assert.match(body, /voiceLog\(\s*"start: provider="/);
  assert.match(main, /localVoice: mode === "chatgpt" && localSpeech\(\)/);
  assert.match(main, /audioFallback: mode === "chatgpt" && voiceSession && !!whisper/);
  assert.match(main, /endAudioLog\(message \? "problem" : "ended"\)/);
});

test("the dashboard mic starts the bar's voice session for ChatGPT with Whisper", () => {
  const read = (file) => readFileSync(join(__dirname, "../app", file), "utf8");
  const dashboard = read("dashboard.js");
  // Windows dictation only puts one English draft in the box. It is used
  // only when the bar can't run a voice session.
  assert.match(
    dashboard,
    /if \(op === "dictate" \|\| !adapter\.state\(\)\.barVoice\) \{\s+dictate\(\);/,
  );
  assert.match(dashboard, /\(startLive && !adapter\.state\(\)\.barVoice\)/);
  assert.match(dashboard, /if \(cloud && !adapter\.state\(\)\.barVoice\)/);
  assert.doesNotMatch(dashboard, /adapter\.state\(\)\.direct/);
  const main = read("main.js");
  assert.match(
    main,
    /barVoice:\s+configured\(\) &&\s+config\.voice !== false &&\s+\(hearsDirectly\(\) \|\| \(provider\(\) === "chatgpt" && !!whisper\)\)/,
  );
  const view = read("dashboard-view.js");
  assert.match(view, /d\.barVoice\s+\? "Start voice\. Your speech becomes text on this PC"/);
  assert.match(view, /\$\("mode"\)\.value === "live" && !current\.barVoice/);
});

test("voice.log names what ended a session without folders", () => {
  const main = readFileSync(join(__dirname, "../app/main.js"), "utf8");
  const start = main.indexOf("function stopCaller()");
  const source = main.slice(start, main.indexOf("\n}\n", start) + 2);
  const make = new Function("Error", source + "; return stopCaller;");
  const stack = (frames) =>
    make(() => ({ stack: ["Error", "a", "b", "c", ...frames].join("\n") }))();
  assert.equal(
    stack([
      "    at IpcMainImpl.<anonymous> (C:\\Users\\someone\\AppData\\Local\\Programs\\open-dive\\resources\\app.asar\\app\\main.js:3940:3)",
      "    at C:\\Program Files\\x y\\app\\main.js:12:5",
      "    at new Promise (<anonymous>)",
    ]),
    "IpcMainImpl.<anonymous> main.js:3940 < main.js:12 < new Promise ",
  );
  assert.match(main, /" by " \+\s+stopCaller\(\)/);
});

test("speech starting doesn't make a starting voice session lose the screen", () => {
  const main = readFileSync(join(__dirname, "../app/main.js"), "utf8");
  const handler = main.slice(
    main.indexOf("setDisplayMediaRequestHandler("),
    main.indexOf("// GNOME forgets skipTaskbar"),
  );
  // The screen request is refused only when the session stopped meanwhile,
  // not when local speech cancelled the turn (epoch) at the first word.
  assert.match(handler, /const token = stops;/);
  assert.match(handler, /if \(token !== stops\) return callback\(\{\}\);/);
  assert.doesNotMatch(handler, /epoch/);
  const body = (name) => {
    const at = main.indexOf("function " + name + "(");
    return main.slice(at, main.indexOf("\n}\n", at));
  };
  assert.match(body("stop"), /^function stop\(message = ""\) \{\s+stops\+\+;/);
  assert.doesNotMatch(body("cancel"), /stops/);
  assert.match(body("cancel"), /epoch\+\+/);
});
