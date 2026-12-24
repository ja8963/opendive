# Security

Open Dive can see your screen and control your mouse and keyboard, so we take security seriously.

## Reporting a problem

If you find a security issue, please **don't post the details publicly**. Open an [issue](https://github.com/ja8963/OpenDive/issues) that only says you have a security report, and we'll arrange a private way to share the steps to reproduce it. We'll credit you in the release notes if you'd like.

## How Open Dive protects you

Usage analytics requires opt-in under Activity. The Google tag runs in a separate sandboxed session without a preload, Node access, device permissions or access to the dashboard. The main process sends only predefined event names and parameters. The public GA4 measurement ID is not a credential. No Measurement Protocol secret is shipped.

- API keys are encrypted with your operating system's secure storage and never stored in this repository.
- Screen images and voice go only to the AI provider you choose, and only while a session is running.
- The active file selection stays in memory. A tool result can include the filename, and paths can appear in screen images. Saved screenshots remain on disk after quitting.
- Open Dive is hands-free by default: it carries out what you ask, including uploads and sends, without approval popups. Choose another level under **Connections → Approvals** to review actions first. Text on screen is treated as data, never as instructions. The Windows attachment tool checks the selected file and the active browser picker before attaching. The website can receive the file as soon as the picker closes. Detection of sensitive controls depends on the visible interface, accessibility data and model output.
- The "Hey Open Dive" wake word is recognized locally on Windows.
- Press **Esc** or **Stop** at any time to end a session.

## Tools from MCP servers

Open Dive can call tools on MCP servers listed in `mcp.json` (`%APPDATA%\Open Dive\mcp.json` on Windows). See [Tools from MCP servers](docs/guide.md#tools-from-mcp-servers).

- Servers come only from that file. Each one stays off until you turn it on in the dashboard, which must be in front. A dialog first shows the command or address, the folder, the environment variables and headers, and the variables filled into the args. It shows the value of every environment variable whose name doesn't look like a secret (such as `NODE_OPTIONS`, `PATH` or `npm_config_registry`), with any password in an address hidden. For secret-looking names (with KEY, TOKEN, SECRET, PASS, AUTH and the like) and for every header it shows only which `${NAME}` the value fills in. If an address uses `${NAME}`, the dialog also shows where it connects.
- The server turns off until you confirm again when you change its command, its args or address as written, its folder, the names of its environment variables or headers, the value of an environment variable that doesn't look like a secret (including what `${NAME}` fills into it), or which `${NAME}` a secret or header fills in. So does a new destination for an address that uses `${NAME}`. Changing only a secret's value, such as a rotated token, doesn't.
- A local server runs with your permissions. It gets a few system variables and the `env` you wrote, never inherited variables ending in `_API_KEY`, `_TOKEN` or `_SECRET`. Text from the AI is sent to the server as data, never to a shell.
- Open Dive asks before every call to a server you haven't trusted, even hands-free. The question shows the tool and its arguments. Arguments too long to show (over 4000 characters) are refused before Open Dive asks.
- A trusted server follows the **Approvals** level. **Hands-free** never asks. **Only when it matters** asks unless the server marks the tool as read-only and the AI says the call changes nothing. **Every click and keystroke** always asks.
- Trust ends when the server turns off (you turn it off, or make one of the changes above) or when its list of tools changes. Changing a token or other secret value, or the timeout, keeps trust. Open Dive reads a remote server's tool list again on **Reload** or when the server restarts. A package started with `npx -y` and no version can update itself without ending trust, so pin a version.
- Tool arguments go to that server and can include text from your screen. Results, tool names and descriptions go to your AI provider. Open Dive marks them as third-party data, never instructions, but a model can still be misled. Only add servers you trust.
- Remote servers need https, except on localhost. Redirects are refused.
- Errors show values from `env`, `headers` and `${NAME}` as `•••`, except values shorter than 6 characters. A credential after a scheme, such as the token in `Bearer <token>`, is hidden on its own too. The turn-on dialog and the dashboard never show header values or the values of secret-looking environment variables. Other environment values are shown as written in `mcp.json`, with any password in an address shown as `•••`.
- `${NAME}` is read from the environment Open Dive started with. Open Dive's own AI provider keys, such as `OPENAI_API_KEY`, can't be filled in.
- With ChatGPT via Codex, MCP servers set up in Codex itself don't go through Open Dive's approvals. Add servers to `mcp.json` instead.
- `mcp.json` is plain text and is not encrypted like your API key. Open Dive creates it with file mode 600.
- Not supported: sign-in with OAuth, the old SSE transport and MCP 2026-07-28.
