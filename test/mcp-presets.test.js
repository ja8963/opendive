const test = require("node:test");
const assert = require("node:assert/strict");
const EventEmitter = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { McpManager } = require("../app/mcp");
const { presets, preset } = require("../app/mcp-presets");
const { parse } = require("../app/mcp-config");

const places = {
  documents: path.join(os.homedir(), "Documents"),
  userData: path.join(os.tmpdir(), "open-dive-test-data"),
};

function setup(t, initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-presets-"));
  const file = path.join(dir, "mcp.json");
  if (initial !== undefined) fs.writeFileSync(file, initial);
  let state = {};
  const tools = [
    { name: "read_file", description: "Read a file. ".repeat(40) },
    { name: "list_directory", title: "List" },
  ];
  const manager = new McpManager({
    file,
    load: () => state,
    save: (next) => {
      state = next;
    },
    createClient: () =>
      Object.assign(new EventEmitter(), {
        async connect() {},
        async listTools() {
          return tools;
        },
        async close() {},
      }),
  });
  t.after(async () => {
    await manager.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { manager, file };
}

test("every preset is pinned, needs no shell and parses as a valid entry", () => {
  assert.deepEqual(
    presets.map((p) => p.id),
    ["files", "memory", "browser"],
  );
  for (const p of presets) {
    const entry = p.entry(places);
    assert.equal(entry.command, "npx");
    const pkg = entry.args.find((a) => a.startsWith("@"));
    assert.match(pkg, /@\d+\.\d+\.\d+$/, p.id + " pins a version");
    const { servers } = parse(
      JSON.stringify({ mcpServers: { [p.id]: entry } }),
    );
    assert.equal(servers[0].error, null, p.id);
  }
  assert.equal(preset("files").entry(places).args.at(-1), places.documents);
  assert.equal(
    preset("memory").entry(places).env.MEMORY_FILE_PATH,
    path.join(places.userData, "mcp-memory.jsonl"),
  );
  assert(preset("browser").entry(places).args.includes("--isolated"));
  assert.equal(preset("nope"), null);
});

test("adding a preset writes it to mcp.json switched off", async (t) => {
  const { manager, file } = setup(
    t,
    JSON.stringify({
      mcpServers: { mine: { command: "node", args: ["x.js"] } },
    }),
  );
  await manager.reload();
  assert.equal(await manager.addPreset("files", places), "files");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(saved.mcpServers), ["mine", "files"]);
  assert.deepEqual(saved.mcpServers.files, preset("files").entry(places));
  const row = manager.snapshot().servers.find((s) => s.name === "files");
  assert.equal(row.status, "off");
  assert.equal(row.enabled, false);
  assert(!fs.existsSync(file + ".tmp"));
});

test("the same preset isn't added twice, and a taken name gets a number", async (t) => {
  const { manager, file } = setup(
    t,
    JSON.stringify({
      mcpServers: { memory: { command: "node", args: ["m.js"] } },
    }),
  );
  assert.equal(await manager.addPreset("memory", places), "memory-2");
  await assert.rejects(
    manager.addPreset("memory", places),
    /Memory is already in mcp.json/,
  );
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(saved.mcpServers), ["memory", "memory-2"]);
});

test("a missing file is created; a broken one is left alone", async (t) => {
  const fresh = setup(t);
  assert.equal(await fresh.manager.addPreset("browser", places), "browser");
  assert.equal(
    JSON.parse(fs.readFileSync(fresh.file, "utf8")).mcpServers.browser.args[2],
    "--isolated",
  );
  const broken = setup(t, "{ not json");
  await assert.rejects(
    broken.manager.addPreset("files", places),
    /isn't valid JSON/,
  );
  assert.equal(fs.readFileSync(broken.file, "utf8"), "{ not json");
  await assert.rejects(
    broken.manager.addPreset("nope", places),
    /Unknown preset/,
  );
});

test("the snapshot lists the presets and each ready server's tools", async (t) => {
  const { manager } = setup(t);
  await manager.addPreset("files", places);
  await manager.setEnabled("files", true);
  const snap = manager.snapshot();
  assert.deepEqual(
    snap.presets.map((p) => p.id),
    ["files", "memory", "browser"],
  );
  assert(snap.presets.every((p) => p.label && p.about && !p.entry));
  const row = snap.servers.find((s) => s.name === "files");
  assert.equal(row.toolList.length, 2);
  assert.equal(row.toolList[0].name, "read_file");
  assert(row.toolList[0].about.length <= 160);
  assert.equal(row.toolList[1].about, "List");
});

test("the dashboard only forwards a preset id", () => {
  const dashboard = fs.readFileSync(path.join(__dirname, "../app/dashboard.js"), "utf8");
  assert.match(
    dashboard,
    /op === "add" &&\s*typeof value === "string" &&\s*\/\^\[a-z\]\{1,20\}\$\/\.test\(value\)/,
  );
  const html = fs.readFileSync(
    path.join(__dirname, "../app/dashboard.html"),
    "utf8",
  );
  assert.match(html, /<select id="mcpPreset"/);
  assert.match(html, /<button id="mcpAdd">Add server<\/button>/);
});

test("a preset added again starts off and untrusted", async (t) => {
  const { manager, file } = setup(t);
  await manager.addPreset("memory", places);
  await manager.setEnabled("memory", true);
  await manager.setTrusted("memory", true);
  assert.equal(manager.server("memory").trusted, true);
  // The person deletes it from mcp.json by hand, then adds it again.
  fs.writeFileSync(file, JSON.stringify({ mcpServers: {} }));
  await manager.reload();
  await manager.addPreset("memory", places);
  const row = manager.snapshot().servers.find((s) => s.name === "memory");
  assert.equal(row.enabled, false);
  assert.equal(row.status, "off");
  assert.equal(row.savedTrust, false);
});

test("a preset isn't added past the 20 servers Open Dive uses", async (t) => {
  const servers = Object.fromEntries(
    Array.from({ length: 20 }, (_, i) => ["s" + i, { command: "x" }]),
  );
  const { manager, file } = setup(t, JSON.stringify({ mcpServers: servers }));
  await assert.rejects(
    manager.addPreset("files", places),
    /already has 20 servers/,
  );
  assert.equal(
    Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers).length,
    20,
  );
});
