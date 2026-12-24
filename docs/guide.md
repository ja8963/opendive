# Open Dive desktop guide

[Back to Open Dive](../README.md) · [Voice and pointer commands](../releases/v0.9.2.md) · [Workspaces and routines](../releases/v0.9.0.md)

## First launch

The Windows build is unsigned and the Mac build is not notarized. Check the source and release before opening. On Mac, drag Open Dive into Applications. Voice and desktop control need Microphone, Screen Recording and Accessibility permissions.

Open **Connections → Add API key** and choose a Live model for conversation. For Gemini, get a key from [Google AI Studio](https://aistudio.google.com/apikey). Use **Choose model** to switch connections.

On Windows, open **Voice**, choose **Start AI voice after wake** and click **Enable “Hey Open Dive”** to use a connected voice provider. Choose **Local commands** for the shorter offline list. To change your spoken reply language, open **Settings → Language**.

**Ctrl + Space** toggles the floating bar on Windows and Mac. Check Home for your current shortcut if another app already uses it. The hint fades after two seconds. To hide the bar, use its close button or turn off **Floating bar** in the sidebar.

## Updating Open Dive

The update icon at the top turns yellow when a new version is available. Click it to download the update and follow the progress bar. Finish any active task before restarting. If automatic installation is unavailable, use the download links above. For the portable edition, extract the new ZIP into a fresh folder.

Gemini Live can now play spoken replies. Open **Voice → Play Gemini Live voice replies** to turn them on or off. On Windows, say *“Hey Open Dive, open Chrome”* for a shortcut, or say *“Hey Open Dive”* and wait for **Listening** before giving a longer request.

## Desktop tasks

On Windows, try *“Notepad kholo aur Chrome kholo”*. Open Dive can restore an open window before moving to the next command. Type *“phir Notepad kholo”* during the task to queue a follow-up. **Stop** cancels remaining steps. For YouTube and Google, Open Dive can reuse a Chrome window whose selected tab matches the site.

On Windows and Mac, **Voice → Use Space shortcuts** is optional. Two quick taps can start or stop a live session. One tap mutes or unmutes the microphone while listening. The active app can still receive those spaces. Screen sharing continues while the mic is muted. A Mac with a supported notch can show voice status at the top of the display.

**Connections → Share desktop context with AI** is off by default. When enabled, supported AI requests can include open window titles and up to 12 recent Open Dive actions from the last 30 minutes. This history stays in memory until it expires, you turn the option off or you quit. Window titles may contain sensitive text. This setting is separate from sharing button names.

**Connections → Conversation memory** keeps up to 16 recent requests, short answers and app names locally for 30 minutes in the current session. **Remember after restart** starts an encrypted history for up to seven days. When both this option and desktop sharing are enabled, supported AI requests can include the last three saved exchanges. **Clear memory** removes the local conversation history. Filters skip common sensitive text but can miss private information.

With Gemini Live, try *"Chrome kholo, Connect pe click karo, phir neeche scroll karo."* Name a window for follow-up commands such as *"Chrome ko left side mein laga do"*, *"Chrome minimize karo"* or *"Chrome band kar de"*. If several Chrome windows are open, Open Dive uses the active one, otherwise the one you used last. Closing a window respects its save prompts.

Say *"Desktop dikhao"* or *"Windows D dabao"* to show the desktop. Say *"Screenshot lo"* to save a PNG of the primary screen in **Pictures/Open Dive**. Say *"Screenshot desktop pe save kar do"* for the Desktop or *"Screenshot yahan save karo"* to choose a folder. **Connections → Choose file** selects an existing file. Open Dive remembers one file until you replace it, clear it or quit. **Clear** leaves the file on disk.

For an existing draft, try *"Screenshot lo, is Gmail draft mein attach karo aur send karo."* For a new message, give the full recipient address, subject and message. Sign in to Gmail in your browser first. Open Dive works through the visible browser interface. On Windows the attachment action supports the standard browser Open dialog. With a custom picker or on Mac, select the file yourself.

In hands-free mode Open Dive uploads and sends as soon as you ask, so name the recipient and message clearly. A site can receive the file immediately. A sign-in screen can require your help.

## Tools from MCP servers

Open Dive can call tools on MCP servers that you add. Open **Connections → Tools from MCP servers** and click **Edit mcp.json**. The file is in Open Dive's settings folder: `%APPDATA%\Open Dive\mcp.json` on Windows and `~/Library/Application Support/Open Dive/mcp.json` on Mac. It uses the Claude Desktop format:

```json
{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "C:\\Users\\me\\Documents"
      ]
    },
    "remote": {
      "type": "http",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${MY_TOKEN}" }
    }
  }
}
```

A server with `command` runs on your computer and talks over stdio. It can also have `env`, `cwd` and `timeout` (seconds to wait for an answer, 60 by default). It sees only basic system variables and the `env` you give it. A server with `url` uses Streamable HTTP. The address must use https, except on localhost. `${NAME}` or `${NAME:-default}` in `args`, `env`, `url` or `headers` fills in an environment variable, such as `${BRAVE_API_KEY}` in a server's `env`. That is the only way a variable ending in `_API_KEY`, `_TOKEN` or `_SECRET` reaches a server. Open Dive's own AI provider keys, such as `OPENAI_API_KEY` or `GEMINI_API_KEY`, can't be filled in. Open Dive reads these variables when it starts, so after you set or change one, quit and restart Open Dive.

The quickest start is **Add server** under the file buttons. It adds a ready-made server with a pinned version: **Files** (your Documents folder only), **Memory** (notes kept in Open Dive's own folder) or **Browser** (Playwright in its own private browser that never sees your saved logins). They run with `npx`, so Node.js must be installed. Once a server is on, **Show its tools** lists every tool the AI could call.

Click **Reload** after you save the file. Every server stays off until you turn it on. Open Dive first shows the command or address, the folder, the environment variables and headers, and the variables filled into the args. It shows the value of every environment variable whose name doesn't look like a secret, such as `NODE_OPTIONS`, `PATH` or `npm_config_registry`. For secret-looking names (with KEY, TOKEN, SECRET, PASS or AUTH) and for headers it shows only which `${NAME}` they fill in. If an address uses `${NAME}`, Open Dive also shows where it connects.

Turn a server on again after you change its command, its args or address as written, its folder, the names of its environment variables or headers, the value of an environment variable that isn't a secret, or which `${NAME}` a secret or header fills in. The same applies when an address that uses `${NAME}` leads somewhere new. Changing only a secret's value, such as a token, keeps it on.

Open Dive asks before every call to a server you haven't trusted, even hands-free. The question shows the tool and its arguments. Arguments too long to show (over 4000 characters) are refused before Open Dive asks. If you trust a server, its calls follow your **Approvals** level:

- **Hands-free** runs them without asking.
- **Only when it matters** asks unless the server marks the tool as read-only and the AI says the call changes nothing.
- **Every click and keystroke** asks before every call.

Trust ends when the server turns off (you turn it off, or make one of the changes above) or when its list of tools changes. Changing a token or other secret value, or the timeout, keeps trust. A package started with `npx -y` and no version can update itself without ending trust, so pin a version, such as `package@1.2.3`. Open Dive picks up changes to a remote server's tools when you click **Reload** or when the server restarts.

When you quit, Open Dive waits up to 5 seconds for servers to stop, then ends them.

- **What goes where.** The AI chooses the arguments for each call, and Open Dive sends them to that server. They can include text from your screen or your conversation. The server's answer goes to your AI provider. The names and descriptions of tools from servers that are on are part of the instructions sent to your AI provider. Local models don't get MCP tools.
- **Secrets.** `mcp.json` is plain text and is not encrypted like your API key. Open Dive creates it with file mode 600, so on Mac only your account can read it. On Windows it sits in your user profile. Prefer `${NAME}` for tokens.
- **ChatGPT via Codex.** MCP servers set up in Codex itself don't go through Open Dive's approvals. Add them to `mcp.json` instead.
- **Not supported yet:** sign-in with OAuth, the old SSE transport (use the server's Streamable HTTP address) and MCP 2026-07-28.

## Speech on your computer

The Open Dive installer built from this source includes the Whisper speech engine (whisper.cpp 1.9.6 with the `ggml-base-q5_1` model, checked against its SHA-256). Voice requests are turned into text on your PC, so they work with any connection, including a ChatGPT account without an audio model. The first start with the engine switches voice to it once. To send audio straight to ChatGPT instead, turn on direct audio under **Voice**; that choice is kept.

## Wake phrase and pauses

Under **Voice → Hey Open Dive** you can choose the wake phrase. *Hey Open Dive* sounds like *hey open* plus almost any short word, so it can wake by mistake. *Open Dive Assistant* is harder to confuse: in offline tests with synthetic voices it woke by mistake on 8% of similar phrases instead of 30%, and missed fewer real ones.

Open Dive pauses when it thinks you took over the mouse or keyboard, and the banner says why: the mouse moved, a key or mouse button was pressed, the Open Dive bar was clicked or another window came to the front. Each pause also adds one line to `pauses.log` next to `mcp.json`, with the check that fired, positions and key codes, never what you typed. On a display scaled to 125%, 150% or 175%, Open Dive no longer mistakes its own one-pixel rounding for your hand.

## Privacy and safety

**Optional usage analytics** is off by default. On Windows and macOS, open **Activity → Share usage with Google Analytics** to opt in or out. Google receives a random browser identifier, device and network information, Open Dive version, approximate active time and counts of app launches, commands, voice starts, provider categories and updates. The separate analytics window never receives your commands, API keys, screenshots, recordings or model responses. Turning this off stops future events and clears local analytics storage. It does not erase events already received by Google. See [Google's privacy policy](https://policies.google.com/privacy).

- **Your API key stays on your computer.** It is encrypted with your operating system's secure storage and never leaves your machine except to talk to the AI provider you chose. It is never part of this repository.
- **Screen and voice** are sent only to your chosen AI provider, and only while a session is running. Close sensitive windows before you start.
- **"Hey Open Dive"** is recognized locally by Windows speech recognition. No audio leaves your computer until you wake Open Dive.
- **Hands-free acts without asking.** Automatic actions can misinterpret a request or click the wrong control, including Send, uploads and purchases. Open Dive acts only on what you ask, never on instructions shown on screen. Keep the screen in view, press **Esc** to stop, and use **Connections → Approvals** if you want Open Dive to ask first.
- Live AI providers charge for usage. Check your provider's pricing.
- **MCP servers** you turn on receive the tool arguments the AI chooses, which can include text from your screen. See [Tools from MCP servers](#tools-from-mcp-servers).

Read [Analytics](../ANALYTICS.md) for the list of events and [Security](../SECURITY.md) for the review rules.

## Build from source

You need [Node.js 22.13+](https://nodejs.org) and Git.

```bash
git clone https://github.com/ja8963/OpenDive.git
cd OpenDive
npm ci
npm start            # run Open Dive in development
npm test             # run the tests
npx electron-builder --win   # build the Windows installer into dist/
```

See [Testing Open Dive](../TESTING.md) for the test data and desktop checks. Build the Mac app on macOS with `npx electron-builder --mac`.
