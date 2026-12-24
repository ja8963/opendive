// One connection to one MCP (Model Context Protocol) server from mcp.json,
// over stdio or Streamable HTTP. Legacy (initialize-based) protocol only.
// Main process only, and no Electron: the headless CLI loads model clients.
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { StringDecoder } = require("node:string_decoder");

const PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];
const MAX_MESSAGE = 8 * 1024 * 1024;
const MAX_PAGES = 20;
const MAX_TOOLS = 500;
const STDERR_TAIL = 4096;
// Tool metadata is kept and turned into prompt text on every request, so a
// server can't make it arbitrarily large.
const MAX_TOOL_TEXT = 4096;
const MAX_SCHEMA_JSON = 65536;
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
// Sent while a new HTTP session is set up, so they never wait for it.
const HANDSHAKE = new Set(["initialize", "notifications/initialized"]);
const SECRET_NAME = /_API_KEY$|_TOKEN$|_SECRET$/i;
const RUNNABLE = [".com", ".exe", ".bat", ".cmd"];
const HOMEBREW = ["/opt/homebrew/bin", "/usr/local/bin"];
const RESERVED_HEADERS = new Set([
  "content-type",
  "accept",
  "content-length",
  "host",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
]);
// What a server process may inherit. Everything else, provider keys
// included, stays in Open Dive; the user adds more per server in mcp.json.
const WINDOWS_ENV = [
  "SystemRoot",
  "windir",
  "ComSpec",
  "Path",
  "PATHEXT",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "CommonProgramFiles",
  "HOMEDRIVE",
  "HOMEPATH",
  "USERNAME",
  "USERDOMAIN",
  "COMPUTERNAME",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
  "OS",
  "SystemDrive",
];
const POSIX_ENV = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
];

// A JSON-RPC error the server sent back.
class McpError extends Error {
  constructor(message, code, data) {
    super(message);
    this.name = "McpError";
    this.code = code;
    this.data = data;
  }
}

const isObject = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);

function abortError() {
  const error = Error("Cancelled");
  error.name = "AbortError";
  return error;
}

function tooLarge() {
  const error = Error("The server sent a message that is too large.");
  error.tooLarge = true;
  return error;
}

const closedEarly = () =>
  Error("The server closed the connection before answering.");

// Plain one-line text: no terminal colours or control characters.
function visible(text) {
  return String(text)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\t/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "");
}

function seconds(ms) {
  return String(Math.round(ms / 100) / 10);
}

function positive(value) {
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function isFile(file, platform = process.platform) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    // An App Execution Alias (Store Python, winget) can't be opened by stat,
    // yet it runs. lstat sees it as a link.
    if (platform !== "win32") return false;
    try {
      const link = fs.lstatSync(file);
      return link.isSymbolicLink() || link.isFile();
    } catch {
      return false;
    }
  }
}

