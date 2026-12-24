const EventEmitter = require("node:events");
const crypto = require("node:crypto");
const path = require("node:path");
const { parse, template, NAME } = require("./mcp-config");
const { formatResult } = require("./mcp-prompt");
const { presets, preset } = require("./mcp-presets");

// Runs the MCP servers listed in mcp.json. Servers stay off until the user
// turns each one on; that choice is saved with a fingerprint of what runs, so
// an edited command or address needs turning on again.
const HEX = /^[0-9a-f]{64}$/;
const SKIP = ["__proto__", "constructor", "prototype"];
const plain = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const seconds = (ms) => {
  const n = Math.max(1, Math.round(ms / 1000));
  return n === 1 ? "1 second" : `${n} seconds`;
};
const cancelled = () =>
  Object.assign(Error("Cancelled"), { name: "AbortError" });

// Values from mcp.json that must never reach the dashboard: everything filled
// in from ${VAR}, plus env and header values. Longest first, so a value that
// contains another is hidden whole.
function secretsOf(server) {
  const values = [
    ...(Array.isArray(server?.secrets) ? server.secrets : []),
    ...Object.values(plain(server?.env) ? server.env : {}),
    ...Object.values(plain(server?.headers) ? server.headers : {}),
  ]
    // "Bearer abc123": a server may echo the credential without its scheme.
    .flatMap((v) =>
      typeof v === "string"
        ? [v, /^[A-Za-z][\w.+-]*\s+(\S[\s\S]*)$/.exec(v)?.[1].trim()]
        : [],
    )
    .filter((v) => typeof v === "string" && v.length >= 6);
  return [...new Set(values)].sort((a, b) => b.length - a.length);
}

function redact(message, secrets) {
  let text = String(message ?? "");
  for (const secret of secrets) text = text.replaceAll(secret, "•••");
  return text;
}

// Short, single-line and safe for the dashboard.
function short(message, max = 300) {
  const text = String(message ?? "")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : text;
}

// Sorted keys, so a server that only reorders its JSON keeps its trust.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!plain(value)) return value;
  const out = {};
  for (const key of Object.keys(value).sort())
    Object.defineProperty(out, key, {
      value: canonical(value[key]),
      enumerable: true,
    });
  return out;
}

// Trust covers the exact tool list. Anything the model reads or sends to the
// tool counts, so a quietly changed tool has to be trusted again.
function toolsHash(tools) {
  const rows = (Array.isArray(tools) ? tools : [])
    .map((t) => [
      t?.name ?? null,
      t?.title ?? null,
      t?.description ?? null,
      t?.inputSchema ?? null,
      t?.annotations ?? null,
    ])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return sha256(JSON.stringify(canonical(rows)));
}

// Everything the client uses, so a reload restarts a server whose ${VAR}
// values changed. It stays in memory only.
const keyOf = (s) =>
  sha256(
    JSON.stringify([
      s.fingerprint,
      s.timeout,
      s.command,
      s.args,
      s.env,
      s.cwd,
      s.url,
      s.headers,
    ]),
  );

function argumentsOf(value) {
  if (value === undefined || value === null || value === "") return {};
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      parsed = null;
    }
  }
  if (!plain(parsed)) throw Error("MCP arguments must be a JSON object.");
  return parsed;
}

