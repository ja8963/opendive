const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { setImmediate: tick } = require("node:timers/promises");

const read = (name) =>
  fs.readFileSync(path.join(__dirname, "../app", name), "utf8");

function stub(t, name, exports) {
  const id = require.resolve(name);
  const original = require.cache[id];
  require.cache[id] = { loaded: true, exports };
  t.after(() => {
    if (original) require.cache[id] = original;
    else delete require.cache[id];
  });
}

// The real dashboard handler, with a stand-in Electron and no real windows.
function loadDashboard(t, snapshot = { file: "mcp.json", servers: [] }) {
  const handlers = {};
  const windows = [];
  class Window extends EventEmitter {
    focused = true;
    webContents = {
      mainFrame: {},
      sent: [],
      send(...args) {
        this.sent.push(args);
      },
      setWindowOpenHandler() {},
      on() {},
    };
    constructor() {
      super();
      windows.push(this);
    }
    isDestroyed = () => false;
    isFocused = () => this.focused;
    removeMenu() {}
    loadFile() {}
    minimize() {}
    restore() {}
    show() {}
    focus() {}
    setIgnoreMouseEvents() {}
    setContentProtection() {}
    getSize = () => [340, 84];
    setPosition() {}
    showInactive() {}
    hide() {}
  }
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dashboard-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  stub(t, "electron", {
    BrowserWindow: Window,
    ipcMain: { handle: (name, fn) => (handlers[name] = fn) },
    app: { getPath: () => userData, quit() {} },
    shell: { openExternal: async () => {} },
    nativeTheme: { themeSource: "system" },
    screen: {
      getPrimaryDisplay: () => ({
        workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      }),
    },
  });
  // Spoken replies would start PowerShell. A fake child stands in for it.
  const children = [];
  const spawn = childProcess.spawn;
  childProcess.spawn = () => {
    const child = new EventEmitter();
    child.stdin = { on() {}, end() {} };
    child.kill = () => {};
    children.push(child);
    return child;
  };
  const id = require.resolve("../app/dashboard");
  delete require.cache[id];
  t.after(() => delete require.cache[id]);
  let dashboard;
  try {
    dashboard = require("../app/dashboard");
  } finally {
    childProcess.spawn = spawn;
  }
  const calls = [];
  const adapter = {
    active: false,
    failure: null,
    state: () => ({ active: adapter.active, mcp: snapshot }),
    async mcp(data, win) {
      calls.push([data, win]);
      if (adapter.failure) throw adapter.failure;
    },
    stop() {},
  };
  const hub = dashboard.start(adapter);
  const [w] = windows;
  const send = (op, data, sender = w.webContents) =>
    handlers["dashboard:action"](
      { sender, senderFrame: sender.mainFrame },
      op,
      data,
    );
  return { adapter, calls, children, hub, send, w, snapshot };
}

test("the mcp op checks its data before main sees it", async (t) => {
  const { send, calls } = loadDashboard(t);
  class Request {
    op = "reload";
  }
  for (const data of [
    undefined,
    null,
    "open",
    ["open"],
    new Request(),
    {},
    { op: "delete" },
    { op: "OPEN" },
    { op: 1 },
    { op: "enable", value: true },
    { op: "enable", name: 5, value: true },
    { op: "enable", name: "", value: true },
    { op: "enable", name: "x".repeat(65), value: true },
    { op: "enable", name: "files", value: "true" },
    { op: "enable", name: "files", value: 1 },
    { op: "trust", name: "files" },
    { op: "trust", name: "files", value: null },
  ])
    assert.equal(
      await send("mcp", data),
      "Unknown action.",
      JSON.stringify(data),
    );
  assert.deepEqual(calls, []);
  // Only the known fields are passed on.
  await send("mcp", {
    op: "enable",
    name: "x".repeat(64),
    value: false,
    command: "calc.exe",
  });
  await send("mcp", { op: "reload", name: "files", value: true, extra: 1 });
  assert.deepEqual(
    calls.map(([data]) => data),
    [{ op: "enable", name: "x".repeat(64), value: false }, { op: "reload" }],
  );
});