function isDirectory(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function lookup(env, name, win) {
  if (!env) return undefined;
  if (!win) return env[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(env))
    if (key.toLowerCase() === lower) return env[key];
  return undefined;
}

function systemRoot(env) {
  return lookup(env, "SystemRoot", true) || "C:\\Windows";
}

// Windows names are case-insensitive, so replace any other spelling.
function assign(env, name, value, win) {
  if (name === "__proto__") return;
  if (win) {
    const lower = name.toLowerCase();
    for (const key of Object.keys(env))
      if (key.toLowerCase() === lower) delete env[key];
  }
  env[name] = value;
}

function childEnvironment(parentEnv, serverEnv, platform = process.platform) {
  const win = platform === "win32";
  const allowed = new Set(
    (win ? WINDOWS_ENV : POSIX_ENV).map((name) =>
      win ? name.toLowerCase() : name,
    ),
  );
  const env = {};
  const taken = new Set();
  for (const name of Object.keys(parentEnv || {})) {
    const key = win ? name.toLowerCase() : name;
    const value = parentEnv[name];
    if (!allowed.has(key) || taken.has(key) || SECRET_NAME.test(name)) continue;
    if (typeof value !== "string") continue;
    taken.add(key);
    env[name] = value;
  }
  // Batch files run through ComSpec, so it must be the real cmd.exe.
  if (win)
    assign(env, "ComSpec", `${systemRoot(parentEnv)}\\System32\\cmd.exe`, win);
  for (const [name, value] of Object.entries(serverEnv || {}))
    if (typeof value === "string") assign(env, name, value, win);
  // An app opened from Finder gets a short PATH without Homebrew, where
  // npx, uvx and node usually live.
  if (platform === "darwin") {
    const dirs = (env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin")
      .split(":")
      .filter(Boolean);
    for (const dir of HOMEBREW) if (!dirs.includes(dir)) dirs.push(dir);
    env.PATH = dirs.join(":");
  }
  return env;
}

// Quoting for cmd.exe, ported from cross-spawn 7.1.2 lib/util/escape.js
// (MIT, Copyright (c) 2018 Made With MOXY Lda). A batch file reads its
// arguments twice (cmd.exe, then %* inside the file), so balanced double
// quotes keep & | < > literal in both passes where ^ escapes would not, and
// %cd:~,% (an empty substring) stops %VAR% expansion.
function noLineBreaks(text) {
  // cmd.exe ends a command at a line break and nothing can escape it.
  if (/[\r\n]/.test(text))
    throw Error("A command run through cmd.exe can't contain line breaks.");
}

function escapePercent(text) {
  return text.replace(/%/g, "%%cd:~,%");
}

function escapeCommand(command) {
  // Windows file names can't contain double quotes.
  const text = `${command}`.replace(/"/g, "");
  noLineBreaks(text);
  return `"${escapePercent(text)}"`;
}

function escapeArgument(arg) {
  const text = `${arg}`;
  noLineBreaks(text);
  // Microsoft C runtime rules: backslashes only matter before a quote, and
  // "" inside quotes is a literal quote that keeps cmd.exe's quotes balanced.
  let quoted = '"';
  let backslashes = 0;
  for (const char of text) {
    if (char === "\\") {
      backslashes++;
      continue;
    }
    quoted +=
      char === '"'
        ? "\\".repeat(backslashes * 2) + '""'
        : "\\".repeat(backslashes) + char;
    backslashes = 0;
  }
  return escapePercent(quoted + "\\".repeat(backslashes * 2) + '"');
}

function searchDirs(value, platform) {
  const win = platform === "win32";
  const dirs = String(value || "")
    .split(win ? ";" : ":")
    .map((dir) => (win ? dir.trim().replace(/^"(.*)"$/, "$1") : dir));
  if (platform === "darwin")
    for (const dir of HOMEBREW) if (!dirs.includes(dir)) dirs.push(dir);
  // An empty or relative entry means the current folder, where a stray file
  // could be run instead of the real program.
  return dirs.filter(
    (dir) =>
      dir && (win ? path.win32.isAbsolute(dir) : path.posix.isAbsolute(dir)),
  );
}

function pathExtensions(value) {
  const list = String(value || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => RUNNABLE.includes(ext));
  return list.length ? [...new Set(list)] : RUNNABLE;
}

// Finds the program to spawn without a shell. Returns the full argument
// list: on Windows a .cmd/.bat (npx, uvx shims) runs through the cmd.exe in
// systemRoot. McpClient passes Open Dive's own, so a server's env can't
// choose it.
function resolveCommand(
  command,
  {
    platform = process.platform,
    env = process.env,
    exists = (file) => isFile(file, platform),
    args = [],
    cwd = os.homedir(),
    systemRoot: root = systemRoot(env),
  } = {},
) {
  const missing = () =>
    Error(
      `Couldn't find "${visible(command).slice(0, 200)}". Install it, or write its full path in mcp.json.`,
    );
  if (typeof command !== "string" || !command || command.includes("\0"))
    throw missing();
  if (platform !== "win32") {
    let file = null;
    if (command.includes("/")) {
      const candidate = path.posix.resolve(cwd, command);
      if (exists(candidate)) file = candidate;
    } else {
      for (const dir of searchDirs(env?.PATH, platform)) {
        const candidate = path.posix.join(dir, command);
        if (exists(candidate)) {
          file = candidate;
          break;
        }
      }
    }
    if (!file) throw missing();
    return { file, args: [...args], verbatim: false };
  }
  // Windows ignores trailing dots and spaces, so "npx.cmd." runs npx.cmd.
  const name = command.replace(/[.\s]+$/, "");
  if (!name) throw missing();
  const exts = pathExtensions(lookup(env, "PATHEXT", true));
  const known = RUNNABLE.includes(path.win32.extname(name).toLowerCase());
  const names = (base) => (known ? [base] : exts.map((ext) => base + ext));
  const first = (list) => list.find((file) => exists(file)) ?? null;
  let file = null;
  if (/[\\/]/.test(name)) file = first(names(path.win32.resolve(cwd, name)));
  else
    for (const dir of searchDirs(lookup(env, "PATH", true), platform)) {
      file = first(names(path.win32.join(dir, name)));
      if (file) break;
    }
  if (!file) throw missing();
  if (/\.(?:com|exe)$/i.test(file))
    return { file, args: [...args], verbatim: false };
  // Node refuses to spawn .cmd/.bat without a shell (CVE-2024-27980). Run
  // cmd.exe ourselves with every part quoted: /e:on for the %cd:~,% trick,
  // /v:off so !VAR! stays literal, /d to skip AutoRun commands.
  const line = [escapeCommand(file), ...args.map(escapeArgument)].join(" ");
  return {
    file: `${root}\\System32\\cmd.exe`,
    args: ["/d", "/e:on", "/v:off", "/s", "/c", `"${line}"`],
    verbatim: true,
  };
}

// Values that must never show up in errors or the stderr line: what mcp.json
// filled in from ${NAME} anywhere, plus the env or header values themselves.
function secretsOf(server, values) {
  const filled = Array.isArray(server?.secrets) ? server.secrets : [];
  // "Bearer abc123": a server may echo the credential without its scheme.
  const list = [...filled, ...Object.values(values || {})]
    .flatMap((value) =>
      typeof value === "string"
        ? [value, /^[A-Za-z][\w.+-]*\s+(\S[\s\S]*)$/.exec(value)?.[1].trim()]
        : [],
    )
    .filter((value) => typeof value === "string" && value.length >= 6);
  return [...new Set(list)].sort((a, b) => b.length - a.length);
}

// Longest k >= 6 where text starts with the last k characters of secret.
function headOverlap(text, secret) {
  const probe = text.slice(0, 6);
  if (probe.length < 6) return 0;
  for (
    let at = secret.indexOf(probe, 1);
    at !== -1;
    at = secret.indexOf(probe, at + 1)
  )
    if (text.startsWith(secret.slice(at))) return secret.length - at;
  return 0;
}

// Longest k >= 6 where text ends with the first k characters of secret.
function tailOverlap(text, secret) {
  const probe = text.slice(-6);
  if (probe.length < 6 || secret.length < 7) return 0;
  // The probe must end a proper prefix of the secret; try the longest first.
  for (
    let at = secret.lastIndexOf(probe, secret.length - 7);
    at >= 0;
    at = at > 0 ? secret.lastIndexOf(probe, at - 1) : -1
  )
    if (text.endsWith(secret.slice(0, at + 6))) return at + 6;
  return 0;
}

function redact(text, secrets, { head = false, tail = false } = {}) {
  for (const secret of secrets) text = text.split(secret).join("•••");
  // A secret cut by the edge of a kept tail is hidden as well.
  for (const secret of secrets) {
    const start = head ? headOverlap(text, secret) : 0;
    if (start) text = "•••" + text.slice(start);
    const end = tail ? tailOverlap(text, secret) : 0;
    if (end) text = text.slice(0, -end) + "•••";
  }
  return text;
}

// Cuts without leaving half of a surrogate pair at the end.
function capText(text) {
  if (text.length <= MAX_TOOL_TEXT) return text;
  const end = /[\uD800-\uDBFF]/.test(text[MAX_TOOL_TEXT - 1])
    ? MAX_TOOL_TEXT - 1
    : MAX_TOOL_TEXT;
  return text.slice(0, end);
}

function normalizeTool(item) {
  if (!isObject(item) || typeof item.name !== "string") return null;
  if (!TOOL_NAME.test(item.name)) return null;
  // Only the hints Open Dive reads, so a huge object can't slow hashing.
  const given = isObject(item.annotations) ? item.annotations : undefined;
  const annotations = given && {};
  if (given) {
    if (typeof given.title === "string")
      annotations.title = capText(given.title);
    for (const hint of [
      "readOnlyHint",
      "destructiveHint",
      "idempotentHint",
      "openWorldHint",
    ])
      if (typeof given[hint] === "boolean") annotations[hint] = given[hint];
  }
  const empty = { type: "object", properties: {} };
  let inputSchema = isObject(item.inputSchema) ? item.inputSchema : empty;
  if (inputSchema.type === undefined)
    inputSchema = { ...inputSchema, type: "object" };
  if (JSON.stringify(inputSchema).length > MAX_SCHEMA_JSON) inputSchema = empty;
  const title =
    typeof item.title === "string"
      ? item.title
      : typeof annotations?.title === "string"
        ? annotations.title
        : undefined;
  return {
    name: item.name,
    title: title === undefined ? undefined : capText(title),
    description:
      typeof item.description === "string" ? capText(item.description) : "",
    inputSchema,
    annotations,
  };
}

// The message reaches the dashboard and the model, so a value the server
// echoes back is hidden like in any other error.
function mcpError(error, secrets = []) {
  const code = Number.isInteger(error?.code) ? error.code : undefined;
  const message =
    typeof error?.message === "string" && error.message.trim()
      ? redact(visible(error.message), secrets).slice(0, 1000)
      : `The server reported error ${code ?? "without a code"}.`;
  return new McpError(message, code, error?.data);
}

function discard(response) {
  response?.body?.cancel().catch(() => {});
}

function mediaType(response) {
  return (response.headers.get("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
}

function delay(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

// Server-sent events, parsed the way browsers do (WHATWG HTML, "Parsing an
// event stream"). One parser per request so the last event id survives a
// reconnect.
class EventStream {
  constructor(onData) {
    this.onData = onData;
    this.lastId = null;
    this.retry = null;
    this.id = null;
    this.restart();
  }
  restart() {
    this.line = "";
    this.data = [];
    this.size = 0;
    this.skipLF = false;
  }
  push(text) {
    let start = 0;
    if (this.skipLF) {
      this.skipLF = false;
      if (text[0] === "\n") start = 1;
    }
    const breaks = /[\r\n]/g;
    breaks.lastIndex = start;
    for (let match; (match = breaks.exec(text)); breaks.lastIndex = start) {
      const end = match.index;
      this.#field(this.line + text.slice(start, end));
      this.line = "";
      start = end + 1;
      // CRLF may be split across chunks.
      if (text[end] === "\r") {
        if (start === text.length) this.skipLF = true;
        else if (text[start] === "\n") start++;
      }
    }
    this.line += text.slice(start);
    if (this.line.length > MAX_MESSAGE + 16) throw tooLarge();
  }
  #field(line) {
    if (line === "") return this.#dispatch();
    if (line[0] === ":") return;
    const colon = line.indexOf(":");
    const name = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value[0] === " ") value = value.slice(1);
    if (name === "data") {
      this.size += value.length + 1;
      if (this.size > MAX_MESSAGE) throw tooLarge();
      this.data.push(value);
    } else if (name === "id") {
      if (!value.includes("\0")) this.id = value;
    } else if (name === "retry") {
      if (/^\d+$/.test(value)) this.retry = Number(value);
    }
  }
  #dispatch() {
    this.lastId = this.id || null;
    const data = this.data.join("\n");
    this.data = [];
    this.size = 0;
    // 2025-11-25 servers open with an event that has an id and no data,
    // only so the client can resume.
    if (data) this.onData(data);
  }
}

class StdioTransport {
  constructor(server, peer, options) {
    this.server = server;
    this.peer = peer;
    this.options = options;
    this.child = null;
    this.ignored = 0;
    this.chunks = [];
    this.size = 0;
    this.tail = "";
    this.cut = false;
    this.decoder = new StringDecoder("utf8");
    this.secrets = secretsOf(server, server.env);
    this.exited = false;
    this.finished = false;
    this.closing = false;
    this.waiters = new Set();
    this.grace = null;
  }
  start() {
    const { spawn, platform, env, homedir, exists, isDirectory } = this.options;
    // spawn reports a missing folder as ENOENT, which reads like a missing
    // program.
    if (this.server.cwd && !isDirectory(this.server.cwd))
      throw Error(
        `The cwd folder for ${this.server.name} doesn't exist. Fix it in mcp.json.`,
      );
    const childEnv = childEnvironment(env, this.server.env, platform);
    const cwd = this.server.cwd || homedir;
    // The program is searched on the server's PATH, but cmd.exe comes from
    // Open Dive's own SystemRoot: the dialog shows the command, not cmd.exe.
    const { file, args, verbatim } = resolveCommand(this.server.command, {
      platform,
      env: childEnv,
      exists,
      args: Array.isArray(this.server.args) ? this.server.args : [],
      cwd,
      systemRoot: systemRoot(env),
    });
    let child;
    try {
      child = spawn(file, args, {
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnv,
        cwd,
        windowsVerbatimArguments: verbatim,
      });
    } catch (error) {
      throw this.#startError(error);
    }
    this.child = child;
    child.on("error", (error) => {
      // Without a pid it never started (ENOENT, EACCES). Later errors are
      // followed by an exit, which reports them.
      if (child.pid || this.finished) return;
      this.finished = this.exited = true;
      this.#wake();
      if (!this.closing) this.peer.stopped(this.#startError(error));
    });
    child.on("exit", (code, signal) => {
      this.exited = true;
      this.#wake();
      // Give the pipes a moment to drain so the last stderr line is in. A
      // grandchild holding them open must not delay the report for long.
      this.grace = setTimeout(() => this.#finish(code, signal), 500);
    });
    child.on("close", (code, signal) => this.#finish(code, signal));
    child.stdin?.on("error", () => {});
    child.stdout?.on("error", () => {});
    child.stderr?.on("error", () => {});
    child.stdout?.on("data", (chunk) => this.#stdout(chunk));
    child.stderr?.on("data", (chunk) => this.#stderr(chunk));
  }
  #startError(error) {
    const detail =
      error?.code || redact(visible(error?.message ?? error), this.secrets);
    return Error(
      `Couldn't start ${this.server.name}: ${String(detail).slice(0, 200)}`,
    );
  }
  #finish(code, signal) {
    clearTimeout(this.grace);
    if (this.finished) return;
    this.finished = this.exited = true;
    this.#wake();
    if (this.closing) return;
    const line = this.stderrLine();
    this.peer.stopped(
      Error(
        `${this.server.name} stopped unexpectedly (exit code ${code ?? signal ?? "unknown"}).` +
          (line ? " " + line : ""),
      ),
    );
  }
  #wake() {
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }
  #waitExit(ms) {
    if (this.exited) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(done);
        resolve(false);
      }, ms);
      this.waiters.add(done);
    });
  }
  #stdout(chunk) {
    if (this.closing) return;
    let start = 0;
    for (
      let end = chunk.indexOf(10);
      end !== -1;
      end = chunk.indexOf(10, start)
    ) {
      const part = chunk.subarray(start, end);
      start = end + 1;
      if (this.size + part.length > MAX_MESSAGE) return this.#tooLarge();
      const line = Buffer.concat([...this.chunks, part]).toString("utf8");
      this.chunks = [];
      this.size = 0;
      this.#line(line);
      if (this.closing) return;
    }
    if (start >= chunk.length) return;
    this.chunks.push(chunk.subarray(start));
    this.size += chunk.length - start;
    if (this.size > MAX_MESSAGE) this.#tooLarge();
  }
  #tooLarge() {
    this.chunks = [];
    this.size = 0;
    this.peer.fatal(tooLarge());
  }
  #line(text) {
    const line = text.replace(/\r$/, "").replace(/^\uFEFF/, "");
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      // Some servers print banners or logs to stdout. Skip them.
      this.ignored++;
      return;
    }
    if (!message || typeof message !== "object") {
      this.ignored++;
      return;
    }
    this.peer.receive(message);
  }
  #stderr(chunk) {
    let text = this.tail + this.decoder.write(chunk);
    if (text.length > STDERR_TAIL) {
      text = text.slice(-STDERR_TAIL);
      // Keep whole lines so a cut secret can't slip through half redacted.
      const newline = text.indexOf("\n");
      this.cut = newline === -1;
      if (newline !== -1) text = text.slice(newline + 1);
    }
    this.tail = text;
  }
  stderrLine() {
    const text = redact(this.tail, this.secrets, {
      head: this.cut,
      tail: true,
    });
    const lines = text
      .split(/\r\n|\r|\n/)
      .map((line) => visible(line).trim())
      .filter(Boolean);
    const line = lines.at(-1) || "";
    return line.length > 200 ? line.slice(0, 199) + "…" : line;
  }
  #write(message) {
    if (!this.child || this.exited || this.closing) return;
    try {
      this.child.stdin.write(JSON.stringify(message) + "\n");
    } catch {
      // The exit handler reports a dead server.
    }
  }
  request(message) {
    this.#write(message);
  }
  notify(message) {
    this.#write(message);
    return Promise.resolve();
  }
  reply(message) {
    this.#write(message);
  }
  negotiated() {}
  #taskkill(pid) {
    if (!pid) return;
    try {
      const killer = this.options.spawn(
        `${systemRoot(this.options.env)}\\System32\\taskkill.exe`,
        ["/pid", String(pid), "/T", "/F"],
        { windowsHide: true, shell: false, stdio: "ignore" },
      );
      killer?.on?.("error", () => {});
    } catch {
      // child.kill() below is the fallback.
    }
  }
  async close() {
    this.closing = true;
    const child = this.child;
    if (child && !this.exited) {
      // Servers exit when stdin closes. Force only the ones that don't.
      try {
        child.stdin?.end();
      } catch {}
      if (!(await this.#waitExit(2000))) {
        if (this.options.platform === "win32") {
          // npx and cmd.exe wrappers leave the real server running unless
          // the whole tree goes.
          this.#taskkill(child.pid);
          if (!(await this.#waitExit(2000))) {
            try {
              child.kill();
            } catch {}
          }
        } else {
          try {
            child.kill("SIGTERM");
          } catch {}
          if (!(await this.#waitExit(2000))) {
            try {
              child.kill("SIGKILL");
            } catch {}
          }
        }
      }
    }
    clearTimeout(this.grace);
    child?.stdout?.destroy?.();
    child?.stderr?.destroy?.();
  }
}

class HttpTransport {
  constructor(server, peer, options) {
    this.server = server;
    this.peer = peer;
    this.fetch = options.fetch;
    this.session = null;
    this.version = null;
    // Counts finished handshakes, so one expired session re-initializes once.
    this.generation = 0;
    this.stop = new AbortController();
    this.secrets = secretsOf(server, server.headers);
    this.ignored = 0;
  }
  // Waits for a new session that is being set up, so the message doesn't go
  // out without one. Its failure is reported elsewhere.
  #afterReinit(message) {
    if (HANDSHAKE.has(message.method)) return null;
    return this.peer.reinitializing()?.catch(() => {}) ?? null;
  }
  start() {
    if (typeof this.fetch !== "function")
      throw Error("Web requests aren't available here.");
  }
  negotiated(version) {
    this.version = version;
    this.generation++;
  }
  forget() {
    this.session = null;
    this.version = null;
  }
  #headers(extra) {
    const headers = {};
    for (const [name, value] of Object.entries(this.server.headers || {}))
      if (
        typeof value === "string" &&
        !RESERVED_HEADERS.has(name.toLowerCase())
      )
        headers[name] = value;
    if (this.version) headers["MCP-Protocol-Version"] = this.version;
    if (this.session) headers["Mcp-Session-Id"] = this.session;
    return Object.assign(headers, extra);
  }
  #timeout() {
    return positive(this.server.timeout) ?? 60000;
  }
  #background() {
    return AbortSignal.any([
      this.stop.signal,
      AbortSignal.timeout(this.#timeout()),
    ]);
  }
  // Never put header values in an error: they are usually credentials.
  #detail(error) {
    const cause = error?.cause;
    const text =
      cause?.code ||
      cause?.message ||
      (error instanceof TypeError
        ? "a header in mcp.json can't be sent"
        : error?.message) ||
      "unknown error";
    return redact(visible(text), this.secrets).slice(0, 200);
  }
  async #fetch(method, headers, body, signal) {
    try {
      return await this.fetch(this.server.url, {
        method,
        headers,
        body,
        redirect: "error",
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw abortError();
      throw Error(`Couldn't reach ${this.server.name}: ${this.#detail(error)}`);
    }
  }
  #post(message, signal) {
    return this.#fetch(
      "POST",
      this.#headers({
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      }),
      JSON.stringify(message),
      signal,
    );
  }
  #check(response) {
    const { status } = response;
    if (status >= 200 && status < 300) return;
    discard(response);
    if (status === 401 || status === 403)
      throw Error(
        `${this.server.name} refused access (HTTP ${status}). Check the headers in mcp.json. Sign-in (OAuth) isn't supported yet.`,
      );
    throw Error(`${this.server.name} answered HTTP ${status}.`);
  }
  #tooLarge() {
    const error = tooLarge();
    this.peer.fatal(error);
    return error;
  }
  request(message, signal) {
    this.#exchange(message, signal, false).catch((error) => {
      if (!signal.aborted) this.peer.fail(message.id, error);
    });
  }
  async #exchange(message, signal, retried) {
    const reinit = this.#afterReinit(message);
    if (reinit) {
      await reinit;
      if (signal.aborted) return;
    }
    const generation = this.generation;
    const hadSession = this.session !== null;
    const response = await this.#post(message, signal);
    if (
      response.status === 404 &&
      hadSession &&
      message.method !== "initialize" &&
      !retried
    ) {
      // The session expired: start a new one and send this once more.
      discard(response);
      if (this.generation === generation) await this.peer.reinitialize();
      if (signal.aborted) return;
      return this.#exchange(message, signal, true);
    }
    this.#check(response);
    if (message.method === "initialize") {
      const session = response.headers.get("mcp-session-id");
      this.session =
        session && /^[\x21-\x7e]{1,1024}$/.test(session) ? session : null;
    }
    const type = mediaType(response);
    if (response.status === 202 || response.status === 204 || !response.body) {
      discard(response);
      throw closedEarly();
    }
    if (type === "application/json") {
      const text = await this.#readAll(response);
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw Error(`${this.server.name} sent an unreadable answer.`);
      }
      this.peer.receive(parsed);
    } else if (type === "text/event-stream") {
      await this.#events(response, message.id, signal);
    } else {
      discard(response);
      throw Error(`${this.server.name} sent an unreadable answer.`);
    }
    if (!signal.aborted && this.peer.isPending(message.id)) throw closedEarly();
  }
  async #readAll(response) {
    if (Number(response.headers.get("content-length")) > MAX_MESSAGE) {
      discard(response);
      throw this.#tooLarge();
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_MESSAGE) {
          reader.cancel().catch(() => {});
          throw this.#tooLarge();
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error.tooLarge) throw error;
      throw Error(`Couldn't reach ${this.server.name}: ${this.#detail(error)}`);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  async #events(response, id, signal) {
    const stream = new EventStream((data) => this.#event(data));
    // Reconnects in a row that brought no new event. A server that polls
    // (closes after each event) may need many; the request timer bounds them.
    let stalled = 0;
    for (;;) {
      const before = stream.lastId;
      await this.#read(response, stream, id);
      if (signal.aborted || !this.peer.isPending(id)) return;
      // The server may close early and keep the answer for a reconnect.
      if (stream.lastId === null) throw closedEarly();
      if (stream.lastId !== before) stalled = 0;
      else if (stalled >= 3) throw closedEarly();
      stalled++;
      // At least 100 ms, so a server that answers retry: 0 can't spin us.
      // A huge value would overflow setTimeout into 1 ms.
      await delay(Math.min(Math.max(stream.retry ?? 1000, 100), 30000), signal);
      if (signal.aborted) return;
      response = await this.#fetch(
        "GET",
        this.#headers({
          Accept: "text/event-stream",
          "Last-Event-ID": stream.lastId,
        }),
        undefined,
        signal,
      );
      this.#check(response);
      if (mediaType(response) !== "text/event-stream" || !response.body) {
        discard(response);
        throw closedEarly();
      }
      stream.restart();
    }
  }
  async #read(response, stream, id) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          stream.push(decoder.decode());
          break;
        }
        stream.push(decoder.decode(value, { stream: true }));
        // The answer is in. Servers close the stream after it anyway.
        if (!this.peer.isPending(id)) break;
      }
    } catch (error) {
      if (error.tooLarge) {
        this.peer.fatal(error);
        throw error;
      }
      // A dropped stream is handled like an early close.
    } finally {
      reader.cancel().catch(() => {});
    }
  }
  #event(data) {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      this.ignored++;
      return;
    }
    if (!message || typeof message !== "object") {
      this.ignored++;
      return;
    }
    this.peer.receive(message);
  }
  async notify(message) {
    const reinit = this.#afterReinit(message);
    if (reinit) await reinit;
    const response = await this.#post(message, this.#background());
    this.#check(response);
    discard(response);
  }
  reply(message) {
    this.notify(message).catch(() => {});
  }
  async close() {
    this.stop.abort();
    if (!this.session) return;
    const headers = this.#headers({});
    this.session = null;
    try {
      const response = await this.fetch(this.server.url, {
        method: "DELETE",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      discard(response);
    } catch {
      // Ending the session is a courtesy. 405 and network errors are fine.
    }
  }
}

class McpClient extends EventEmitter {
  #options;
  #transport = null;
  #pending = new Map();
  #seq = 0;
  #ready = false;
  #connecting = null;
  #closing = null;
  #failure = null;
  #reinit = null;

  constructor(
    server,
    {
      clientInfo = { name: "open-dive", version: "0" },
      spawn = childProcess.spawn,
      fetch = globalThis.fetch,
      platform = process.platform,
      env = process.env,
      homedir = os.homedir(),
      exists = (file) => isFile(file, platform),
      isDirectory: folder = isDirectory,
    } = {},
  ) {
    super();
    this.server = server;
    this.#options = {
      clientInfo,
      spawn,
      fetch,
      platform,
      env,
      homedir,
      exists,
      isDirectory: folder,
    };
    this.serverInfo = null;
    this.instructions = "";
    this.protocolVersion = null;
    this.capabilities = {};
  }

  get ready() {
    return this.#ready && !this.#closing && !this.#failure;
  }

  // Non-JSON lines or events the server sent, which were skipped.
  get ignoredLines() {
    return this.#transport?.ignored ?? 0;
  }

  get #timeout() {
    return positive(this.server?.timeout) ?? 60000;
  }

  connect({ signal } = {}) {
    if (this.#closing) return Promise.reject(Error("Closed"));
    this.#connecting ??= this.#start(signal);
    return this.#connecting;
  }

  async #start(signal) {
    try {
      if (signal?.aborted) throw abortError();
      const { server } = this;
      if (!isObject(server) || server.error || !server.transport)
        throw Error(server?.error || "This MCP server entry isn't valid.");
      const peer = {
        receive: (message) => this.#receive(message),
        fail: (id, error) => this.#take(id)?.reject(error),
        isPending: (id) => this.#pending.has(id),
        stopped: (error) => this.#stopped(error),
        fatal: (error) => {
          this.#stopped(error);
          this.close();
        },
        reinitialize: () => this.#reinitialize(),
        reinitializing: () => this.#reinit,
      };
      const Transport =
        server.transport === "http" ? HttpTransport : StdioTransport;
      this.#transport = new Transport(server, peer, this.#options);
      this.#transport.start();
      await this.#handshake(signal);
      if (this.#failure) throw this.#failure;
      if (this.#closing) throw Error("Closed");
      // Stopped while initialized was on its way: still a stop.
      if (signal?.aborted) throw abortError();
      this.#ready = true;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async #handshake(signal) {
    let result;
    try {
      // initialize is never cancelled (spec), only given up on.
      result = await this.#request(
        "initialize",
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: this.#options.clientInfo,
        },
        { signal, cancel: false },
      );
    } catch (error) {
      if (error instanceof McpError && error.code === -32601)
        throw Error(
          "This server only speaks a newer MCP version (2026-07-28), which Open Dive doesn't support yet.",
        );
      throw error;
    }
    if (!isObject(result))
      throw Error(`${this.server.name} sent an unreadable answer.`);
    const version = result.protocolVersion;
    if (!SUPPORTED_VERSIONS.includes(version))
      throw Error(
        `This server uses MCP version ${typeof version === "string" ? visible(version).slice(0, 40) : "unknown"}, which Open Dive doesn't support.`,
      );
    this.protocolVersion = version;
    this.serverInfo = isObject(result.serverInfo) ? result.serverInfo : null;
    this.instructions =
      typeof result.instructions === "string" ? result.instructions : "";
    this.capabilities = isObject(result.capabilities)
      ? result.capabilities
      : {};
    this.#transport.negotiated(version);
    await this.#transport.notify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
  }

  // An HTTP session expired. Concurrent requests share one new handshake.
  #reinitialize() {
    this.#reinit ??= (async () => {
      try {
        this.#transport.forget();
        await this.#handshake();
      } catch (error) {
        // Without a session every later request fails. Report a stop, so
        // the server shows as stopped and is started again on next use.
        this.#stopped(error);
        throw error;
      }
      // A new session may come with a different tool list.
      if (this.ready) this.#emit("toolsChanged");
    })().finally(() => (this.#reinit = null));
    return this.#reinit;
  }

  #request(method, params, { signal, timeout = this.#timeout, cancel = true }) {
    return new Promise((resolve, reject) => {
      if (this.#failure) return reject(Error(this.#failure.message));
      if (signal?.aborted) return reject(abortError());
      const id = ++this.#seq;
      const entry = {
        resolve,
        reject,
        controller: new AbortController(),
        timer: null,
        unlisten: null,
      };
      entry.timer = setTimeout(() => {
        const name = this.server.name;
        this.#take(id)?.reject(
          Error(`${name} didn't answer within ${seconds(timeout)} seconds.`),
        );
        if (cancel) this.#cancelled(id, "timeout");
      }, timeout);
      if (signal) {
        const onAbort = () => {
          this.#take(id)?.reject(abortError());
          if (cancel) this.#cancelled(id, "cancelled");
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.unlisten = () => signal.removeEventListener("abort", onAbort);
      }
      this.#pending.set(id, entry);
      this.#transport.request(
        { jsonrpc: "2.0", id, method, params },
        entry.controller.signal,
      );
    });
  }

  // Removes a pending request and stops whatever is still working on it.
  #take(id) {
    const entry = this.#pending.get(id);
    if (!entry) return null;
    this.#pending.delete(id);
    clearTimeout(entry.timer);
    entry.unlisten?.();
    entry.controller.abort();
    return entry;
  }

  #failAll(error) {
    for (const id of [...this.#pending.keys()]) this.#take(id)?.reject(error);
  }

  #cancelled(requestId, reason) {
    if (this.#closing || this.#failure) return;
    this.#transport
      ?.notify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId, reason },
      })
      .catch(() => {});
  }

  #emit(event, value) {
    try {
      this.emit(event, value);
    } catch {
      // A listener's bug must not break the connection.
    }
  }

  #stopped(error) {
    if (this.#closing || this.#failure) return;
    this.#failure = error;
    const wasReady = this.#ready;
    this.#ready = false;
    this.#failAll(error);
    if (wasReady) this.#emit("exit", error);
  }

  #receive(message) {
    if (Array.isArray(message)) {
      for (const item of message) this.#receiveOne(item);
    } else this.#receiveOne(message);
  }

  #receiveOne(message) {
    if (!isObject(message)) return;
    if (typeof message.method === "string") {
      const { id } = message;
      if (typeof id === "string" || typeof id === "number") {
        // A tools-only client supports ping and nothing else. Answer the
        // rest so the server doesn't wait on us.
        this.#transport?.reply(
          message.method === "ping"
            ? { jsonrpc: "2.0", id, result: {} }
            : {
                jsonrpc: "2.0",
                id,
                error: { code: -32601, message: "Method not found" },
              },
        );
      } else if (
        message.method === "notifications/tools/list_changed" &&
        this.ready
      )
        this.#emit("toolsChanged");
      return;
    }
    // A late answer finds nothing: the caller already gave up.
    const entry = this.#take(message.id);
    if (!entry) return;
    if (message.error !== undefined)
      entry.reject(mcpError(message.error, this.#transport?.secrets));
    else entry.resolve(message.result);
  }

  #usable() {
    if (this.#failure) throw Error(this.#failure.message);
    if (this.#closing) throw Error("Closed");
    if (!this.#ready) throw Error(`${this.server.name} isn't connected.`);
  }

  async listTools({ signal } = {}) {
    this.#usable();
    const tools = [];
    const names = new Set();
    let cursor;
    for (let page = 0; page < MAX_PAGES && tools.length < MAX_TOOLS; page++) {
      let result;
      try {
        result = await this.#request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          { signal },
        );
      } catch (error) {
        // A server with only resources or prompts has no tools/list.
        if (page === 0 && error instanceof McpError && error.code === -32601)
          return [];
        throw error;
      }
      if (!isObject(result))
        throw Error(`${this.server.name} sent an unreadable tool list.`);
      for (const item of Array.isArray(result.tools) ? result.tools : []) {
        if (tools.length >= MAX_TOOLS) break;
        const tool = normalizeTool(item);
        if (!tool || names.has(tool.name)) continue;
        names.add(tool.name);
        tools.push(tool);
      }
      const next = result.nextCursor;
      if (typeof next !== "string" || !next || next === cursor) break;
      cursor = next;
    }
    return tools;
  }

  async callTool(name, args, { signal, timeout } = {}) {
    this.#usable();
    return this.#request(
      "tools/call",
      { name, arguments: args ?? {} },
      { signal, timeout: positive(timeout) ?? this.#timeout },
    );
  }

  stderrLine() {
    return this.#transport?.stderrLine?.() ?? "";
  }

  close() {
    this.#closing ??= (async () => {
      this.#ready = false;
      this.#failAll(Error("Closed"));
      await this.#transport?.close();
    })();
    return this.#closing;
  }
}

module.exports = {
  McpClient,
  McpError,
  PROTOCOL_VERSION,
  SUPPORTED_VERSIONS,
  childEnvironment,
  resolveCommand,
  escapeArgument,
  escapeCommand,
};
