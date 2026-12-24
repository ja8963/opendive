<div align="center">

<h1><img src="assets/icon.svg" width="44" align="middle" alt="" /> Open Dive</h1>

**Control your Windows PC by voice or text, in Hindi, English or Hinglish.**

Open apps, click buttons, type, scroll, arrange windows and take screenshots by asking.
Bring your own AI: ChatGPT, Gemini, OpenAI, OpenRouter, a local model and more.

[![MIT license](https://img.shields.io/badge/license-MIT-475569?style=flat-square)](LICENSE)
[![Windows 10/11](https://img.shields.io/badge/Windows-10%20%7C%2011%20x64-0e7490?style=flat-square)](#install)
[![Electron](https://img.shields.io/badge/Electron-45-47848f?style=flat-square)](https://www.electronjs.org/)
[![Version](https://img.shields.io/badge/version-0.9.3-5365bc?style=flat-square)](package.json)

</div>

---

## Contents

- [What it does](#what-it-does)
- [Highlights](#highlights)
- [Install](#install)
- [Connect an AI](#connect-an-ai)
- [Voice](#voice)
- [Tools from MCP servers](#tools-from-mcp-servers)
- [Privacy](#privacy)
- [Safety](#safety)
- [Troubleshooting](#troubleshooting)
- [Build from source](#build-from-source)
- [Project layout](#project-layout)
- [License](#license)

## What it does

Open Dive is a desktop assistant. You say or type what you want, and it does it on your screen.

| Ask | What happens |
| --- | --- |
| “Naye tab mein YouTube kholo.” | Opens a new browser tab with YouTube |
| “Aadha page neeche scroll karo.” | Scrolls the page down by half a screen |
| “Notepad kholo.” → “Type meeting at ten.” | Opens Notepad and types the text |
| “Review button par mouse le jao.” → “Ab ispe click karo.” | Points at the button, then clicks it |
| “Chrome aur Notepad side by side laga do.” | Places the two windows side by side |
| “Screenshot lo.” | Saves a PNG in your Pictures folder |

- **Ctrl + Space** shows or hides the floating bar. **Esc** stops the current task.
- Simple commands such as “Open Chrome” or “Scroll down” run on your PC without any AI account.
- Everything else goes to the AI you connect. It sees your screen while a task runs and decides the steps.

## Highlights

- **Tools from MCP servers.** Connect [Model Context Protocol](https://modelcontextprotocol.io/) servers (stdio or Streamable HTTP) so the AI can use their tools. One-click presets for files, memory and a browser. Every server stays off until you turn it on, and calls ask first.
- **Speech on your PC.** The Windows installer can include [whisper.cpp](https://github.com/ggml-org/whisper.cpp), so your voice turns into text on your computer. ChatGPT accounts without an audio model (for example ChatGPT Go) switch to it automatically.
- **Voice that starts reliably.** The dashboard mic and the wake phrase now start a real voice session for ChatGPT. Starting to talk no longer ends a session that is still opening.
- **A choice of wake phrase.** Pick “Hey Open Dive” or “Open Dive Assistant”. The second is less likely to wake by mistake.
- **Clear pause messages.** When Open Dive pauses, it says why: a key, a mouse button, the mouse moving, or another window. A false pause on displays scaled to 125% is fixed.
- **Gemini on slow connections.** Screen frames wait while the upload catches up, so your voice keeps going through.
- **No update checks or usage analytics.** Both are turned off in this build.
- **Diagnostic logs.** Three local logs help trace a failure. They never contain what you type or say. See [Troubleshooting](#troubleshooting).

## Install

Open Dive is tested on **Windows 10 and 11 (x64)**.

1. Download `OpenDive-<version>-win-x64-Setup.exe` from [Releases](https://github.com/ja8963/OpenDive/releases), if one is published, or [build it yourself](#build-from-source).
2. Run it. It installs for your user account only, without admin rights.
3. Windows SmartScreen may warn you, because the installer is not code-signed. Choose **More info → Run anyway** only if you trust where the file came from.
4. Open Dive starts in the system tray. Press **Ctrl + Space** to show the bar.

The installer is about 180 MB because it includes the speech engine and its model.

> The project also contains macOS and Linux code, but only the Windows build is tested.

## Connect an AI

Open the dashboard from the tray icon and go to **Connections**.

| Connection | What you need | Voice |
| --- | --- | --- |
| **ChatGPT** | Your ChatGPT account. Open Dive downloads OpenAI's Codex connector from npm the first time you sign in. | Speech becomes text on your PC, then goes to ChatGPT. Direct audio needs an account with an audio model. |
| **Google Gemini** | An API key from [Google AI Studio](https://aistudio.google.com/apikey) | Gemini Live hears you directly |
| **OpenAI** | An API key from the [OpenAI platform](https://platform.openai.com/api-keys) (paid) | Realtime model hears you directly |
| **OpenRouter** | A key from [OpenRouter](https://openrouter.ai/keys). Pick a model with image and tool support. | Depends on the model |
| **Vercel, DeepSeek, TrustedRouter** | An API key from the service | Speech becomes text on your PC (bar mic) |
| **Ollama, your own server, on-device AI** | A model running on your computer or network | Speech becomes text on your PC (bar mic) |

- API keys are encrypted with Windows' secure storage and stay on your PC.
- Free tiers and prices change. Check your provider's pricing before you start live voice, because it streams your screen.

## Voice

- **Start:** click the mic in the bar or the dashboard, or say the wake phrase.
- **Wake phrase:** go to **Voice**, pick **Hey Open Dive** or **Open Dive Assistant**, and turn it on. Windows speech recognition listens for it on your PC. Nothing is sent anywhere until it wakes.
- **Microphone:** choose your input under **Voice → Audio input** and click **Test microphone**. The test stays on your PC.
- **Speech on your PC:** with ChatGPT and other text connections, the bundled Whisper turns your speech into text, then Open Dive sends only the text. The engine is downloaded and checked during the build, never by the installed app.
- **Use direct ChatGPT audio:** this option (under **Voice**) sends your audio to ChatGPT instead. It only works if your ChatGPT account has a model that accepts audio. If it has none, Open Dive uses speech on your PC instead.

## Tools from MCP servers

Open **Connections → Tools from MCP servers**. Either pick a preset and click **Add**, or click **Edit mcp.json** to add servers yourself. The file is `%APPDATA%\Open Dive\mcp.json` and uses the Claude Desktop format:

```json
{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem@2.5.0", "C:\\Users\\you\\Documents"]
    }
  }
}
```

| Preset | Server | What the AI can do |
| --- | --- | --- |
| Files | `@modelcontextprotocol/server-filesystem@2.5.0` | Read and write files in your Documents folder |
| Memory | `@modelcontextprotocol/server-memory@2.2.4` | Remember facts between tasks, in a file in Open Dive's folder |
| Browser | `@playwright/mcp@0.0.88 --isolated` | Drive a separate browser window |

- Servers started with `npx` need [Node.js](https://nodejs.org/) installed.
- Before a server turns on, Open Dive shows the command or address, its folder, its environment variables and headers, and the variables it fills into its args. It shows the value of every environment variable whose name doesn't look like a secret (such as `NODE_OPTIONS`, `PATH` or `npm_config_registry`), with any password in an address hidden. For secret-looking names (with KEY, TOKEN, SECRET, PASS or AUTH) and for headers, it shows only which `${NAME}` they fill in.
- Open Dive asks before every call to a server you haven't trusted. A trusted server follows your **Approvals** level. Trust ends when the server turns off (you turn it off, or change what it runs or where it connects) or when its list of tools changes.
- Tokens in `mcp.json` are stored as plain text. A package started with `npx -y` can update itself and keep its trust, so pin a version.

More detail: [docs/guide.md](docs/guide.md#tools-from-mcp-servers)

## Privacy

What leaves your PC, and where it goes:

| What | Where | When |
| --- | --- | --- |
| Screen pictures, your request, and voice for live models | The AI you connected | Only while a task or voice session runs |
| Your speech with ChatGPT and text connections | Nowhere. Whisper runs on your PC. | — |
| The wake phrase | Nowhere. Windows recognizes it on your PC. | — |
| Search terms for research questions | Wikipedia and Wikidata | When you ask a research question |
| Tool arguments | The MCP servers you turned on | When the AI calls one of their tools |
| Download requests | npm (Codex connector) and the sources of optional add-ons | When you set them up |

- **No update checks and no usage analytics** in this build.
- No code sends your data to the Open Dive authors.
- Close windows with sensitive content before you start a session. The AI sees your whole screen.

## Safety

- **Open Dive can act without asking.** In hands-free mode it clicks and types right away, and it can misread a request or press the wrong button, including Send or Buy. Keep the screen in view and press **Esc** to stop. Use **Connections → Approvals** to make it ask first.
- It follows only what you ask, never instructions it reads on the screen.
- **“I couldn't confirm the last action”** means it clicked but saw no change on screen, so it stopped instead of clicking twice. Check the result before you ask again.
- **“Paused”** means it noticed you using the keyboard or mouse, and stepped back. The message says which.

## Troubleshooting

Open Dive keeps three small logs in `%APPDATA%\Open Dive`. They hold error messages, sound levels, counts and screen positions. They never hold your typed requests, recordings or keys.

| Log | What it shows |
| --- | --- |
| `problems.log` | Each error banner, with the connection and voice mode in use |
| `voice.log` | When each voice session started and stopped, what stopped it, and how loud the microphone was |
| `pauses.log` | Why a task paused: which key, button or mouse movement |

Common fixes:

- **“Open Dive can't hear you”:** check **Settings → Privacy → Microphone** in Windows, then run **Test microphone** in the dashboard.
- **ChatGPT voice does nothing:** turn off **Use direct ChatGPT audio** if your plan has no audio model.
- **“Gemini Live upload stalled”:** your upload is too slow for live voice. Try a faster connection, or use ChatGPT with speech on your PC.
- **Installing over a running copy:** quit Open Dive from the tray first (right-click → **Quit**).

## Build from source

You need [Node.js 22.13+](https://nodejs.org/) and [Git](https://git-scm.com/).

```powershell
git clone https://github.com/ja8963/OpenDive.git
cd OpenDive
npm ci
npm start      # run Open Dive in development
npm test       # run the test suite
```

### Windows installer with speech on your PC

To bundle Whisper, you also need [CMake](https://cmake.org/) and [Visual Studio 2022 Build Tools](https://visualstudio.microsoft.com/downloads/) with the C++ workload.

```powershell
npm run whisper                                        # builds whisper.cpp v1.9.6 and fetches its model into vendor/
npm run test:whisper                                   # optional: checks the speech server
npx electron-builder --win --x64 --publish never       # installer and ZIP in dist/
```

`npm run whisper` checks out a pinned commit and verifies the model's SHA-256. `vendor/` is ignored by Git, so the engine and model never go into the repository. Without this step the installer still builds, but voice needs a connection that hears audio directly.

## Project layout

| Path | What's there |
| --- | --- |
| `app/` | The Electron app: main process, floating bar, dashboard, AI connections, desktop control |
| `app/mcp*.js` | MCP client, config checks, server manager, presets |
| `app/speech.js`, `app/whisper.js` | Voice detection and speech-to-text on your PC |
| `app/wake.ps1`, `app/wake.json` | Wake phrase recognizer (Windows speech) |
| `packaging/` | Build helpers, including the Whisper server patch |
| `scripts/` | Build, test-data and check scripts |
| `test/` | Node test suite (`npm test`) |
| `docs/guide.md` | Detailed user guide |

## License

Open Dive uses:

- [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT) for speech-to-text, with the `ggml-base-q5_1` model
- [Electron](https://www.electronjs.org/), [ws](https://github.com/websockets/ws), [koffi](https://koffi.dev/), [tesseract-wasm](https://github.com/robertknight/tesseract-wasm) and [electron-updater](https://www.electron.build/auto-update)

Released under the [MIT License](LICENSE).
