// Run with node scripts/start.js scripts/check-gemini-mic.js [path-to-app.asar]
// Fresh profile, synthetic stereo input, blank screen, simulated Live server.
const { app, BrowserWindow } = require("electron");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const delay = require("node:timers/promises").setTimeout;
const assert = require("node:assert/strict");
const repo = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, "..");
const dir = fs.mkdtempSync(
  path.join(require("node:os").tmpdir(), "dashboard-gemini-mic-"),
);
app.setPath("userData", dir);
app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
for (const name of Object.keys(process.env))
  if (/API_KEY|^OPEN_DIVE_/.test(name)) delete process.env[name];
process.env.GEMINI_API_KEY = "test-only";
fs.writeFileSync(path.join(dir, "dashboard-sound.txt"), "off");
fs.writeFileSync(
  path.join(dir, "preferences.json"),
  JSON.stringify({
    provider: "gemini",
    models: { gemini: "gemini-4-live" },
    autoListen: false,
    automaticUpdates: false,
  }),
);
const gemini = require(path.join(repo, "app/gemini"));
let quiet = 0,
  audible = 0,
  connections = 0;
class Live extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  constructor() {
    super();
    connections++;
    setImmediate(() => this.emit("open"));
  }
  send(data) {
    const message = JSON.parse(data);
    if (message.setup) {
      if (connections === 1)
        return this.emit(
          "error",
          Object.assign(Error("test"), { code: "ETIMEDOUT" }),
        );
      return this.emit("message", JSON.stringify({ setupComplete: {} }));
    }
    const audio = message.realtimeInput?.audio;
    if (!audio) return;
    assert.equal(audio.mimeType, "audio/pcm;rate=16000");
    const bytes = Buffer.from(audio.data, "base64");
    assert.equal(bytes.length, 640);
    if (!bytes.some((n) => n)) return quiet++;
    if (++audible === 12)
      this.emit(
        "message",
        JSON.stringify({
          serverContent: { inputTranscription: { text: "Hello Open Dive" } },
        }),
      );
  }
  close() {
    this.readyState = 3;
  }
}
gemini.Gemini = class extends gemini.Gemini {
  constructor(key, callbacks) {
    super(
      key,
      {
        ...callbacks,
        frame: async () => "",
        act: async () => {
          throw Error("No desktop actions");
        },
      },
      Live,
    );
  }
};
const find = (name) =>
  BrowserWindow.getAllWindows().find((w) =>
    w.webContents.getURL().endsWith(name),
  );
async function until(fn) {
  for (let i = 0; i < 125; i++) {
    const result = await fn();
    if (result) return result;
    await delay(100);
  }
  throw Error(
    "Timeout: " +
      fn +
      " quiet=" +
      quiet +
      " sound=" +
      audible +
      " connections=" +
      connections,
  );
}
require(path.join(repo, "app/main"));
(async () => {
  const hub = await until(() => find("dashboard.html"));
  const bar = await until(() => find("bar.html"));
  const js = (s) => hub.webContents.executeJavaScript(s);
  const barJS = (s) => bar.webContents.executeJavaScript(s);
  await until(() =>
    js("document.getElementById('model').textContent.includes('Gemini')"),
  );
  await js(
    `navigator.mediaDevices.enumerateDevices=async()=>[{kind:"audioinput",label:"USB headset",deviceId:"headset"}];true`,
  );
  await barJS(`
    navigator.mediaDevices.getDisplayMedia=async()=>document.createElement('canvas').captureStream(1);
    window.inputs=[];
    navigator.mediaDevices.getUserMedia=async ({audio})=>{
      const id=audio?.deviceId?.exact||"default";
      window.inputs.push(id);
      const ac=new AudioContext();
      const out=ac.createMediaStreamDestination();
      const merger=ac.createChannelMerger(2);
      const source=ac.createOscillator();
      const volume=ac.createGain();
      volume.gain.value=id==="headset"?0.025:0;
      source.connect(volume).connect(merger,0,1);
      merger.connect(out);
      source.start();
      await ac.resume();
      window.generator=ac;
      return out.stream;
    };
    true`);
  const start = async () => {
    hub.restore();
    hub.show();
    hub.focus();
    await until(() => hub.isFocused());
    await js("document.getElementById('mic').click()");
  };
  await start();
  await until(() =>
    barJS(
      "document.getElementById('sheet').textContent.includes('internet connection')",
    ),
  );
  assert.deepEqual(await barJS("window.inputs"), []);
  console.log("Connection failure shown before microphone starts");
  await start();
  await until(() =>
    barJS("document.getElementById('sheet').dataset.kind==='quiet-input'"),
  );
  assert.ok(quiet >= 300);
  assert.equal(audible, 0);
  console.log("Silent default input identified", quiet);
  await barJS("document.querySelector('#sheet button.pri').click()");
  await until(() =>
    js(
      "!document.getElementById('voice').hidden && document.getElementById('micInput').options.length===2",
    ),
  );
  await until(() => hub.isFocused());
  await js(
    "const selectMic=document.getElementById('micInput');selectMic.value='headset';selectMic.dispatchEvent(new Event('change'));true",
  );
  await until(() => js("pilot.send('state').then(d=>d.micDevice==='headset')"));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, "preferences.json"))).micDevice,
    "headset",
  );
  await js("document.querySelector('[data-tab=home]').click()");
  await start();
  await until(() => audible >= 12);
  await until(() =>
    js("document.getElementById('hint').textContent.includes('Hello Open Dive')"),
  );
  assert.deepEqual(await barJS("window.inputs"), ["default", "headset"]);
  console.log(
    "Right-channel headset reached Live as 16 kHz mono PCM, mock transcript received",
    audible,
  );
  await js("pilot.send('stop')");
  await until(() => barJS("stream===null && !voice"));
  console.log("Audio capture released after Stop");
  app.exit(0);
})().catch((error) => {
  console.error(error);
  app.exit(1);
});
