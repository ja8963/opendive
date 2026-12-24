// A built-in microphone that passes the microphone test (0.004 of full scale)
// can still be quieter than the fixed speech level. Speech must start anyway.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Speech, isLoud } = require("../app/speech");

const rate = 16000;
// One 20 ms block of a 220 Hz tone at the given RMS level.
function block(rms) {
  const data = Buffer.alloc(rate / 25);
  const peak = rms * Math.SQRT2;
  for (let i = 0; i < data.length / 2; i++)
    data.writeInt16LE(
      Math.round(peak * Math.sin((2 * Math.PI * 220 * i) / rate)),
      i * 2,
    );
  return data;
}
function listener() {
  let started = 0;
  const speech = new Speech(
    () => started++,
    () => {},
    () => {},
    rate,
  );
  return { speech, started: () => started };
}

test("quiet speech above a quiet room starts a request", () => {
  // About 0.008 of full scale: the microphone test hears it, the old fixed
  // level (380) did not.
  assert.equal(isLoud(block(260)), false);
  const { speech, started } = listener();
  for (let i = 0; i < 50; i++) speech.push(block(25));
  assert.equal(started(), 0);
  for (let i = 0; i < 6; i++) speech.push(block(260));
  assert.equal(started(), 1);
});

test("the same level over a noisy room is not speech", () => {
  const { speech, started } = listener();
  // A fan or traffic at 150: quiet speech at 260 isn't clearly above it.
  for (let i = 0; i < 50; i++) speech.push(block(150));
  for (let i = 0; i < 20; i++) speech.push(block(260));
  assert.equal(started(), 0);
  // Normal speech still counts, as before.
  for (let i = 0; i < 6; i++) speech.push(block(900));
  assert.equal(started(), 1);
});

test("sound below the microphone test's level never counts", () => {
  const { speech, started } = listener();
  // Near digital silence after noise suppression, then a faint sound.
  for (let i = 0; i < 50; i++) speech.push(block(2));
  for (let i = 0; i < 20; i++) speech.push(block(120));
  assert.equal(started(), 0);
});

test("loud speech starts before any background is known", () => {
  const { speech, started } = listener();
  for (let i = 0; i < 6; i++) speech.push(block(900));
  assert.equal(started(), 1);
});
