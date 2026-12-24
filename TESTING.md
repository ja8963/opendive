# Testing Open Dive

Run `npm ci` and then `npm test`. The same tests run with `npm run check`.
Run a single file with `node --test test/<name>.test.js`. The tests need no network access.

## Windows integration tests

Run each check separately on a Windows desktop with Chrome installed. Leave
the pointer and keyboard idle while the check owns a temporary window.
The tests stop if another application takes over the target.

```powershell
node scripts/start.js scripts/check-gemini-pause.js
node scripts/start.js scripts/check-command-chain.js
node scripts/start.js scripts/check-gemini-pause.js --actions
node scripts/start.js scripts/check-gemini-pause.js --tabs
node scripts/start.js scripts/check-gemini-pause.js --snap
node scripts/start.js scripts/check-gemini-pause.js --editor
node scripts/start.js scripts/check-window-tasks.js
node scripts/start.js scripts/check-update-ui.js
node scripts/start.js scripts/check-chatgpt-mic.js
node scripts/start.js scripts/check-gemini-mic.js
node scripts/start.js scripts/check-analytics.js
node scripts/start.js scripts/check-layout.js
node scripts/start.js scripts/check-tasks.js
node scripts/start.js scripts/check-window-lifecycle.js --bar-test
```

The editor test requires VS Code to be installed and closed. Chrome runs
with an isolated profile. The browser test reads the selected tab title
after the page records a real click and a positive scroll offset.
The `--actions` check feeds transcripts to the live voice handler and moves
the Windows pointer in that profile. It verifies a hover, a button moving
on approach, a single click, a repeated pause, mute, a choice between two
buttons with the same name, a follow-up click, reload, scrolling in both
directions and new tabs. The search opens an offline test page.
The command sequence test uses two local Electron windows in place of
Notepad and Chrome. Analytics and email checks use local test data.

Both microphone checks use simulated audio and provider responses in a
temporary profile. The Gemini check covers connection failure, silent input,
switching to a headset with audio on the right channel, and releasing the mic.
To test a Windows build, pass its `win-unpacked/resources/app.asar` path
after `check-gemini-mic.js`.

## Optional live voice tests

`node scripts/start.js scripts/check-live-voice.js --use-dashboard-connection`
uses the configured Gemini connection and consumes API quota. Add `--hinglish`
for the second set of phrases. These checks use synthetic speech and a
test image. They record the requested actions without executing them.
Use `--browser --tracking` together for ten browser, pointer, playback
and arithmetic prompts. The check uses Windows speech synthesis.
Add `--trace-synthetic` to see the resulting transcripts.