function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const stop = () => reject(cancelled());
    signal.addEventListener("abort", stop, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

// Loaded only when a server really starts, so tests can pass their own.
function defaultClient(server, options) {
  const { McpClient } = require("./mcp-client");
  return new McpClient(server, options);
}

class McpManager extends EventEmitter {
  #servers = [];
  #error = null;
  #runs = new Map();
  #closed = false;
  // Clients still shutting down after a failure, so quitting can wait.
  #closing = new Set();
  // The last close per server name, so a restart waits for the old process
  // to let go of its port or lock.
  #stopping = new Map();

  constructor({
    file,
    env = process.env,
    withheld = [],
    load = () => ({}),
    save = () => {},
    onChange = () => {},
    clientInfo,
    createClient = defaultClient,
    fs = require("node:fs"),
    startTimeout,
  } = {}) {
    super();
    this.file = file;
    this.env = env;
    this.withheld = withheld;
    this.load = load;
    this.save = save;
    this.onChange = onChange;
    this.clientInfo = clientInfo;
    this.createClient = createClient;
    this.fs = fs;
    this.startTimeout = startTimeout;
  }

  // Adds a ready-made server to mcp.json. It starts off, like any other entry.
  // `places` gives the folders a preset needs: { documents, userData }.
  async addPreset(id, places) {
    const chosen = preset(id);
    if (!chosen) throw Error("Unknown preset.");
    this.ensureFile();
    let data;
    try {
      data = JSON.parse(
        String(this.fs.readFileSync(this.file, "utf8")).replace(/^\uFEFF/, ""),
      );
    } catch {
      throw Error(
        "mcp.json isn't valid JSON. Fix it first, then add the server.",
      );
    }
    if (!plain(data)) throw Error("mcp.json must be an object. Fix it first.");
    data.mcpServers ??= {};
    if (!plain(data.mcpServers))
      throw Error("mcpServers in mcp.json must be an object. Fix it first.");
    const entry = chosen.entry(places);
    const same = JSON.stringify(entry);
    if (Object.values(data.mcpServers).some((e) => JSON.stringify(e) === same))
      throw Error(chosen.label + " is already in mcp.json.");
    let name = chosen.id;
    for (let n = 2; Object.hasOwn(data.mcpServers, name); n++)
      name = chosen.id + "-" + n;
    if (Object.keys(data.mcpServers).length >= 20)
      throw Error("mcp.json already has 20 servers, the most Open Dive uses.");
    data.mcpServers[name] = entry;
    const state = this.#state();
    if (Object.hasOwn(state, name)) {
      delete state[name];
      this.save(state);
    }
    // Written whole and then renamed, so a crash never leaves half a file.
    const temp = this.file + ".tmp";
    this.fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", {
      mode: 0o600,
    });
    this.fs.renameSync(temp, this.file);
    await this.reload();
    return name;
  }

  ensureFile() {
    try {
      this.fs.mkdirSync?.(path.dirname(this.file), { recursive: true });
    } catch {}
    try {
      this.fs.writeFileSync(this.file, template, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    return this.file;
  }

  async reload() {
    let text = null;
    let error = null;
    let servers = [];
    try {
      text = this.fs.readFileSync(this.file, "utf8");
    } catch (e) {
      // No file yet just means no servers.
      if (e?.code !== "ENOENT")
        error = `Couldn't read mcp.json (${e?.code || "unknown error"}).`;
    }
    if (typeof text === "string") {
      if (text.length > 1048576) error = "mcp.json is too large.";
      else
        ({ error, servers } = parse(text, {
          env: this.env ?? {},
          withheld: this.withheld ?? [],
        }));
    }
    this.#servers = servers;
    this.#error = error;

    const state = this.#state();
    const work = [];
    for (const [name, run] of [...this.#runs]) {
      const server = this.#find(name);
      if (
        !server ||
        !this.#enabled(server, state) ||
        run.key !== keyOf(server) ||
        run.status === "error"
      )
        work.push(this.#stop(name));
      else {
        run.server = server;
        if (run.status === "starting") work.push(run.promise);
        // Remote servers seldom send change notices, so Reload lists again.
        else work.push(this.#relist(run));
      }
    }
    // Start together, so one slow server doesn't hold up the others.
    for (const server of this.#servers)
      if (this.#enabled(server, state) && !this.#runs.has(server.name))
        work.push(this.#start(server).promise);
    this.#notify();
    await Promise.all(work);
  }

  snapshot() {
    const state = this.#state();
    return {
      file: path.basename(this.file || "mcp.json"),
      presets: presets.map(({ id, label, about }) => ({ id, label, about })),
      error: this.#error ? short(this.#error) : null,
      servers: this.#servers.map((server) => {
        const row = {
          name: server.name,
          transport: server.transport,
          display: server.display,
          details: Array.isArray(server.details) ? [...server.details] : [],
          enabled: false,
          trusted: false,
          savedTrust: false,
          status: "invalid",
          tools: 0,
          error: server.error ? short(server.error) : null,
        };
        if (server.error) return row;
        const entry = Object.hasOwn(state, server.name)
          ? state[server.name]
          : null;
        row.enabled = this.#enabled(server, state);
        if (!row.enabled) {
          row.status = entry?.enabled === true ? "changed" : "off";
          return row;
        }
        // Trust the user gave that comes back once the server is ready.
        row.savedTrust = entry.trusted === true;
        const run = this.#runs.get(server.name);
        // Enabled but not started yet: setEnabled saves just before it starts.
        row.status = run?.status ?? (this.#closed ? "off" : "starting");
        if (run?.status === "error") row.error = short(run.error);
        if (run?.status === "ready") {
          row.tools = run.tools.length;
          // What the AI could call, so the person can look before trusting.
          row.toolList = run.tools.slice(0, 100).map((tool) => ({
            name: tool.name,
            about: short(tool.description || tool.title || "", 160),
          }));
          row.trusted = this.#trusted(server, state);
          if (entry.trusted === true && !row.trusted) row.toolsChanged = true;
        }
        return row;
      }),
    };
  }

  catalog() {
    const state = this.#state();
    const out = [];
    for (const server of this.#servers) {
      const run = this.#runs.get(server.name);
      if (!this.#enabled(server, state) || run?.status !== "ready") continue;
      for (const t of run.tools)
        out.push({
          server: server.name,
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.annotations,
        });
    }
    return out;
  }

  server(name) {
    const server = this.#find(name);
    if (!server) return null;
    const state = this.#state();
    const enabled = this.#enabled(server, state);
    return {
      name: server.name,
      enabled,
      trusted: this.#trusted(server, state),
      ready: enabled && this.#runs.get(server.name)?.status === "ready",
      timeout: server.timeout,
    };
  }

  tool(server, name) {
    return (
      this.catalog().find((t) => t.server === server && t.name === name) ?? null
    );
  }

  // What a consent dialog shows, found the same way setEnabled finds it.
  describe(name) {
    const server = this.#find(name);
    if (!server) return null;
    const state = this.#state();
    return {
      name: server.name,
      transport: server.transport,
      display: server.display,
      details: [...server.details],
      fingerprint: server.fingerprint,
      enabled: this.#enabled(server, state),
      trusted: this.#trusted(server, state),
    };
  }

  // True while any server is starting, running or still shutting down.
  hasRunning() {
    for (const run of this.#runs.values())
      if (run.status === "starting" || run.status === "ready") return true;
    return this.#closing.size > 0;
  }

  // `fingerprint` is what the user saw: if mcp.json changed since, refuse.
  async setEnabled(name, value, options = {}) {
    const server = this.#find(name);
    if (!server) throw Error("Unknown MCP server.");
    const seen = options?.fingerprint;
    if (value === true && seen !== undefined && seen !== server.fingerprint)
      throw Error(
        "mcp.json changed. Check the server again before turning it on.",
      );
    const state = this.#state();
    if (value === true) {
      // Turning on again also clears trust: the user approves it afresh.
      state[name] = { enabled: true, fingerprint: server.fingerprint };
      this.save(state);
      let run = this.#runs.get(name);
      if (run && (run.key !== keyOf(server) || run.status === "error")) {
        this.#stop(name);
        run = null;
      }
      run ??= this.#start(server);
      this.#notify();
      await run.promise;
    } else {
      state[name] = { enabled: false };
      this.save(state);
      const stopping = this.#stop(name);
      this.#notify();
      await stopping;
    }
  }

  async setTrusted(name, value) {
    const server = this.#find(name);
    if (!server) throw Error("Unknown MCP server.");
    const state = this.#state();
    if (value === true) {
      const run = this.#runs.get(name);
      if (!this.#enabled(server, state) || run?.status !== "ready")
        throw Error("Turn the server on and wait until it's ready.");
      state[name] = { ...state[name], trusted: true, tools: run.hash };
    } else if (Object.hasOwn(state, name)) {
      const { trusted, tools, ...rest } = state[name];
      state[name] = rest;
    }
    this.save(state);
    this.#notify();
  }

  // Starts an enabled server that crashed or never started. One try only.
  async ensure(name, { signal } = {}) {
    const server = this.#find(name);
    if (!server) throw Error("Unknown MCP server.");
    if (!this.#enabled(server, this.#state()))
      throw Error(`Turn on ${name} in Open Dive first.`);
    let run = this.#runs.get(name);
    if (run?.status === "ready") return;
    if (!run || run.status === "error") {
      this.#stop(name);
      run = this.#start(server);
      this.#notify();
    }
    await abortable(run.promise, signal);
    if (this.#runs.get(name) !== run || run.status !== "ready")
      throw Error(run.error || `${name} isn't ready.`);
  }

  async call(server, tool, args, { signal } = {}) {
    let run, input;
    try {
      input = argumentsOf(args);
      await this.ensure(server, { signal });
      run = this.#runs.get(server);
      if (run?.status !== "ready") throw Error(`${server} isn't ready.`);
      if (!run.tools.some((t) => t.name === tool))
        throw Error(
          typeof tool === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(tool)
            ? `${server} has no tool named ${tool}.`
            : "Unknown MCP tool.",
        );
    } catch (error) {
      // Nothing reached the server, so the outcome is known.
      if (error?.name !== "AbortError") error.notSent = true;
      throw error;
    }
    // Client errors go back unchanged; main.js decides what to say.
    const result = await run.client.callTool(tool, input, {
      signal,
      timeout: run.server.timeout,
    });
    return formatResult(result, { server, tool });
  }

  async close() {
    this.#closed = true;
    await Promise.all([
      ...[...this.#runs.keys()].map((name) => this.#stop(name)),
      ...this.#closing,
    ]);
  }

  // The saved choices may be stale or hand-edited: keep only what is valid.
  #state() {
    let raw;
    try {
      raw = this.load();
    } catch {}
    const state = {};
    if (!plain(raw)) return state;
    for (const name of Object.keys(raw)) {
      if (!NAME.test(name) || SKIP.includes(name)) continue;
      const entry = raw[name];
      if (!plain(entry)) continue;
      if (
        entry.enabled === true &&
        typeof entry.fingerprint === "string" &&
        HEX.test(entry.fingerprint)
      ) {
        state[name] = { enabled: true, fingerprint: entry.fingerprint };
        if (
          entry.trusted === true &&
          typeof entry.tools === "string" &&
          HEX.test(entry.tools)
        )
          Object.assign(state[name], { trusted: true, tools: entry.tools });
      } else if (entry.enabled === false) state[name] = { enabled: false };
    }
    return state;
  }

  // Invalid entries can share a cleaned-up name; only a valid one counts.
  #find(name) {
    if (typeof name !== "string") return null;
    return this.#servers.find((s) => s.name === name && !s.error) ?? null;
  }

  #enabled(server, state) {
    if (server.error || !Object.hasOwn(state, server.name)) return false;
    const entry = state[server.name];
    return entry.enabled === true && entry.fingerprint === server.fingerprint;
  }

  #trusted(server, state) {
    const run = this.#runs.get(server.name);
    return (
      this.#enabled(server, state) &&
      run?.status === "ready" &&
      state[server.name].trusted === true &&
      state[server.name].tools === run.hash
    );
  }

  #notify() {
    try {
      this.onChange();
      this.emit("change");
    } catch {}
  }

  #start(server) {
    const run = {
      server,
      key: keyOf(server),
      status: "starting",
      error: null,
      tools: [],
      hash: null,
      client: null,
      timer: null,
    };
    this.#runs.set(server.name, run);
    run.promise = this.#connect(run).then(() => this.#notify());
    return run;
  }

  async #connect(run) {
    const { server } = run;
    const current = () =>
      this.#runs.get(server.name) === run && run.status === "starting";
    const ms = this.startTimeout ?? server.timeout;
    // Aborted by the timeout below, or by #stop when the user turns it off.
    const controller = (run.controller = new AbortController());
    let timer;
    try {
      if (this.#closed) throw Error("Closed");
      const previous = this.#stopping.get(server.name);
      const work = (async () => {
        if (previous) {
          await previous;
          if (!current() || this.#closed) throw Error("Stopped");
        }
        const client = this.createClient(server, {
          clientInfo: this.clientInfo,
        });
        run.client = client;
        client.on("exit", (error) => this.#exited(run, error));
        client.on("toolsChanged", () => this.#changed(run));
        await client.connect({ signal: controller.signal });
        return client.listTools({ signal: controller.signal });
      })();
      work.catch(() => {});
      // The whole start is bounded, even if a step ignores the signal.
      const expired = new Promise((_, reject) => {
        const fail = () =>
          reject(Error(`${server.name} didn't start within ${seconds(ms)}.`));
        timer = setTimeout(() => {
          fail();
          controller.abort();
        }, ms);
        controller.signal.addEventListener("abort", fail, { once: true });
      });
      const tools = await Promise.race([work, expired]);
      if (!current()) return;
      run.tools = Array.isArray(tools) ? tools : [];
      run.hash = toolsHash(run.tools);
      run.status = "ready";
    } catch (error) {
      if (!current()) return;
      this.#failed(run, error, `${server.name} couldn't start.`);
    } finally {
      clearTimeout(timer);
    }
  }

  #failed(run, error, fallback) {
    clearTimeout(run.timer);
    run.status = "error";
    // Hidden before shortening, so a cut can't leave half a token behind.
    run.error =
      short(redact(error?.message, secretsOf(run.server))) || fallback;
    run.tools = [];
    run.hash = null;
    this.#remember(run.server.name, this.#quietClose(run.client));
  }

  #exited(run, error) {
    if (this.#runs.get(run.server.name) !== run || run.status === "error")
      return;
    this.#failed(run, error, `${run.server.name} stopped.`);
    this.#notify();
  }

  // Servers often send several change notices at once; list once after them.
  #changed(run) {
    if (this.#runs.get(run.server.name) !== run) return;
    clearTimeout(run.timer);
    run.timer = setTimeout(() => this.#relist(run), 250);
    run.timer.unref?.();
  }

  async #relist(run) {
    clearTimeout(run.timer);
    run.timer = null;
    if (this.#closed) return;
    // Only the newest list counts, even if an older one answers later.
    const seq = (run.lists = (run.lists ?? 0) + 1);
    const current = () =>
      this.#runs.get(run.server.name) === run &&
      run.status === "ready" &&
      run.lists === seq;
    if (this.#runs.get(run.server.name) === run && run.status === "starting")
      return this.#changed(run);
    if (!current()) return;
    try {
      const tools = await run.client.listTools();
      if (!current()) return;
      run.tools = Array.isArray(tools) ? tools : [];
      run.hash = toolsHash(run.tools);
    } catch (error) {
      if (!current()) return;
      this.#failed(run, error, `${run.server.name} couldn't list its tools.`);
    }
    this.#notify();
  }

  #stop(name) {
    const run = this.#runs.get(name);
    if (!run) return Promise.resolve();
    this.#runs.delete(name);
    clearTimeout(run.timer);
    run.controller?.abort();
    return this.#remember(name, this.#quietClose(run.client));
  }

  #remember(name, closing) {
    this.#stopping.set(name, closing);
    closing.finally(() => {
      if (this.#stopping.get(name) === closing) this.#stopping.delete(name);
    });
    return closing;
  }

  #quietClose(client) {
    let closing;
    try {
      closing = Promise.resolve(client?.close()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
    this.#closing.add(closing);
    closing.finally(() => this.#closing.delete(closing));
    return closing;
  }
}

module.exports = { McpManager, toolsHash };