test("managing tools needs the dashboard in front and its own page", async (t) => {
  const { send, calls, w } = loadDashboard(t);
  w.focused = false;
  for (const data of [
    { op: "open" },
    { op: "folder" },
    { op: "reload" },
    { op: "enable", name: "files", value: true },
    { op: "trust", name: "files", value: true },
  ])
    assert.equal(
      await send("mcp", data),
      "Bring Open Dive to the front to manage tools.",
    );
  w.focused = true;
  // Another page, or a frame inside this one, gets no answer at all.
  const other = { mainFrame: {} };
  assert.equal(await send("mcp", { op: "open" }, other), undefined);
  assert.deepEqual(calls, []);
});

test("a running task blocks server changes but not the file", async (t) => {
  const { send, calls, adapter, w, snapshot } = loadDashboard(t);
  adapter.active = true;
  for (const data of [
    { op: "reload" },
    { op: "enable", name: "files", value: true },
    { op: "trust", name: "files", value: false },
  ])
    assert.equal(await send("mcp", data), "Stop the current task first.");
  assert.deepEqual(calls, []);
  // Opening mcp.json is handled before the generic task check.
  for (const op of ["open", "folder"]) {
    const state = await send("mcp", { op });
    assert.equal(state.mcp, snapshot);
    assert.equal(state.active, true);
  }
  assert.deepEqual(
    calls.map(([data, win]) => [data.op, win === w]),
    [
      ["open", true],
      ["folder", true],
    ],
  );
});

test("other dashboard work in progress also blocks server changes", async (t) => {
  const restore = process.env.SystemRoot;
  process.env.SystemRoot ??= "C:\\Windows";
  t.after(() => {
    if (restore === undefined) delete process.env.SystemRoot;
  });
  const { send, calls, children, hub } = loadDashboard(t);
  await send("speak", true);
  hub.speakReply("Here is the answer");
  assert.equal(children.length, 1);
  assert.equal(
    await send("mcp", { op: "reload" }),
    "Stop the current task first.",
  );
  assert.equal((await send("mcp", { op: "open" })).wake, "off");
  // Once the reply has been spoken, the change goes through.
  children[0].emit("exit", 0);
  assert.equal(typeof (await send("mcp", { op: "reload" })), "object");
  assert.deepEqual(
    calls.map(([data]) => data.op),
    ["open", "reload"],
  );
});

test("a change returns the new dashboard state, or the reason it failed", async (t) => {
  const { send, calls, adapter, w, snapshot } = loadDashboard(t, {
    file: "mcp.json",
    error: null,
    servers: [{ name: "files", status: "ready", enabled: true }],
  });
  const state = await send("mcp", { op: "trust", name: "files", value: true });
  assert.equal(state.mcp, snapshot);
  assert.equal(state.theme, "system");
  assert.equal(state.wake, "off");
  assert.deepEqual(calls[0][0], { op: "trust", name: "files", value: true });
  assert.equal(calls[0][1], w);
  adapter.failure = Error("Turn the server on and wait until it's ready.");
  assert.equal(
    await send("mcp", { op: "trust", name: "files", value: true }),
    "Turn the server on and wait until it's ready.",
  );
  adapter.failure = { code: 1 };
  assert.equal(
    await send("mcp", { op: "reload" }),
    "Could not complete that action.",
  );
  delete adapter.mcp;
  assert.equal(
    await send("mcp", { op: "open" }),
    "MCP tools aren't available here.",
  );
});

