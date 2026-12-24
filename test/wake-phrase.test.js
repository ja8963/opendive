const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { Listener } = require("../app/wake");
const spec = require("../app/wake.json");

const app = (file) =>
  fs.readFileSync(path.join(__dirname, "..", "app", file), "utf8");

test("both wake phrase sets exist and don't overlap", () => {
  assert.equal(spec.wake[0], "hey open dive");
  assert.deepEqual(spec.assistant, [
    "open dive assistant",
    "hey open dive assistant",
  ]);
  for (const phrase of spec.assistant) assert(!spec.wake.includes(phrase));
});

test("the default listener wakes on Hey Open Dive", () => {
  const listener = new Listener();
  assert.equal(listener.hear("Hey Open Dive, open Notepad", 0), "open notepad");
  assert.equal(listener.hear("open dive assistant", 0), undefined);
});

test("the assistant listener wakes only on Open Dive Assistant", () => {
  const listener = new Listener(spec.assistant);
  assert.equal(listener.hear("hey open dive", 0, true), undefined);
  assert.equal(
    listener.hear("Open Dive Assistant open calculator", 0),
    "open calculator",
  );
  assert.equal(listener.hear("hey open dive assistant", 1000), "wake");
  // A command said with the phrase but heard unsure is named back.
  assert.equal(
    listener.doubt("open dive assistant open notepad"),
    "open notepad",
  );
  assert.equal(listener.doubt("hey open dive open notepad"), undefined);
  // Stop always stops.
  assert.equal(listener.hear("stop", 0), "stop");
});

test("the dashboard passes the chosen phrase to the recognizer", () => {
  const dashboard = app("dashboard.js");
  assert.match(dashboard, /"-Wake",\s*assistant \? "assistant" : "hey"/);
  assert.match(dashboard, /op === "wakePhrase" && \["hey", "assistant"\]\.includes/);
  assert.match(dashboard, /wake-phrase\.txt/);
  const html = app("dashboard.html");
  assert.match(
    html,
    /<select id="wakePhrase"[\s\S]*value="hey"[\s\S]*value="assistant"/,
  );
  assert.match(
    app("dashboard-view.js"),
    /action\("wakePhrase", \$\("wakePhrase"\)\.value\)/,
  );
  assert.match(
    app("wake.ps1"),
    /ValidateSet\('hey','assistant'\)\]\[string\]\$Wake='hey'/,
  );
});

test(
  "Windows recognizes each phrase set offline",
  { skip: process.platform !== "win32" },
  () => {
    const script = path.join(__dirname, "..", "app", "wake.ps1");
    const run = (wake) =>
      execFileSync(
        path.join(
          process.env.SystemRoot || "C:\\Windows",
          "System32/WindowsPowerShell/v1.0/powershell.exe",
        ),
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          script,
          "-TestAudio",
          "-Wake",
          wake,
        ],
        { encoding: "utf8", windowsHide: true, timeout: 120000 },
      );
    const hey = run("hey");
    assert.match(hey, /^hey open dive => hey open dive 0\.\d+/m);
    const assistant = run("assistant");
    assert.match(
      assistant,
      /^open dive assistant => open dive assistant 0\.\d+/m,
    );
    assert.match(
      assistant,
      /^open dive assistant open notepad => open dive assistant open notepad/m,
    );
  },
);
