const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { loudness } = require("../app/wave");

function processor(sampleRate = 16000) {
  const frames = [];
  let worklet;
  vm.runInNewContext(fs.readFileSync(require.resolve("../app/audio"), "utf8"), {
    sampleRate,
    AudioWorkletProcessor: class {
      port = { postMessage: (b) => frames.push(new Int16Array(b.slice(0))) };
    },
    registerProcessor(name, Type) {
      assert.equal(name, "pcm");
      worklet = new Type();
    },
  });
  return {
    frames,
    send(...levels) {
      const channels = levels.map((level) =>
        Float32Array.from(
          { length: 128 },
          (_, i) => level * Math.sin((i * Math.PI) / 16),
        ),
      );
      for (let i = 0; i < 30; i++) worklet.process([channels]);
    },
  };
}

for (const rate of [16000, 24000]) {
  test(
    "real PCM worklet handles stereo and right-only inputs at " + rate,
    () => {
      for (const levels of [[0, 0.2], [0.2, 0], [0.2, -0.2], [0.2]]) {
        const { frames, send } = processor(rate);
        send(...levels);
        assert.equal(frames.length, 3840 / (rate / 50));
        for (const frame of frames) {
          assert.equal(frame.byteLength, rate / 25);
          assert.ok(loudness(frame) > 0.8);
          assert.equal(Math.max(...frame), 6553);
        }
      }
    },
  );
}

test("a quiet headset gets bounded gain without lifting silence or clipping loud signals", () => {
  const { frames, send } = processor();
  send(0, 0);
  assert.ok(frames.every((frame) => loudness(frame) === 0));
  send(0, 0.005);
  assert.ok(Math.max(...frames.at(-1)) > 600);
  send(1, 0);
  assert.equal(Math.max(...frames.at(-1)), 32767);
  assert.equal(Math.min(...frames.at(-1)), -32767);
  send(0, 0);
  assert.equal(loudness(frames.at(-1)), 0);
});

test("retrying an incompatible audio driver keeps the selected device", async () => {
  const attempts = [];
  const getUserMedia = async ({ audio }) => {
    attempts.push(audio);
    if (attempts.length === 1)
      throw new DOMException("device", "NotReadableError");
    return "selected";
  };
  const open = vm.compileFunction(
    fs.readFileSync(require.resolve("../app/mic-input"), "utf8") +
      "\nreturn openMicrophoneInput",
    ["navigator", "setTimeout"],
  )({ mediaDevices: { getUserMedia } }, (fn) => fn());
  assert.equal(await open("headset", () => true), "selected");
  assert.deepEqual(
    attempts.map((a) => a.deviceId.exact),
    ["headset", "headset"],
  );
  assert.equal(attempts[1].channelCount, undefined);
});