test("the card sits in Connections with three buttons, a status line and a list", () => {
  const html = read("dashboard.html");
  const models = html.match(
    /<section[^>]*id="models"[^>]*>([\s\S]*?)<\/section>/,
  );
  assert.ok(models, "section#models");
  const section = models[1];
  const card = section.match(/<article id="mcpCard">([\s\S]*?)<\/article>/);
  assert.ok(card, "article#mcpCard inside section#models");
  const body = card[1];
  const words = (s) => s.replace(/\s+/g, " ").trim();
  assert.match(body, /<h3>Tools from MCP servers<\/h3>/);
  assert.ok(
    words(body).includes(
      "<p> Let Open Dive use tools from MCP servers. Add a ready-made server below or write your own in mcp.json, then turn each one on here. It asks before every tool call. A server you trust follows your Approvals level. </p>",
    ),
  );
  const row = body.match(/<div class="fileRow">([\s\S]*?)<\/div>/);
  assert.ok(row, "a .fileRow");
  assert.deepEqual(
    [...row[1].matchAll(/<button id="(\w+)">([^<]*)<\/button>/g)].map(
      ([, id, label]) => [id, label],
    ),
    [
      ["mcpOpen", "Edit mcp.json"],
      ["mcpFolder", "Show file"],
      ["mcpReload", "Reload"],
    ],
  );
  assert.match(body, /<small id="mcpFile" role="status"><\/small>/);
  assert.match(body, /<div id="mcpList" aria-live="polite"><\/div>/);
  // tab() hides every <section>, and the page's CSP blocks inline styles.
  assert.doesNotMatch(body, /<section/);
  assert.doesNotMatch(html, /\sstyle=|\son\w+=/);
  // After the Custom API card, before the privacy note.
  const at = (text) => section.indexOf(text);
  assert.ok(at("<h3>Custom API</h3>") < at('<article id="mcpCard">'));
  assert.ok(
    at('<article id="mcpCard">') < at("AI requests may share the primary"),
  );
  // Every id the view looks up exists, once.
  for (const [, id] of read("dashboard-view.js").matchAll(/\$\("(mcp\w+)"\)/g))
    assert.equal(html.split(`id="${id}"`).length, 2, id);
});

test("the MCP painter only ever writes text", () => {
  const view = read("dashboard-view.js");
  const start = view.indexOf("const mcpStates");
  const end = view.indexOf('action("state");', start);
  assert.ok(start > 0 && end > start);
  const painter = view.slice(start, end);
  assert.match(painter, /function paintMcp\(/);
  assert.doesNotMatch(
    painter,
    /innerHTML|outerHTML|insertAdjacentHTML|DOMParser|createContextualFragment|document\.write/,
  );
  // The icons are the page's only markup, and they are fixed strings.
  assert.equal(view.split("innerHTML").length, 2);
});

// The real view script with just enough of a page around it.
function loadView(reply) {
  const elements = new Map();
  const markup = [];
  const created = [];
  const sent = [];
  let paint;
  function element(tag) {
    let text = "";
    const el = {
      localName: tag,
      children: [],
      parentElement: null,
      dataset: {},
      attributes: {},
      className: "",
      hidden: false,
      disabled: false,
      checked: false,
      value: "",
      type: "",
      get textContent() {
        return (
          text +
          this.children
            .map((c) => (typeof c === "string" ? c : c.textContent))
            .join("")
        );
      },
      set textContent(value) {
        this.children = [];
        text = String(value);
      },
      style: { setProperty() {}, removeProperty() {} },
      classList: { toggle() {}, add() {}, remove() {} },
      append(...nodes) {
        for (const n of nodes) {
          if (typeof n === "object") n.parentElement = this;
          this.children.push(n);
        }
      },
      prepend(...nodes) {
        this.children.unshift(...nodes);
      },
      replaceChildren(...nodes) {
        this.children = [];
        text = "";
        this.append(...nodes);
      },
      insertBefore(n, ref) {
        const i = this.children.indexOf(ref);
        this.children.splice(i < 0 ? this.children.length : i, 0, n);
      },
      remove() {
        const parent = this.parentElement;
        if (parent) parent.children = parent.children.filter((c) => c !== this);
      },
      get lastChild() {
        return this.children.at(-1);
      },
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      querySelector: () => null,
      focus() {},
      showModal() {},
      close() {},
      addEventListener() {},
    };
    for (const name of ["innerHTML", "outerHTML"])
      Object.defineProperty(el, name, {
        get: () => "",
        set: (value) => markup.push(value),
      });
    el.insertAdjacentHTML = (_, value) => markup.push(value);
    return el;
  }
  const get = (id) => {
    if (!elements.has(id)) {
      const el = element("div");
      el.id = id;
      el.parentElement = element("div");
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const sandbox = {
    document: {
      hidden: false,
      getElementById: get,
      querySelectorAll: () => [],
      querySelector: (q) => get("query " + q),
      createElement: (tag) => {
        const el = element(tag);
        created.push(el);
        return el;
      },
      addEventListener() {},
    },
    window: { addEventListener() {} },
    navigator: {},
    microphoneCheck: () => () => {},
    // A toast must not keep the test process alive.
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimeout,
    pilot: {
      level() {},
      transcript() {},
      watch: (fn) => (paint = fn),
      // IPC copies what the page sends.
      send: async (op, data) => {
        sent.push([op, data === undefined ? data : structuredClone(data)]);
        return reply(op, data);
      },
    },
  };
  vm.runInNewContext(read("dashboard-view.js"), sandbox, {
    filename: "dashboard-view.js",
  });
  const rows = () =>
    get("mcpList").children.map((row) => {
      const [line, about, toggles] = row.children;
      const [name, pill] = line.children;
      const [on, trust] = toggles.children.map((label) => ({
        label: label.textContent,
        box: label.children[0],
      }));
      return {
        row,
        className: row.className,
        name: name.textContent,
        pill: pill.textContent,
        pillClass: pill.className,
        notes: about.children.map((c) => c.textContent),
        on,
        trust,
      };
    });
  return { get, rows, sent, markup, created, paint: (d) => paint(d) };
}

const server = (name, status, extra = {}) => ({
  name,
  transport: "stdio",
  display: "node " + name + ".js",
  enabled: ["ready", "starting", "error"].includes(status),
  trusted: false,
  status,
  tools: 0,
  error: null,
  ...extra,
});
const mcp = (servers, error = null) => ({ file: "mcp.json", error, servers });

test("each server shows its name, state, full command and both switches", async () => {
  const view = loadView(async () => ({ mcp: mcp([]) }));
  await tick();
  const display =
    'npx -y @modelcontextprotocol/server-filesystem "C:\\Users\\me\\My Documents" ' +
    "--very-long-flag-".repeat(20);
  view.paint({
    active: false,
    mcp: mcp([
      server("files", "ready", { display, tools: 3, trusted: true }),
      server("one", "ready", { tools: 1 }),
      server("remote", "error", {
        transport: "http",
        display: "https://example.com/mcp",
        error: "remote answered HTTP 500.",
        toolsChanged: true,
      }),
      server("bad name", "invalid", {
        error: "Use a name made of letters, digits, - or _ (up to 64).",
      }),
      server("moved", "changed"),
      server("slow", "starting"),
      server("idle", "off"),
      server("rug", "ready", {
        tools: 2,
        toolsChanged: true,
        savedTrust: true,
      }),
      server("broken", "error", { savedTrust: true, error: "broken stopped." }),
    ]),
  });
  const rows = view.rows();
  assert.deepEqual(
    rows.map((r) => [r.name, r.pill]),
    [
      ["files", "On · 3 tools"],
      ["one", "On · 1 tool"],
      ["remote", "Error"],
      ["bad name", "Check mcp.json"],
      ["moved", "Changed · turn on again"],
      ["slow", "Starting"],
      ["idle", "Off"],
      ["rug", "On · 2 tools"],
      ["broken", "Error"],
    ],
  );
  for (const r of rows) {
    assert.equal(r.className, "savedRow");
    assert.equal(r.pillClass, "jobState");
    assert.equal(r.on.label, " On");
    // Trusted calls still ask in the stricter Approvals levels.
    assert.equal(r.trust.label, " Trusted · follows your Approvals level");
    assert.equal(r.on.box.type, "checkbox");
    assert.equal(r.trust.box.type, "checkbox");
  }
  const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
  // Never shortened: it is what the person approves.
  assert.deepEqual(byName.files.notes, [display]);
  // An error wins over the trust note, each on its own line.
  assert.deepEqual(byName.remote.notes, [
    "https://example.com/mcp",
    "remote answered HTTP 500.",
  ]);
  assert.deepEqual(byName.rug.notes, [
    "node rug.js",
    "Tools changed since you trusted it.",
  ]);
  // Saved trust waits for the crashed server to be ready again.
  assert.deepEqual(byName.broken.notes, [
    "node broken.js",
    "broken stopped.",
    "Trusted · applies again once it's ready",
  ]);
  assert.deepEqual(
    rows.map((r) => [r.name, r.on.box.checked, r.on.box.disabled]),
    [
      ["files", true, false],
      ["one", true, false],
      ["remote", true, false],
      ["bad name", false, true],
      ["moved", false, false],
      ["slow", true, false],
      ["idle", false, false],
      ["rug", true, false],
      ["broken", true, false],
    ],
  );
  // Trust can be given only to a ready server, and taken back at any time.
  assert.deepEqual(
    rows.map((r) => [r.name, r.trust.box.checked, r.trust.box.disabled]),
    [
      ["files", true, false],
      ["one", false, false],
      ["remote", false, true],
      ["bad name", false, true],
      ["moved", false, true],
      ["slow", false, true],
      ["idle", false, true],
      ["rug", false, false],
      ["broken", true, false],
    ],
  );
  assert.equal(view.get("mcpFile").textContent, "");
  assert.equal(view.get("mcpCard").hidden, false);
  assert.equal(view.get("mcpReload").disabled, false);
});

test("the status line shows a file problem or how to start", async () => {
  const view = loadView(async () => ({}));
  await tick();
  view.paint({ mcp: mcp([]) });
  assert.equal(
    view.get("mcpFile").textContent,
    "No servers yet. Choose Edit mcp.json to add one.",
  );
  view.paint({ mcp: mcp([], "mcp.json isn't valid JSON: Unexpected end") });
  assert.equal(
    view.get("mcpFile").textContent,
    "mcp.json isn't valid JSON: Unexpected end",
  );
  view.paint({
    mcp: mcp([server("files", "ready")], "Only the first 20 servers are used."),
  });
  assert.equal(
    view.get("mcpFile").textContent,
    "Only the first 20 servers are used.",
  );
  assert.equal(view.rows().length, 1);
  // A broken snapshot draws an empty list instead of failing the page.
  view.paint({ mcp: { servers: "nope" } });
  assert.equal(view.get("mcpList").children.length, 0);
  view.paint({ mcp: { servers: [null, 5, server("ok", "off")] } });
  assert.deepEqual(
    view.rows().map((r) => r.name),
    ["ok"],
  );
  // No snapshot from main: the card stays out of the way.
  view.paint({});
  assert.equal(view.get("mcpCard").hidden, true);
});

test("markup in a name, command or error stays text", async () => {
  const view = loadView(async () => ({}));
  await tick();
  const attack = '<img src=x onerror="pilot.send(`mcp`)">';
  view.paint({
    mcp: mcp([
      server(attack, "error", {
        display: "<b>calc.exe</b>",
        error: "<script>alert(1)</script>",
      }),
    ]),
  });
  const [row] = view.rows();
  assert.equal(row.name, attack);
  assert.deepEqual(row.notes, ["<b>calc.exe</b>", "<script>alert(1)</script>"]);
  assert.deepEqual(view.markup, []);
  assert.deepEqual(
    [...new Set(view.created.map((el) => el.localName))].sort(),
    ["b", "div", "input", "label", "small", "span"],
  );
  assert.equal(row.on.box.attributes["aria-label"], "On · " + attack);
});

test("repaints keep the list until the servers or the task state change", async () => {
  const view = loadView(async () => ({}));
  await tick();
  const servers = () => [server("files", "ready", { tools: 2 })];
  view.paint({ active: false, mcp: mcp(servers()) });
  const [first] = view.rows();
  // Voice and step events repaint all the time with the same servers.
  view.paint({ active: false, kind: "step", text: "", mcp: mcp(servers()) });
  assert.equal(view.rows()[0].row, first.row);
  // A task starts: every switch and Reload wait for it.
  view.paint({ active: true, mcp: mcp(servers()) });
  const [busy] = view.rows();
  assert.notEqual(busy.row, first.row);
  assert.equal(busy.on.box.disabled, true);
  assert.equal(busy.trust.box.disabled, true);
  assert.equal(view.get("mcpReload").disabled, true);
  view.paint({ active: false, mcp: mcp(servers()) });
  assert.equal(view.get("mcpReload").disabled, false);
  view.paint({
    active: false,
    mcp: mcp([server("files", "ready", { tools: 3 })]),
  });
  assert.equal(view.rows()[0].pill, "On · 3 tools");
});

test("a switch asks main and falls back to the saved value", async () => {
  let answer;
  const view = loadView(async (op) => (op === "mcp" ? answer() : {}));
  await tick();
  const idle = server("idle", "off");
  view.paint({ active: false, mcp: mcp([idle]) });
  // Refused: the box goes back and the reason is shown.
  answer = () => "Stop the current task first.";
  let [row] = view.rows();
  row.on.box.checked = true;
  const pending = row.on.box.onchange();
  assert.equal(row.on.box.disabled, true);
  await pending;
  assert.deepEqual(view.sent.at(-1), [
    "mcp",
    { op: "enable", name: "idle", value: true },
  ]);
  assert.equal(row.on.box.checked, false);
  assert.equal(row.on.box.disabled, false);
  assert.equal(view.get("toast").textContent, "Stop the current task first.");
  // The dialog was cancelled: main answers with the unchanged state.
  answer = () => ({ active: false, mcp: mcp([idle]) });
  row.on.box.checked = true;
  await row.on.box.onchange();
  assert.equal(view.rows()[0].row, row.row);
  assert.equal(row.on.box.checked, false);
  // The IPC call itself failed.
  answer = () => Promise.reject(Error("gone"));
  row.on.box.checked = true;
  await row.on.box.onchange();
  assert.equal(row.on.box.checked, false);
  assert.equal(
    view.get("toast").textContent,
    "Could not complete that action. Check Settings.",
  );
  // Turned on: the list shows the new state.
  const ready = server("idle", "ready", { tools: 4 });
  answer = () => ({ active: false, mcp: mcp([ready]) });
  row.on.box.checked = true;
  await row.on.box.onchange();
  [row] = view.rows();
  assert.equal(row.pill, "On · 4 tools");
  assert.equal(row.on.box.checked, true);
  // Trust, then take it back.
  answer = () => ({ active: false, mcp: mcp([{ ...ready, trusted: true }]) });
  row.trust.box.checked = true;
  await row.trust.box.onchange();
  assert.deepEqual(view.sent.at(-1), [
    "mcp",
    { op: "trust", name: "idle", value: true },
  ]);
  [row] = view.rows();
  assert.equal(row.trust.box.checked, true);
  answer = () => ({ active: false, mcp: mcp([ready]) });
  row.trust.box.checked = false;
  await row.trust.box.onchange();
  assert.deepEqual(view.sent.at(-1), [
    "mcp",
    { op: "trust", name: "idle", value: false },
  ]);
  assert.equal(view.rows()[0].trust.box.checked, false);
});

test("the buttons open the file, show it and reload, one press at a time", async () => {
  let release;
  const view = loadView((op, data) =>
    op === "mcp" && data.op === "reload"
      ? new Promise((resolve) => (release = resolve))
      : Promise.resolve({}),
  );
  await tick();
  view.paint({ active: false, mcp: mcp([]) });
  await view.get("mcpOpen").onclick();
  await view.get("mcpFolder").onclick();
  const reloading = view.get("mcpReload").onclick();
  assert.equal(view.get("mcpReload").disabled, true);
  // A server reports progress while the reload is still running.
  view.paint({ active: false, mcp: mcp([server("files", "starting")]) });
  assert.equal(view.get("mcpReload").disabled, true);
  release({ active: false, mcp: mcp([server("files", "starting")]) });
  await reloading;
  assert.equal(view.get("mcpReload").disabled, false);
  assert.equal(view.get("mcpOpen").disabled, false);
  assert.deepEqual(
    view.sent.filter(([op]) => op === "mcp"),
    [
      ["mcp", { op: "open" }],
      ["mcp", { op: "folder" }],
      ["mcp", { op: "reload" }],
    ],
  );
  assert.equal(view.rows()[0].pill, "Starting");
});

test("the folder, variables and headers sit under the command, as text", async () => {
  const view = loadView(async () => ({}));
  await tick();
  const details = [
    "Folder: C:\\work\\tools",
    "Environment: API_TOKEN, NODE_OPTIONS=--require C:\\x.js",
    "Fills in: GITHUB_TOKEN",
  ];
  view.paint({
    active: false,
    mcp: mcp([
      server("files", "error", {
        details: [...details, 5, null, { text: "x" }],
        error: "files stopped.",
      }),
      server("remote", "ready", {
        transport: "http",
        display: "https://${HOST}/mcp",
        details: ["Headers: Authorization", "Connects to: https://example.com"],
      }),
      server("plain", "off", { details: "Folder: C:\\nope" }),
      server("html", "off", { details: ["<img src=x onerror=alert(1)>"] }),
    ]),
  });
  const byName = Object.fromEntries(view.rows().map((r) => [r.name, r]));
  // Each detail on its own line, between the command and the error.
  assert.deepEqual(byName.files.notes, [
    "node files.js",
    ...details,
    "files stopped.",
  ]);
  assert.deepEqual(byName.remote.notes, [
    "https://${HOST}/mcp",
    "Headers: Authorization",
    "Connects to: https://example.com",
  ]);
  // Not a list: nothing extra is drawn.
  assert.deepEqual(byName.plain.notes, ["node plain.js"]);
  assert.deepEqual(byName.html.notes, [
    "node html.js",
    "<img src=x onerror=alert(1)>",
  ]);
  assert.deepEqual(view.markup, []);
});

test("saved trust stays visible while a server restarts and can be taken back", async () => {
  let answer;
  const view = loadView(async (op) => (op === "mcp" ? answer() : {}));
  await tick();
  const crashed = server("crashed", "error", {
    savedTrust: true,
    error: "crashed stopped unexpectedly (exit code 1).",
  });
  view.paint({
    active: false,
    mcp: mcp([
      crashed,
      server("slow", "starting", { savedTrust: true }),
      server("plain", "error", { error: "plain stopped." }),
      server("ready", "ready", { tools: 1, trusted: true, savedTrust: true }),
      // A ready server whose tools changed shows its real trust, so one
      // click trusts the new list.
      server("rug", "ready", {
        tools: 2,
        toolsChanged: true,
        savedTrust: true,
      }),
    ]),
  });
  const note = "Trusted · applies again once it's ready";
  let rows = view.rows();
  assert.deepEqual(
    rows.map((r) => [
      r.name,
      r.trust.box.checked,
      r.trust.box.disabled,
      r.notes.includes(note),
    ]),
    [
      ["crashed", true, false, true],
      ["slow", true, false, true],
      ["plain", false, true, false],
      ["ready", true, false, false],
      ["rug", false, false, false],
    ],
  );
  assert.deepEqual(rows[0].notes, [
    "node crashed.js",
    "crashed stopped unexpectedly (exit code 1).",
    note,
  ]);
  // Taking it back works before the server is ready again.
  answer = () => ({
    active: false,
    mcp: mcp([{ ...crashed, savedTrust: false }]),
  });
  rows[0].trust.box.checked = false;
  await rows[0].trust.box.onchange();
  assert.deepEqual(view.sent.at(-1), [
    "mcp",
    { op: "trust", name: "crashed", value: false },
  ]);
  rows = view.rows();
  assert.equal(rows[0].trust.box.checked, false);
  assert.equal(rows[0].trust.box.disabled, true);
  assert.equal(rows[0].notes.includes(note), false);
  // A refusal keeps the saved trust on screen.
  view.paint({ active: false, mcp: mcp([crashed]) });
  answer = () => "Stop the current task first.";
  rows = view.rows();
  rows[0].trust.box.checked = false;
  await rows[0].trust.box.onchange();
  assert.equal(rows[0].trust.box.checked, true);
  assert.equal(rows[0].trust.box.disabled, false);
  // A running task locks it like every other switch.
  view.paint({ active: true, mcp: mcp([crashed]) });
  assert.equal(view.rows()[0].trust.box.disabled, true);
});

test("a switch never reads back an invalid entry that shares a name", async () => {
  const view = loadView(async (op) =>
    op === "mcp" ? "Stop the current task first." : {},
  );
  await tick();
  // The invalid entry comes first, as mcp.json lists it.
  view.paint({
    active: false,
    mcp: mcp([
      server("files", "invalid", { error: "Unknown type." }),
      server("files", "ready", { tools: 1, trusted: true }),
    ]),
  });
  const [, valid] = view.rows();
  for (const toggle of [valid.on, valid.trust]) {
    toggle.box.checked = false;
    await toggle.box.onchange();
    // Main refused: the box shows the valid server's saved value again.
    assert.equal(toggle.box.checked, true);
  }
  assert.deepEqual(
    view.sent.filter(([op]) => op === "mcp").map(([, data]) => data),
    [
      { op: "enable", name: "files", value: false },
      { op: "trust", name: "files", value: false },
    ],
  );
});

// The MCP part of a document, up to the next heading of the same level.
function mcpDocs(file) {
  const text = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const [, level] = text.match(/^(#+) Tools from MCP servers$/m) || [];
  assert.ok(level, file);
  const start = text.indexOf(level + " Tools from MCP servers");
  const rest = text.slice(start + level.length + 1);
  const end = rest.search(new RegExp("^#{1," + level.length + "} ", "m"));
  return (end < 0 ? rest : rest.slice(0, end)).replace(/\s+/g, " ");
}

test("the docs promise only what the code does", () => {
  const docs = Object.fromEntries(
    ["README.md", "SECURITY.md", "docs/guide.md"].map((f) => [f, mcpDocs(f)]),
  );
  for (const [file, text] of Object.entries(docs)) {
    // The dialog shows more than the command, long arguments are refused
    // rather than cut, and trust follows the Approvals level.
    assert.doesNotMatch(
      text,
      /exact (command|arguments)|no question before each call|asks before every tool call unless|out of its errors, logs and the dashboard/,
      file,
    );
    assert.match(text, /environment variables and headers/, file);
    assert.match(
      text,
      /`NODE_OPTIONS`, `PATH` or `npm_config_registry`/,
      file,
    );
    assert.match(text, /which `\$\{NAME\}`/, file);
    assert.match(
      text,
      /Trust ends when the server turns off .* or when its list of tools changes/,
      file,
    );
    assert.match(text, /`npx -y`.*pin a version/, file);
    assert.match(text, /\*\*Approvals\*\* level/, file);
  }
  for (const file of ["SECURITY.md", "docs/guide.md"]) {
    const text = docs[file];
    assert.match(text, /over 4000 characters\) are refused before Open Dive asks/);
    assert.match(
      text,
      /\*\*Only when it matters\*\* asks unless the server marks the tool as read-only and the AI says the call changes nothing/,
    );
    assert.match(
      text,
      /\*\*Every click and keystroke\*\* (always asks|asks before every call)/,
    );
    assert.match(text, /\*\*Reload\*\* or when the server restarts/);
    assert.match(text, /`OPENAI_API_KEY`.*can't be filled in/);
    assert.match(
      text,
      /MCP servers set up in Codex itself don't go through Open Dive's approvals/,
    );
    assert.match(text, /args or address as written/);
    assert.match(text, /Changing only a secret's value/);
  }
  assert.match(docs["docs/guide.md"], /quit and restart Open Dive/);
  assert.match(
    docs["docs/guide.md"],
    /waits up to 5 seconds for servers to stop/,
  );
  assert.match(docs["SECURITY.md"], /except values shorter than 6 characters/);
});
