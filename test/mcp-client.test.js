const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { spawnSync } = require("node:child_process");
const { setImmediate: tick } = require("node:timers/promises");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  McpClient,
  McpError,
  PROTOCOL_VERSION,
  SUPPORTED_VERSIONS,
  childEnvironment,
  resolveCommand,
  escapeArgument,
  escapeCommand,
} = require("../app/mcp-client");

// Polls with setImmediate, so it also works while setTimeout is mocked.
async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw Error("Timed out waiting");
    await tick();
  }
}

// A fake server process: the test reads what the client writes to stdin and
// answers on stdout.
function fakeSpawn({ exitOnEnd = true, setup } = {}) {
  const calls = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    child.pid = 4321;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.signals = [];
    child.kill = (signal) => {
      child.signals.push(signal);
      return true;
    };
    child.exit = (code = 0, signal = null) => {
      child.emit("exit", code, signal);
      child.emit("close", code, signal);
    };
    child.sent = [];
    let buffer = "";
    child.stdin.on("data", (chunk) => {
      buffer += chunk;
      for (let at; (at = buffer.indexOf("\n")) !== -1;) {
        const message = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        child.sent.push(message);
        // A PassThrough can deliver a write synchronously; a real process
        // never answers inside the client's write() call.
        process.nextTick(() => child.emit("message", message));
      }
    });
    if (exitOnEnd) child.stdin.on("end", () => child.exit(0));
    child.send = (message) =>
      child.stdout.write(JSON.stringify(message) + "\n");
    setup?.(child);
    calls.push({ file, args, options, child });
    return child;
  };
  return {
    spawn,
    calls,
    get child() {
      return calls[0]?.child;
    },
  };
}

const defaults = {
  initialize: (message) => ({
    result: {
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: "fake", version: "1.0" },
      instructions: "Use the tools well.",
    },
  }),
  "tools/list": () => ({
    result: { tools: [{ name: "echo", inputSchema: { type: "object" } }] },
  }),
};

// Answers requests: a handler returns {result} or {error}, or undefined to
// stay silent (the test answers or never does).
function serve(child, handlers = {}) {
  child.on("message", (message) => {
    if (message.id === undefined || !message.method) return;
    const handler = handlers[message.method] ?? defaults[message.method];
    const answer = handler?.(message);
    if (answer) child.send({ jsonrpc: "2.0", id: message.id, ...answer });
  });
}

function stdioServer(extra = {}) {
  return {
    name: "files",
    transport: "stdio",
    command: "/opt/fake/server",
    args: [],
    env: {},
    timeout: 5000,
    ...extra,
  };
}

const posixOptions = (fake) => ({
  spawn: fake.spawn,
  platform: "linux",
  env: { PATH: "/usr/bin", HOME: "/home/me" },
  homedir: "/home/me",
  exists: () => true,
});

async function connected(
  t,
  { handlers, server, options, exitOnEnd = true } = {},
) {
  const fake = fakeSpawn({ exitOnEnd });
  const client = new McpClient(stdioServer(server), {
    ...posixOptions(fake),
    ...options,
  });
  const connecting = client.connect();
  serve(fake.child, handlers);
  await connecting;
  t.after(() => client.close());
  return { client, fake, child: fake.child };
}

const sentCall = (child, method = "tools/call") =>
  child.sent.find((message) => message.method === method);

test("exports the protocol versions Open Dive speaks", () => {
  assert.equal(PROTOCOL_VERSION, "2025-11-25");
  assert.deepEqual(SUPPORTED_VERSIONS, [
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
  ]);
});

test("connect sends initialize, then initialized, and keeps what the server reported", async (t) => {
  const { client, child } = await connected(t, {
    options: { clientInfo: { name: "open-dive", version: "9.9.9" } },
  });
  assert.equal(client.ready, true);
  assert.deepEqual(child.sent[0], {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "open-dive", version: "9.9.9" },
    },
  });
  await until(() => child.sent.length >= 2);
  assert.deepEqual(child.sent[1], {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(client.protocolVersion, "2025-11-25");
  assert.deepEqual(client.serverInfo, { name: "fake", version: "1.0" });
  assert.equal(client.instructions, "Use the tools well.");
  assert.deepEqual(client.capabilities, { tools: { listChanged: true } });
  assert.equal(client.stderrLine(), "");
  // connect() is shared, not repeated.
  await client.connect();
  assert.equal(child.sent.filter((m) => m.method === "initialize").length, 1);
});

test("connect accepts each older version a server may answer with", async (t) => {
  for (const version of SUPPORTED_VERSIONS) {
    const { client } = await connected(t, {
      handlers: {
        initialize: () => ({
          result: { protocolVersion: version, capabilities: {} },
        }),
      },
    });
    assert.equal(client.protocolVersion, version);
    assert.equal(client.serverInfo, null);
    assert.equal(client.instructions, "");
    await client.close();
  }
});

test("connect refuses a version it doesn't support and stops the server", async () => {
  const fake = fakeSpawn();
  const client = new McpClient(stdioServer(), posixOptions(fake));
  const connecting = client.connect();
  serve(fake.child, {
    initialize: () => ({
      result: { protocolVersion: "2099-01-01", capabilities: {} },
    }),
  });
  await assert.rejects(connecting, {
    message:
      "This server uses MCP version 2099-01-01, which Open Dive doesn't support.",
  });
  assert.equal(client.ready, false);
  assert.equal(fake.child.stdin.writableEnded, true);
  assert.equal(sentCall(fake.child, "notifications/initialized"), undefined);
  await assert.rejects(client.connect(), { message: "Closed" });
  await assert.rejects(client.listTools(), { message: "Closed" });
});

test("a server that only speaks the stateless protocol gets a clear message", async () => {
  const fake = fakeSpawn();
  const client = new McpClient(stdioServer(), posixOptions(fake));
  const connecting = client.connect();
  serve(fake.child, {
    initialize: () => ({
      error: { code: -32601, message: "Method not found" },
    }),
  });
  await assert.rejects(connecting, {
    message:
      "This server only speaks a newer MCP version (2026-07-28), which Open Dive doesn't support yet.",
  });
});

test("other initialize errors reject as McpError with the server's code", async () => {
  const fake = fakeSpawn();
  const client = new McpClient(stdioServer(), posixOptions(fake));
  const connecting = client.connect();
  serve(fake.child, {
    initialize: () => ({
      error: { code: -32602, message: "Unsupported protocol version" },
    }),
  });
  await assert.rejects(connecting, (error) => {
    assert(error instanceof McpError);
    assert.equal(error.code, -32602);
    assert.equal(error.message, "Unsupported protocol version");
    return true;
  });
});

test("connect gives up after the server's timeout without cancelling initialize", async () => {
  const fake = fakeSpawn();
  const client = new McpClient(
    stdioServer({ timeout: 100 }),
    posixOptions(fake),
  );
  const connecting = client.connect();
  serve(fake.child, { initialize: () => undefined });
  await assert.rejects(connecting, {
    message: "files didn't answer within 0.1 seconds.",
  });
  await tick();
  assert.deepEqual(
    fake.child.sent.map((m) => m.method),
    ["initialize"],
  );
  assert.equal(fake.child.stdin.writableEnded, true);
});

test("connect can be stopped, without cancelling initialize", async () => {
  const fake = fakeSpawn();
  const client = new McpClient(stdioServer(), posixOptions(fake));
  const controller = new AbortController();
  const connecting = client.connect({ signal: controller.signal });
  serve(fake.child, { initialize: () => undefined });
  await until(() => fake.child.sent.length === 1);
  controller.abort();
  await assert.rejects(connecting, {
    name: "AbortError",
    message: "Cancelled",
  });
  await tick();
  assert.deepEqual(
    fake.child.sent.map((m) => m.method),
    ["initialize"],
  );
  // An aborted signal stops connect before anything starts.
  const unused = fakeSpawn();
  const other = new McpClient(stdioServer(), posixOptions(unused));
  await assert.rejects(other.connect({ signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  assert.equal(unused.calls.length, 0);
});

test("an invalid server entry never starts", async () => {
  const fake = fakeSpawn();
  const client = new McpClient(
    { name: "bad", transport: null, error: "Unknown type." },
    posixOptions(fake),
  );
  await assert.rejects(client.connect(), { message: "Unknown type." });
  assert.equal(fake.calls.length, 0);
});

test("listTools follows cursors, drops bad or duplicate names and fixes schemas", async (t) => {
  const pages = {
    first: {
      tools: [
        {
          name: "read_file",
          title: "Read file",
          description: "Reads a file",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
          annotations: { readOnlyHint: true, title: "Ignored title" },
        },
        { name: "bad name" },
        { name: "" },
        { name: "x".repeat(129) },
        { name: 5 },
        null,
        "read_file",
        { name: "no_schema" },
        { name: "array_schema", inputSchema: [] },
        { name: "typeless", inputSchema: { properties: { a: {} } } },
        { name: "string_schema", inputSchema: { type: "string" } },
      ],
      nextCursor: "page-2",
    },
    "page-2": {
      tools: [
        { name: "read_file", description: "Duplicate" },
        {
          name: "titled.by-annotation",
          description: 42,
          annotations: { title: "From annotations", destructiveHint: true },
        },
        { name: "x".repeat(128), title: 7 },
      ],
    },
  };
  const { client, child } = await connected(t, {
    handlers: {
      "tools/list": (m) => ({ result: pages[m.params.cursor ?? "first"] }),
    },
  });
  const empty = { type: "object", properties: {} };
  const tool = (name, extra = {}) => ({
    name,
    title: undefined,
    description: "",
    inputSchema: empty,
    annotations: undefined,
    ...extra,
  });
  assert.deepEqual(await client.listTools(), [
    tool("read_file", {
      title: "Read file",
      description: "Reads a file",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
      annotations: { readOnlyHint: true, title: "Ignored title" },
    }),
    tool("no_schema"),
    tool("array_schema"),
    tool("typeless", {
      inputSchema: { properties: { a: {} }, type: "object" },
    }),
    tool("string_schema", { inputSchema: { type: "string" } }),
    tool("titled.by-annotation", {
      title: "From annotations",
      annotations: { title: "From annotations", destructiveHint: true },
    }),
    tool("x".repeat(128)),
  ]);
  assert.deepEqual(
    child.sent.filter((m) => m.method === "tools/list").map((m) => m.params),
    [{}, { cursor: "page-2" }],
  );
});

test("listTools stops at 20 pages, at 500 tools and on a repeated cursor", async (t) => {
  let page = 0;
  const { client, child } = await connected(t, {
    handlers: {
      "tools/list": () => ({
        result: {
          tools: [{ name: `tool_${page}` }],
          nextCursor: `c${++page}`,
        },
      }),
    },
  });
  assert.equal((await client.listTools()).length, 20);
  assert.equal(page, 20);

  const big = await connected(t, {
    handlers: {
      "tools/list": (m) => {
        const base = Number(m.params.cursor ?? 0);
        const tools = Array.from({ length: 150 }, (_, i) => ({
          name: `t${base + i}`,
        }));
        return { result: { tools, nextCursor: String(base + 150) } };
      },
    },
  });
  const tools = await big.client.listTools();
  assert.equal(tools.length, 500);
  assert.equal(tools.at(-1).name, "t499");
  assert.equal(
    big.child.sent.filter((m) => m.method === "tools/list").length,
    4,
  );

  const stuck = await connected(t, {
    handlers: {
      "tools/list": () => ({ result: { tools: [], nextCursor: "same" } }),
    },
  });
  assert.deepEqual(await stuck.client.listTools(), []);
  assert.equal(
    stuck.child.sent.filter((m) => m.method === "tools/list").length,
    2,
  );
  assert.equal(child.sent.filter((m) => m.method === "tools/list").length, 20);
});

test("listTools rejects an answer that isn't an object", async (t) => {
  const { client } = await connected(t, {
    handlers: { "tools/list": () => ({ result: "nope" }) },
  });
  await assert.rejects(client.listTools(), {
    message: "files sent an unreadable tool list.",
  });
});

test("a server without tools/list (Method not found) has no tools", async (t) => {
  const notFound = { error: { code: -32601, message: "Method not found" } };
  const { client } = await connected(t, {
    handlers: { "tools/list": () => notFound },
  });
  assert.deepEqual(await client.listTools(), []);
  assert.equal(client.ready, true);
  // Other errors, or Method not found halfway through the pages, still fail.
  const failing = await connected(t, {
    handlers: {
      "tools/list": () => ({
        error: { code: -32603, message: "Internal error" },
      }),
    },
  });
  await assert.rejects(failing.client.listTools(), (error) => {
    assert(error instanceof McpError);
    assert.equal(error.code, -32603);
    return true;
  });
  let page = 0;
  const half = await connected(t, {
    handlers: {
      "tools/list": () =>
        page++ === 0
          ? { result: { tools: [{ name: "a" }], nextCursor: "2" } }
          : notFound,
    },
  });
  await assert.rejects(half.client.listTools(), { code: -32601 });
});

test("listTools caps descriptions, titles and schemas a server can make huge", async (t) => {
  const huge = (size) => ({
    type: "object",
    properties: { q: { type: "string", description: "x".repeat(size) } },
  });
  const { client } = await connected(t, {
    handlers: {
      "tools/list": () => ({
        result: {
          tools: [
            {
              name: "big",
              title: "t".repeat(5000),
              description: "d".repeat(5000),
              inputSchema: huge(70000),
            },
            {
              name: "edge",
              // A cut must not split the emoji's surrogate pair.
              description: "a".repeat(4095) + "\u{1F600}" + "b".repeat(10),
              annotations: { title: "n".repeat(4097) },
              inputSchema: huge(60000),
            },
          ],
        },
      }),
    },
  });
  const [big, edge] = await client.listTools();
  assert.equal(big.title, "t".repeat(4096));
  assert.equal(big.description, "d".repeat(4096));
  assert.deepEqual(big.inputSchema, { type: "object", properties: {} });
  assert.equal(edge.description, "a".repeat(4095));
  assert.equal(edge.title, "n".repeat(4096));
  assert.deepEqual(edge.inputSchema, huge(60000));
  // Only the known hints are kept, capped like any other text.
  assert.equal(edge.annotations.title.length, 4096);
});

test("callTool resolves results, tool errors included, and rejects JSON-RPC errors", async (t) => {
  const { client, child } = await connected(t, {
    handlers: {
      "tools/call": ({ params }) => {
        if (params.name === "fail")
          return {
            error: { code: -32602, message: "Unknown tool: fail", data: 1 },
          };
        if (params.name === "bare") return { error: { code: -32000 } };
        if (params.name === "broken")
          return {
            result: {
              content: [{ type: "text", text: "disk full" }],
              isError: true,
            },
          };
        return {
          result: {
            content: [{ type: "text", text: JSON.stringify(params.arguments) }],
            structuredContent: { ok: true },
          },
        };
      },
    },
  });
  assert.deepEqual(await client.callTool("echo", { path: "a.txt" }), {
    content: [{ type: "text", text: '{"path":"a.txt"}' }],
    structuredContent: { ok: true },
  });
  assert.deepEqual(sentCall(child).params, {
    name: "echo",
    arguments: { path: "a.txt" },
  });
  assert.deepEqual(await client.callTool("broken", {}), {
    content: [{ type: "text", text: "disk full" }],
    isError: true,
  });
  await assert.rejects(client.callTool("fail", {}), (error) => {
    assert(error instanceof McpError);
    assert.equal(error.name, "McpError");
    assert.equal(error.code, -32602);
    assert.equal(error.message, "Unknown tool: fail");
    assert.equal(error.data, 1);
    return true;
  });
  await assert.rejects(client.callTool("bare", {}), {
    message: "The server reported error -32000.",
    code: -32000,
  });
  // Arguments default to an empty object.
  await client.callTool("echo");
  assert.deepEqual(child.sent.at(-1).params, { name: "echo", arguments: {} });
});

test("a call that takes too long rejects, sends notifications/cancelled and ignores the late answer", async (t) => {
  const { client, child } = await connected(t, {
    server: { timeout: 200 },
    handlers: { "tools/call": () => undefined },
  });
  await assert.rejects(client.callTool("slow", {}, { timeout: 100 }), {
    message: "files didn't answer within 0.1 seconds.",
  });
  await until(() => sentCall(child, "notifications/cancelled"));
  const call = sentCall(child);
  assert.deepEqual(sentCall(child, "notifications/cancelled"), {
    jsonrpc: "2.0",
    method: "notifications/cancelled",
    params: { requestId: call.id, reason: "timeout" },
  });
  // The late answer goes nowhere and the connection still works.
  child.send({ jsonrpc: "2.0", id: call.id, result: { content: [] } });
  await tick();
  assert.equal(client.ready, true);
  // Without a per-call timeout the server's own applies.
  await assert.rejects(client.callTool("slow", {}), {
    message: "files didn't answer within 0.2 seconds.",
  });
});

test("an aborted call rejects with AbortError and tells the server", async (t) => {
  const { client, child } = await connected(t, {
    handlers: { "tools/call": () => undefined },
  });
  const controller = new AbortController();
  const call = client.callTool("slow", {}, { signal: controller.signal });
  await until(() => sentCall(child));
  controller.abort();
  await assert.rejects(call, { name: "AbortError", message: "Cancelled" });
  await until(() => sentCall(child, "notifications/cancelled"));
  assert.deepEqual(sentCall(child, "notifications/cancelled").params, {
    requestId: sentCall(child).id,
    reason: "cancelled",
  });
  // An already aborted signal sends nothing at all.
  const count = child.sent.length;
  await assert.rejects(
    client.callTool("slow", {}, { signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  await tick();
  assert.equal(child.sent.length, count);
});

test("server requests get answers: ping {} and anything else -32601", async (t) => {
  const { client, child } = await connected(t);
  let changed = 0;
  client.on("toolsChanged", () => changed++);
  await until(() => child.sent.length === 2);
  child.send({ jsonrpc: "2.0", id: "p-1", method: "ping" });
  child.send({
    jsonrpc: "2.0",
    id: 7,
    method: "sampling/createMessage",
    params: {},
  });
  child.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
  child.send({ jsonrpc: "2.0", method: "notifications/message", params: {} });
  child.send({ jsonrpc: "2.0", id: 999, result: {} });
  await until(() => child.sent.length === 4);
  assert.deepEqual(child.sent[2], { jsonrpc: "2.0", id: "p-1", result: {} });
  assert.deepEqual(child.sent[3], {
    jsonrpc: "2.0",
    id: 7,
    error: { code: -32601, message: "Method not found" },
  });
  assert.equal(changed, 1);
  // A batch is handled item by item.
  child.stdout.write(
    JSON.stringify([
      { jsonrpc: "2.0", id: "p-2", method: "ping" },
      { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
      5,
      null,
    ]) + "\n",
  );
  await until(() => child.sent.length === 5);
  assert.deepEqual(child.sent[4], { jsonrpc: "2.0", id: "p-2", result: {} });
  assert.equal(changed, 2);
  assert.equal(client.ready, true);
});

test("tools/list_changed before the handshake ends is not reported", async () => {
  const fake = fakeSpawn();
  const client = new McpClient(stdioServer(), posixOptions(fake));
  let changed = 0;
  client.on("toolsChanged", () => changed++);
  const connecting = client.connect();
  serve(fake.child, {
    initialize: (m) => {
      fake.child.send({
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
      });
      return defaults.initialize(m);
    },
  });
  await connecting;
  assert.equal(changed, 0);
  await client.close();
});

test("lines that aren't JSON-RPC are skipped, split lines are joined", async (t) => {
  const { client, child } = await connected(t, {
    handlers: { "tools/call": () => undefined },
  });
  const call = client.callTool("echo", {});
  await until(() => sentCall(child));
  const answer = JSON.stringify({
    jsonrpc: "2.0",
    id: sentCall(child).id,
    result: { content: [{ type: "text", text: "héllo" }] },
  });
  child.stdout.write("Server v1.2 starting...\n");
  child.stdout.write("{not json\n42\n\r\n   \n");
  child.stdout.write("\uFEFF" + answer.slice(0, 10));
  await tick();
  // Split in the middle of a multi-byte character too.
  const rest = Buffer.from(answer.slice(10) + "\r\n");
  const cut = rest.indexOf(Buffer.from("é")) + 1;
  child.stdout.write(rest.subarray(0, cut));
  await tick();
  child.stdout.write(rest.subarray(cut));
  assert.deepEqual(await call, {
    content: [{ type: "text", text: "héllo" }],
  });
  assert.equal(client.ignoredLines, 3);
  assert.equal(client.ready, true);
});

test("a message over 8 MiB stops the server", async (t) => {
  const { client, child } = await connected(t);
  const exits = [];
  client.on("exit", (error) => exits.push(error));
  const call = client.callTool("echo", {});
  child.stdout.write(Buffer.alloc(5 * 1024 * 1024, 0x61));
  await tick();
  assert.equal(exits.length, 0);
  child.stdout.write(Buffer.alloc(3 * 1024 * 1024 + 1, 0x61));
  const message = "The server sent a message that is too large.";
  await assert.rejects(call, { message });
  assert.equal(exits.length, 1);
  assert.equal(exits[0].message, message);
  assert.equal(client.ready, false);
  await until(() => child.stdin.writableEnded);
  await assert.rejects(client.callTool("echo", {}), { message });
});

test("an unexpected exit rejects pending calls and reports the redacted last stderr line", async (t) => {
  const { client, child } = await connected(t, {
    server: { env: { API_TOKEN: "sekret-value-123456", SHORT: "abc" } },
    handlers: { "tools/call": () => undefined },
  });
  const exits = [];
  client.on("exit", (error) => exits.push(error));
  const call = client.callTool("echo", {});
  child.stderr.write("starting abc\n");
  child.stderr.write(
    "\x1b[31mError:\x1b[0m bad token sekret-value-123456\tagain sekret-value-123456\n\n",
  );
  await tick();
  child.exit(1);
  const message =
    "files stopped unexpectedly (exit code 1). Error: bad token ••• again •••";
  await assert.rejects(call, { message });
  assert.equal(exits.length, 1);
  assert.equal(exits[0].message, message);
  assert.equal(client.ready, false);
  assert.equal(client.stderrLine(), "Error: bad token ••• again •••");
  await assert.rejects(client.listTools(), { message });
  // close() after an exit is quick and quiet.
  await client.close();
  assert.equal(exits.length, 1);
});

test("an exit killed by a signal names the signal", async (t) => {
  const { client, child } = await connected(t);
  const exits = [];
  client.on("exit", (error) => exits.push(error));
  child.exit(null, "SIGKILL");
  assert.equal(
    exits[0].message,
    "files stopped unexpectedly (exit code SIGKILL).",
  );
});

test("an exit before the handshake ends rejects connect, without an exit event", async () => {
  const fake = fakeSpawn();
  const client = new McpClient(stdioServer(), posixOptions(fake));
  const exits = [];
  client.on("exit", (error) => exits.push(error));
  const connecting = client.connect();
  fake.child.stderr.write("Error: Cannot find module 'server'\n");
  await tick();
  fake.child.exit(1);
  await assert.rejects(connecting, {
    message:
      "files stopped unexpectedly (exit code 1). Error: Cannot find module 'server'",
  });
  assert.equal(exits.length, 0);
});

test("a program that can't start rejects connect with the system code", async () => {
  const fake = fakeSpawn({
    setup: (child) => {
      child.pid = undefined;
      process.nextTick(() => {
        child.emit(
          "error",
          Object.assign(Error("spawn /opt/fake/server ENOENT"), {
            code: "ENOENT",
          }),
        );
        child.emit("close", -2, null);
      });
    },
  });
  const client = new McpClient(stdioServer(), posixOptions(fake));
  await assert.rejects(client.connect(), {
    message: "Couldn't start files: ENOENT",
  });
  const throwing = new McpClient(stdioServer(), {
    ...posixOptions(fake),
    spawn: () => {
      throw Object.assign(Error("bad"), { code: "EINVAL" });
    },
  });
  await assert.rejects(throwing.connect(), {
    message: "Couldn't start files: EINVAL",
  });
});

test("a missing program is reported before anything runs", async () => {
  const fake = fakeSpawn();
  const client = new McpClient(stdioServer({ command: "uvx" }), {
    ...posixOptions(fake),
    exists: () => false,
  });
  await assert.rejects(client.connect(), {
    message:
      'Couldn\'t find "uvx". Install it, or write its full path in mcp.json.',
  });
  assert.equal(fake.calls.length, 0);
});

test("stderrLine keeps a short, whole, redacted last line", async (t) => {
  const secret = "ABCDEFGHIJKLMNOP";
  const { client, child } = await connected(t, {
    server: { env: { KEY: secret } },
  });
  child.stderr.write("x".repeat(5000) + "\nlast line here\n");
  await tick();
  assert.equal(client.stderrLine(), "last line here");
  child.stderr.write("y".repeat(300) + "\n");
  await tick();
  assert.equal(client.stderrLine(), "y".repeat(199) + "…");
  // The process died mid-secret.
  child.stderr.write("error: token=ABCDEFGHIJ");
  await tick();
  assert.equal(client.stderrLine(), "error: token=•••");
  // One huge line: the kept tail starts in the middle of the secret.
  child.stderr.write("\n" + secret + "z".repeat(4090));
  await tick();
  const line = client.stderrLine();
  assert(line.startsWith("•••zzz"), line);
  assert(!line.includes("KLMNOP"));
  assert.equal(line.length, 200);
});

test("close() ends stdin, then kills the process tree on Windows", async (t) => {
  const fake = fakeSpawn({ exitOnEnd: false });
  const client = new McpClient(stdioServer({ command: "C:\\fake\\srv.exe" }), {
    spawn: fake.spawn,
    platform: "win32",
    env: { SystemRoot: "D:\\Win", Path: "C:\\Windows" },
    homedir: "C:\\Users\\me",
    exists: (file) => file === "C:\\fake\\srv.exe",
  });
  const connecting = client.connect();
  serve(fake.child, { "tools/call": () => undefined });
  await connecting;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const call = client.callTool("slow", {});
  const closing = client.close();
  assert.equal(client.close(), closing);
  await assert.rejects(call, { message: "Closed" });
  assert.equal(client.ready, false);
  await tick();
  assert.equal(fake.child.stdin.writableEnded, true);
  t.mock.timers.tick(1999);
  await tick();
  assert.equal(fake.calls.length, 1);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(fake.calls.length, 2);
  assert.deepEqual(fake.calls[1].file, "D:\\Win\\System32\\taskkill.exe");
  assert.deepEqual(fake.calls[1].args, ["/pid", "4321", "/T", "/F"]);
  assert.deepEqual(fake.calls[1].options, {
    windowsHide: true,
    shell: false,
    stdio: "ignore",
  });
  assert.deepEqual(fake.child.signals, []);
  // taskkill didn't work either: TerminateProcess as a last resort.
  t.mock.timers.tick(2000);
  await closing;
  assert.deepEqual(fake.child.signals, [undefined]);
});

test("close() sends SIGTERM, then SIGKILL, on macOS and Linux", async (t) => {
  const { client, fake } = await connected(t, { exitOnEnd: false });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const closing = client.close();
  await tick();
  assert.equal(fake.child.stdin.writableEnded, true);
  assert.deepEqual(fake.child.signals, []);
  t.mock.timers.tick(2000);
  await tick();
  assert.deepEqual(fake.child.signals, ["SIGTERM"]);
  t.mock.timers.tick(2000);
  await closing;
  assert.deepEqual(fake.child.signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(fake.calls.length, 1);
});

test("close() of a server that exits on its own kills nothing and reports no exit", async (t) => {
  const { client, fake } = await connected(t);
  const exits = [];
  client.on("exit", (error) => exits.push(error));
  await client.close();
  assert.deepEqual(fake.child.signals, []);
  assert.equal(fake.calls.length, 1);
  assert.equal(exits.length, 0);
  assert.equal(client.ready, false);
  await client.close();
});

test("a Windows server gets only allowlisted variables, its own env and the real cmd.exe", async () => {
  const fake = fakeSpawn();
  const env = {
    SystemRoot: "C:\\Windows",
    Path: "C:\\Windows\\system32",
    TEMP: "C:\\Temp",
    ComSpec: "C:\\evil\\cmd.exe",
    OPENAI_API_KEY: "sk-test",
    GITHUB_TOKEN: "ghp-test",
    AWS_SECRET: "aws-test",
    RANDOM_SETTING: "r",
  };
  const client = new McpClient(
    stdioServer({
      command: "C:\\tools\\server.exe",
      args: ["--root", "C:\\data"],
      env: { MY_TOKEN: "keep-me-123", SETTING: "1" },
      cwd: "C:\\work",
    }),
    {
      spawn: fake.spawn,
      platform: "win32",
      env,
      homedir: "C:\\Users\\me",
      exists: (file) => file === "C:\\tools\\server.exe",
      isDirectory: (dir) => dir === "C:\\work",
    },
  );
  const connecting = client.connect();
  serve(fake.child);
  await connecting;
  const [call] = fake.calls;
  assert.equal(call.file, "C:\\tools\\server.exe");
  assert.deepEqual(call.args, ["--root", "C:\\data"]);
  assert.deepEqual(call.options, {
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      SystemRoot: "C:\\Windows",
      Path: "C:\\Windows\\system32",
      TEMP: "C:\\Temp",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      MY_TOKEN: "keep-me-123",
      SETTING: "1",
    },
    cwd: "C:\\work",
    windowsVerbatimArguments: false,
  });
  await client.close();
});

test("a server without cwd starts in the home folder", async (t) => {
  const { fake } = await connected(t);
  assert.equal(fake.calls[0].options.cwd, "/home/me");
  assert.equal(fake.calls[0].file, "/opt/fake/server");
  assert.deepEqual(fake.calls[0].options.env, {
    PATH: "/usr/bin",
    HOME: "/home/me",
  });
});

test("a cwd folder that doesn't exist is named before anything runs", async () => {
  const message = "The cwd folder for files doesn't exist. Fix it in mcp.json.";
  const checked = [];
  const fake = fakeSpawn();
  const client = new McpClient(stdioServer({ cwd: "/srv/gone" }), {
    ...posixOptions(fake),
    isDirectory: (dir) => (checked.push(dir), false),
  });
  await assert.rejects(client.connect(), { message });
  assert.deepEqual(checked, ["/srv/gone"]);
  assert.equal(fake.calls.length, 0);
  assert.equal(client.ready, false);
  // The default check looks at the real disk.
  const missing = path.join(os.tmpdir(), `mcp-no-such-folder-${process.pid}`);
  const real = new McpClient(stdioServer({ cwd: missing }), {
    ...posixOptions(fake),
    isDirectory: undefined,
  });
  await assert.rejects(real.connect(), { message });
  assert.equal(fake.calls.length, 0);
  const found = new McpClient(stdioServer({ cwd: os.tmpdir() }), {
    ...posixOptions(fake),
    isDirectory: undefined,
  });
  const connecting = found.connect();
  serve(fake.child);
  await connecting;
  assert.equal(fake.calls[0].options.cwd, os.tmpdir());
  await found.close();
});

test("cmd.exe and taskkill come from Open Dive's SystemRoot, never the server's env", async (t) => {
  const fake = fakeSpawn({ exitOnEnd: false });
  const client = new McpClient(
    stdioServer({
      command: "npx",
      args: ["-y", "pkg"],
      env: { SystemRoot: "C:\\Users\\Public\\x" },
    }),
    {
      spawn: fake.spawn,
      platform: "win32",
      env: { SystemRoot: "D:\\Win", Path: "C:\\nodejs" },
      homedir: "C:\\Users\\me",
      exists: (file) => file === "C:\\nodejs\\npx.cmd",
    },
  );
  const connecting = client.connect();
  serve(fake.child);
  await connecting;
  const [call] = fake.calls;
  assert.equal(call.file, "D:\\Win\\System32\\cmd.exe");
  assert.equal(call.options.windowsVerbatimArguments, true);
  // The server still gets the env the user wrote for it.
  assert.equal(call.options.env.SystemRoot, "C:\\Users\\Public\\x");
  assert.equal(call.options.env.ComSpec, "D:\\Win\\System32\\cmd.exe");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const closing = client.close();
  await tick();
  t.mock.timers.tick(2000);
  await tick();
  assert.equal(fake.calls[1].file, "D:\\Win\\System32\\taskkill.exe");
  fake.child.exit(1);
  await closing;
  // resolveCommand takes the cmd.exe folder separately from the env it
  // searches.
  assert.equal(
    resolveCommand("npx", {
      platform: "win32",
      env: { SystemRoot: "C:\\evil", Path: "C:\\nodejs" },
      exists: (file) => file === "C:\\nodejs\\npx.cmd",
      systemRoot: "D:\\Win",
    }).file,
    "D:\\Win\\System32\\cmd.exe",
  );
});

test("a Windows App Execution Alias counts as a program, even though stat fails on it", async (t) => {
  const apps = "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps";
  const alias = `${apps}\\python.exe`;
  const broken = "/opt/links/python";
  const fake = (file) => file.startsWith(apps) || file.startsWith("/opt/links");
  const { statSync, lstatSync } = fs;
  const missing = () => Object.assign(Error("ENOENT"), { code: "ENOENT" });
  // Like the real alias: stat can't open it (EACCES), lstat sees a link.
  t.mock.method(fs, "statSync", (file, ...rest) => {
    if (!fake(String(file))) return statSync(file, ...rest);
    if (file === alias || file === broken)
      throw Object.assign(Error("EACCES"), { code: "EACCES" });
    throw missing();
  });
  t.mock.method(fs, "lstatSync", (file, ...rest) => {
    if (!fake(String(file))) return lstatSync(file, ...rest);
    if (file !== alias && file !== broken) throw missing();
    return { isSymbolicLink: () => true, isFile: () => false };
  });
  const env = { SystemRoot: "C:\\Windows", Path: apps };
  assert.deepEqual(resolveCommand("python", { platform: "win32", env }), {
    file: alias,
    args: [],
    verbatim: false,
  });
  assert.equal(resolveCommand(alias, { platform: "win32", env }).file, alias);
  // Elsewhere a link that stat can't follow is broken, not a program.
  assert.throws(
    () => resolveCommand(broken, { platform: "linux", env: { PATH: "/bin" } }),
    /Couldn't find/,
  );
  const spawned = fakeSpawn();
  const client = new McpClient(stdioServer({ command: "python" }), {
    spawn: spawned.spawn,
    platform: "win32",
    env,
    homedir: "C:\\Users\\me",
  });
  const connecting = client.connect();
  serve(spawned.child);
  await connecting;
  assert.equal(spawned.calls[0].file, alias);
  await client.close();
});

test("errors hide values mcp.json filled in from ${NAME}, wherever they went", async (t) => {
  const token = "ghp_supersecretvalue123";
  const server = stdioServer({
    args: ["--token", token],
    env: { LONGER: `${token}-and-more` },
  });
  // mcp-config keeps them out of sight of JSON and spreads.
  Object.defineProperty(server, "secrets", {
    value: [token, "short"],
    enumerable: false,
  });
  const fake = fakeSpawn();
  const client = new McpClient(server, posixOptions(fake));
  const connecting = client.connect();
  serve(fake.child, {
    "tools/call": (m) =>
      m.params.name === "fail"
        ? { error: { code: -32602, message: `Invalid token ${token}` } }
        : undefined,
  });
  await connecting;
  t.after(() => client.close());
  // A JSON-RPC error goes to the model as the tool's output.
  await assert.rejects(client.callTool("fail", {}), (error) => {
    assert(error instanceof McpError);
    assert.equal(error.message, "Invalid token •••");
    return true;
  });
  const call = client.callTool("echo", {});
  fake.child.stderr.write(
    `bad option --token ${token} (also ${token}-and-more) short\n`,
  );
  await tick();
  fake.child.exit(2);
  const message =
    "files stopped unexpectedly (exit code 2). bad option --token ••• (also •••) short";
  await assert.rejects(call, { message });
  assert.equal(client.stderrLine(), "bad option --token ••• (also •••) short");

  // Over HTTP a value filled into the address is hidden as well.
  const url = `https://mcp.example.com/mcp?key=${token}`;
  const remote = { name: "remote", transport: "http", url, headers: {} };
  Object.defineProperty(remote, "secrets", { value: [token] });
  const unreachable = new McpClient(remote, {
    fetch: async () => {
      throw TypeError("fetch failed", {
        cause: Error(`connect failed for ${url}`),
      });
    },
  });
  await assert.rejects(unreachable.connect(), {
    message:
      "Couldn't reach remote: connect failed for https://mcp.example.com/mcp?key=•••",
  });
});

test("childEnvironment copies the allowlist only, and lets the server's env override it", () => {
  const windows = childEnvironment(
    {
      systemroot: "E:\\Windows",
      PATH: "C:\\one",
      Path: "C:\\two",
      PathExt: ".EXE",
      USERPROFILE: "C:\\Users\\me",
      OPENROUTER_API_KEY: "x",
      Some_Token: "x",
      CLIENT_SECRET: "x",
      NODE_OPTIONS: "--require evil.js",
      ELECTRON_RUN_AS_NODE: "1",
      ProgramW6432: 5,
    },
    { path: "D:\\bin", comspec: "C:\\mine\\cmd.exe", GH_TOKEN: "user-wrote" },
    "win32",
  );
  assert.deepEqual(windows, {
    systemroot: "E:\\Windows",
    PathExt: ".EXE",
    USERPROFILE: "C:\\Users\\me",
    path: "D:\\bin",
    comspec: "C:\\mine\\cmd.exe",
    GH_TOKEN: "user-wrote",
  });
  assert.deepEqual(childEnvironment({ Path: "C:\\x" }, {}, "win32"), {
    Path: "C:\\x",
    ComSpec: "C:\\Windows\\System32\\cmd.exe",
  });

  const linux = childEnvironment(
    {
      PATH: "/usr/bin",
      HOME: "/home/me",
      LANG: "en_IN.UTF-8",
      path: "/lowercase/is/another/name",
      ANTHROPIC_API_KEY: "x",
      SSH_AUTH_SOCK: "/tmp/agent",
      LD_PRELOAD: "evil.so",
    },
    { DEBUG: "1" },
    "linux",
  );
  assert.deepEqual(linux, {
    PATH: "/usr/bin",
    HOME: "/home/me",
    LANG: "en_IN.UTF-8",
    DEBUG: "1",
  });
  assert.equal(
    childEnvironment({ PATH: "/usr/bin:/bin" }, {}, "darwin").PATH,
    "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin",
  );
  assert.equal(
    childEnvironment({ PATH: "/usr/local/bin:/usr/bin" }, {}, "darwin").PATH,
    "/usr/local/bin:/usr/bin:/opt/homebrew/bin",
  );
  // A "__proto__" name can't change the object's prototype.
  const odd = JSON.parse('{"__proto__": "x", "A": "1"}');
  const result = childEnvironment({}, odd, "linux");
  assert.deepEqual(result, { A: "1" });
  assert.equal(Object.getPrototypeOf(result), Object.prototype);
});

test("resolveCommand on Windows runs .exe directly and wraps .cmd in cmd.exe", () => {
  const files = new Set([
    "C:\\Program Files\\nodejs\\npx.cmd",
    "C:\\Program Files\\nodejs\\node.exe",
    "C:\\Tools\\uv\\uvx.exe",
    "C:\\Both\\tool.cmd",
    "C:\\Both\\tool.exe",
    "C:\\proj\\bin\\server.exe",
    "relative\\dir\\evil.exe",
  ]);
  const exists = (file) => files.has(file);
  const env = {
    SystemRoot: "D:\\Win",
    Path: '"C:\\Program Files\\nodejs";relative\\dir;;C:\\Tools\\uv;C:\\Both',
    PATHEXT: ".COM;.EXE;.BAT;.CMD;.VBS;.JS",
  };
  const options = { platform: "win32", env, exists, cwd: "C:\\proj" };
  assert.deepEqual(
    resolveCommand("uvx", { ...options, args: ["mcp-server-git"] }),
    {
      file: "C:\\Tools\\uv\\uvx.exe",
      args: ["mcp-server-git"],
      verbatim: false,
    },
  );
  assert.deepEqual(resolveCommand("node.exe", options), {
    file: "C:\\Program Files\\nodejs\\node.exe",
    args: [],
    verbatim: false,
  });
  const args = [
    "-y",
    "@modelcontextprotocol/server-filesystem",
    "C:\\Users\\me\\My Documents",
    'say "hi" & exit',
  ];
  const wrapped = {
    file: "D:\\Win\\System32\\cmd.exe",
    args: [
      "/d",
      "/e:on",
      "/v:off",
      "/s",
      "/c",
      '""C:\\Program Files\\nodejs\\npx.cmd" "-y" "@modelcontextprotocol/server-filesystem" "C:\\Users\\me\\My Documents" "say ""hi"" & exit""',
    ],
    verbatim: true,
  };
  assert.deepEqual(resolveCommand("npx", { ...options, args }), wrapped);
  assert.deepEqual(resolveCommand("npx.cmd", { ...options, args }), wrapped);
  // Windows drops trailing dots and spaces from names.
  assert.deepEqual(resolveCommand("npx.cmd. ", { ...options, args }), wrapped);
  // A full path without an extension tries PATHEXT; the extensionless npm
  // shell script next to npx.cmd is never run.
  assert.deepEqual(
    resolveCommand("C:/Program Files/nodejs/npx", { ...options, args }),
    wrapped,
  );
  assert.deepEqual(resolveCommand(".\\bin\\server", options), {
    file: "C:\\proj\\bin\\server.exe",
    args: [],
    verbatim: false,
  });
  // PATHEXT order decides within one folder.
  assert.equal(resolveCommand("tool", options).file, "C:\\Both\\tool.exe");
  // PATH is looked up case-insensitively, SystemRoot has a default.
  assert.deepEqual(
    resolveCommand("npx", {
      platform: "win32",
      env: { PATH: "C:\\Program Files\\nodejs" },
      exists,
      args,
    }),
    { ...wrapped, file: "C:\\Windows\\System32\\cmd.exe" },
  );
  const missing = (name) =>
    `Couldn't find "${name}". Install it, or write its full path in mcp.json.`;
  // Relative PATH entries are never searched.
  assert.throws(() => resolveCommand("evil", options), {
    message: missing("evil"),
  });
  assert.throws(() => resolveCommand("missing-tool", options), {
    message: missing("missing-tool"),
  });
  assert.throws(() => resolveCommand("...", options), {
    message: missing("..."),
  });
  // Scripts that need another interpreter aren't run.
  assert.throws(() => resolveCommand("run.vbs", options), {
    message: missing("run.vbs"),
  });
  assert.throws(
    () => resolveCommand("npx", { ...options, args: ["a\nb"] }),
    /line breaks/,
  );
});

test("resolveCommand on macOS and Linux searches PATH, plus Homebrew on macOS", () => {
  const files = new Set([
    "/usr/local/bin/npx",
    "/opt/homebrew/bin/uvx",
    "/srv/app/server",
    "relative/npx",
  ]);
  const exists = (file) => files.has(file);
  assert.deepEqual(
    resolveCommand("npx", {
      platform: "linux",
      env: { PATH: "relative:/usr/bin:/usr/local/bin" },
      exists,
      args: ["-y", "pkg"],
    }),
    { file: "/usr/local/bin/npx", args: ["-y", "pkg"], verbatim: false },
  );
  assert.equal(
    resolveCommand("uvx", {
      platform: "darwin",
      env: { PATH: "/usr/bin:/bin" },
      exists,
    }).file,
    "/opt/homebrew/bin/uvx",
  );
  assert.throws(
    () =>
      resolveCommand("uvx", {
        platform: "linux",
        env: { PATH: "/usr/bin:/bin" },
        exists,
      }),
    {
      message:
        'Couldn\'t find "uvx". Install it, or write its full path in mcp.json.',
    },
  );
  assert.equal(
    resolveCommand("./server", { platform: "linux", exists, cwd: "/srv/app" })
      .file,
    "/srv/app/server",
  );
  assert.throws(
    () => resolveCommand("/nope/server", { platform: "linux", exists }),
    /Couldn't find "\/nope\/server"/,
  );
  assert.throws(() => resolveCommand("", { platform: "linux", exists }), {
    message:
      'Couldn\'t find "". Install it, or write its full path in mcp.json.',
  });
});

test("escapeArgument and escapeCommand quote for both cmd.exe passes", () => {
  const vectors = [
    ["plain", '"plain"'],
    ["", '""'],
    ["two words", '"two words"'],
    ['a"b', '"a""b"'],
    ['a\\"b', '"a\\\\""b"'],
    ["a\\b", '"a\\b"'],
    ["C:\\dir\\", '"C:\\dir\\\\"'],
    ["%PATH%", '"%%cd:~,%PATH%%cd:~,%"'],
    ["a&b|c<d>e^f(g)!h", '"a&b|c<d>e^f(g)!h"'],
    ['" & calc & "', '""" & calc & """'],
    [42, '"42"'],
  ];
  for (const [input, output] of vectors)
    assert.equal(escapeArgument(input), output, JSON.stringify(input));
  assert.throws(() => escapeArgument("a\nb"), /line breaks/);
  assert.throws(() => escapeArgument("a\rb"), /line breaks/);
  assert.equal(
    escapeCommand("C:\\Program Files\\nodejs\\npx.cmd"),
    '"C:\\Program Files\\nodejs\\npx.cmd"',
  );
  assert.equal(escapeCommand("C:\\100%\\x.cmd"), '"C:\\100%%cd:~,%\\x.cmd"');
  assert.equal(escapeCommand('C:\\a"b.cmd'), '"C:\\ab.cmd"');
  assert.throws(() => escapeCommand("C:\\a\nb.cmd"), /line breaks/);
});

test(
  "a .cmd in an awkward folder gets every argument verbatim",
  { skip: process.platform !== "win32" && "needs cmd.exe" },
  (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp & co (100%) !x! "));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(
      path.join(dir, "print.js"),
      "process.stdout.write(JSON.stringify(process.argv.slice(2)))",
    );
    fs.writeFileSync(
      path.join(dir, "print.cmd"),
      `@"${process.execPath}" "%~dp0print.js" %*\r\n`,
    );
    const args = [
      "hello world",
      'a"b',
      "a&b",
      "a|b",
      "%PATH%",
      "!PATH!",
      "^c",
      "C:\\p q\\",
      "t\\\\",
      '{"a":"b c"}',
      "<>",
      "(p)",
      "",
      "a;b,c=d",
      '" & echo pwned & "',
      "%~dp0",
      "x\ty",
      "ünï",
    ];
    const {
      file,
      args: argv,
      verbatim,
    } = resolveCommand("print", {
      platform: "win32",
      env: {
        Path: dir,
        PATHEXT: ".EXE;.CMD",
        SystemRoot: process.env.SystemRoot,
      },
      args,
    });
    const out = spawnSync(file, argv, {
      windowsVerbatimArguments: verbatim,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(out.stderr, "");
    assert.deepEqual(JSON.parse(out.stdout), args);
  },
);

// A small but real MCP server, run with `node -e` so no helper file sits
// under test/ (node --test would run it as a test).
const FAKE_SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
process.stdout.write("fake server starting\\n");
process.stderr.write("log: ready with " + (process.env.SERVICE_KEY || "") + "\\n");
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize")
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "real", version: "2" } } });
  else if (m.method === "tools/list")
    send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "echo", description: "Echoes text", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } });
  else if (m.method === "tools/call") {
    const leaked = Object.keys(process.env).filter((n) => /_API_KEY$|_TOKEN$|_SECRET$/i.test(n));
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: m.params.arguments.text }], structuredContent: { leaked, setting: process.env.SETTING, cwd: process.cwd() } } });
  }
});
rl.on("close", () => process.exit(0));
`;

test("a real stdio server: connect, list, call and close", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-client-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const client = new McpClient(
    {
      name: "real",
      transport: "stdio",
      command: process.execPath,
      args: ["-e", FAKE_SERVER],
      env: { SETTING: "on", SERVICE_KEY: "service-key-value" },
      timeout: 20000,
    },
    {
      env: {
        ...process.env,
        OPENAI_API_KEY: "sk-test",
        GITHUB_TOKEN: "ghp-test",
        APP_SECRET: "s",
      },
      homedir: home,
    },
  );
  t.after(() => client.close());
  await client.connect();
  assert.equal(client.ready, true);
  assert.deepEqual(client.serverInfo, { name: "real", version: "2" });
  assert.deepEqual(await client.listTools(), [
    {
      name: "echo",
      title: undefined,
      description: "Echoes text",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
      annotations: undefined,
    },
  ]);
  const text = 'quotes " & ampersands %PATH% \\ and ünïcode';
  const result = await client.callTool("echo", { text });
  assert.deepEqual(result.content, [{ type: "text", text }]);
  assert.deepEqual(result.structuredContent.leaked, []);
  assert.equal(result.structuredContent.setting, "on");
  assert.equal(
    fs.realpathSync(result.structuredContent.cwd),
    fs.realpathSync(home),
  );
  assert.equal(client.ignoredLines, 1);
  await until(() => client.stderrLine() !== "");
  assert.equal(client.stderrLine(), "log: ready with •••");
  const exits = [];
  client.on("exit", (error) => exits.push(error));
  await client.close();
  assert.equal(client.ready, false);
  assert.equal(exits.length, 0);
});

test(
  "a real server behind a .cmd shim runs through cmd.exe",
  { skip: process.platform !== "win32" && "needs cmd.exe" },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp shim (1) & "));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "server.js"), FAKE_SERVER);
    fs.writeFileSync(
      path.join(dir, "server.cmd"),
      `@"${process.execPath}" "%~dp0server.js" %*\r\n`,
    );
    const client = new McpClient({
      name: "shim",
      transport: "stdio",
      command: path.join(dir, "server"),
      args: ["--flag", "a & b"],
      timeout: 20000,
    });
    t.after(() => client.close());
    await client.connect();
    const result = await client.callTool("echo", { text: "via cmd" });
    assert.deepEqual(result.content, [{ type: "text", text: "via cmd" }]);
    await client.close();
  },
);

// HTTP: a real node:http server on 127.0.0.1.
async function httpServer(t, handle) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const entry = {
      method: req.method,
      headers: req.headers,
      body: text ? JSON.parse(text) : undefined,
      req,
      res,
    };
    requests.push(entry);
    handle(entry, res, requests);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, requests };
}

function json(res, message, headers = {}) {
  res.writeHead(200, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(message));
}

function accepted(res) {
  res.writeHead(202);
  res.end();
}

const initResult = (id) => ({
  jsonrpc: "2.0",
  id,
  result: {
    protocolVersion: "2025-11-25",
    capabilities: { tools: {} },
    serverInfo: { name: "remote", version: "1" },
  },
});

const toolsResult = (id) => ({
  jsonrpc: "2.0",
  id,
  result: { tools: [{ name: "search", inputSchema: { type: "object" } }] },
});

// Initialize with a session, 202 for notifications, JSON for the rest.
function basics(entry, res, session = "session-1") {
  const m = entry.body;
  if (entry.method === "DELETE") {
    res.writeHead(200);
    res.end();
    return true;
  }
  if (m?.method === "initialize") {
    json(res, initResult(m.id), session ? { "Mcp-Session-Id": session } : {});
    return true;
  }
  if (m && !("id" in m)) {
    accepted(res);
    return true;
  }
  if (m?.method === "tools/list") {
    json(res, toolsResult(m.id));
    return true;
  }
  return false;
}

const SECRET = "Bearer secret-token-123";

function httpClient(t, url, extra = {}, options = {}) {
  const client = new McpClient(
    {
      name: "remote",
      transport: "http",
      url,
      headers: { Authorization: SECRET, "X-Team": "docs" },
      timeout: 5000,
      ...extra,
    },
    options,
  );
  t.after(() => client.close());
  return client;
}

test("HTTP: JSON answers, 202 notifications, session and version headers, DELETE on close", async (t) => {
  const { url, requests } = await httpServer(t, (entry, res) =>
    basics(entry, res),
  );
  const client = httpClient(t, url);
  await client.connect();
  assert.equal(client.ready, true);
  assert.equal(client.stderrLine(), "");
  assert.deepEqual(await client.listTools(), [
    {
      name: "search",
      title: undefined,
      description: "",
      inputSchema: { type: "object" },
      annotations: undefined,
    },
  ]);
  await client.close();
  const [init, initialized, list, end] = requests;
  assert.equal(init.method, "POST");
  assert.equal(init.body.method, "initialize");
  assert.equal(init.headers["content-type"], "application/json");
  assert.equal(init.headers.accept, "application/json, text/event-stream");
  assert.equal(init.headers.authorization, SECRET);
  assert.equal(init.headers["x-team"], "docs");
  assert.equal(init.headers["mcp-session-id"], undefined);
  assert.equal(init.headers["mcp-protocol-version"], undefined);
  assert.deepEqual(initialized.body, {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  for (const later of [initialized, list, end]) {
    assert.equal(later.headers["mcp-session-id"], "session-1");
    assert.equal(later.headers["mcp-protocol-version"], "2025-11-25");
    assert.equal(later.headers.authorization, SECRET);
  }
  assert.equal(list.body.method, "tools/list");
  assert.equal(end.method, "DELETE");
  assert.equal(requests.length, 4);
});

test("HTTP: no session id means no session header and no DELETE", async (t) => {
  const { url, requests } = await httpServer(t, (entry, res) =>
    basics(entry, res, null),
  );
  const client = httpClient(t, url);
  await client.connect();
  await client.listTools();
  await client.close();
  assert(requests.every((r) => !("mcp-session-id" in r.headers)));
  assert.deepEqual(
    requests.map((r) => r.method),
    ["POST", "POST", "POST"],
  );
});

test("HTTP: an SSE answer with a priming event and a ping the client answers by POST", async (t) => {
  let pong;
  const answered = new Promise((resolve) => (pong = resolve));
  const { url, requests } = await httpServer(t, async (entry, res) => {
    const m = entry.body;
    if (m && m.id === "srv-ping" && !m.method) {
      accepted(res);
      return pong(entry);
    }
    if (basics(entry, res)) return;
    if (m.method !== "tools/call") return;
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    res.write("id: ev-0\ndata:\n\n");
    res.write(": keep-alive\n\n");
    res.write(
      'event: message\nid: ev-1\ndata: {"jsonrpc":"2.0","id":"srv-ping","method":"ping"}\n\n',
    );
    res.write(
      'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n',
    );
    await answered;
    const result = JSON.stringify({
      content: [{ type: "text", text: "found" }],
    });
    res.write(
      `id: ev-2\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":${m.id},"result":${result}}\r\n\r\n`,
    );
    res.end();
  });
  const client = httpClient(t, url);
  let changed = 0;
  client.on("toolsChanged", () => changed++);
  await client.connect();
  assert.deepEqual(await client.callTool("search", { q: "mcp" }), {
    content: [{ type: "text", text: "found" }],
  });
  const reply = await answered;
  assert.deepEqual(reply.body, { jsonrpc: "2.0", id: "srv-ping", result: {} });
  assert.equal(reply.headers["mcp-session-id"], "session-1");
  assert.equal(reply.headers["mcp-protocol-version"], "2025-11-25");
  assert.equal(reply.headers.authorization, SECRET);
  assert.equal(changed, 1);
  assert.equal(client.ignoredLines, 0);
  assert.equal(requests.filter((r) => r.method === "GET").length, 0);
});

test("HTTP: an expired session (404) re-initializes once and retries once", async (t) => {
  let sessions = 0;
  const expired = new Set();
  let always404 = false;
  const { url, requests } = await httpServer(t, (entry, res) => {
    const m = entry.body;
    if (entry.method === "DELETE") {
      res.writeHead(405);
      return res.end();
    }
    if (m.method === "initialize")
      return json(res, initResult(m.id), {
        "Mcp-Session-Id": `session-${++sessions}`,
      });
    if (
      expired.has(entry.headers["mcp-session-id"]) ||
      (always404 && m.method === "tools/list")
    ) {
      res.writeHead(404);
      return res.end();
    }
    basics(entry, res);
  });
  const client = httpClient(t, url);
  let changed = 0;
  client.on("toolsChanged", () => changed++);
  await client.connect();
  expired.add("session-1");
  assert.equal((await client.listTools()).length, 1);
  // The new session's tools are read again by whoever listens.
  assert.equal(changed, 1);
  const trail = requests.map((r) => [
    r.body?.method ?? r.method,
    r.headers["mcp-session-id"] ?? null,
    r.headers["mcp-protocol-version"] ?? null,
  ]);
  assert.deepEqual(trail, [
    ["initialize", null, null],
    ["notifications/initialized", "session-1", "2025-11-25"],
    ["tools/list", "session-1", "2025-11-25"],
    ["initialize", null, null],
    ["notifications/initialized", "session-2", "2025-11-25"],
    ["tools/list", "session-2", "2025-11-25"],
  ]);
  // The same request id is retried.
  assert.equal(requests[2].body.id, requests[5].body.id);

  always404 = true;
  await assert.rejects(client.listTools(), {
    message: "remote answered HTTP 404.",
  });
  assert.equal(
    requests.filter((r) => r.body?.method === "initialize").length,
    3,
  );
  // 405 on DELETE is fine.
  await client.close();
  assert.equal(requests.at(-1).method, "DELETE");
});

test("HTTP: requests that find the same expired session share one new handshake", async (t) => {
  let sessions = 0;
  const expired = new Set();
  const { url, requests } = await httpServer(t, (entry, res) => {
    const m = entry.body;
    if (m?.method === "initialize")
      return json(res, initResult(m.id), {
        "Mcp-Session-Id": `session-${++sessions}`,
      });
    if (expired.has(entry.headers["mcp-session-id"])) {
      res.writeHead(404);
      return res.end();
    }
    basics(entry, res);
  });
  const client = httpClient(t, url);
  let changed = 0;
  client.on("toolsChanged", () => changed++);
  await client.connect();
  expired.add("session-1");
  const lists = await Promise.all([
    client.listTools(),
    client.listTools(),
    client.listTools(),
  ]);
  assert.deepEqual(
    lists.map((tools) => tools.length),
    [1, 1, 1],
  );
  assert.equal(changed, 1);
  assert.equal(
    requests.filter((r) => r.body?.method === "initialize").length,
    2,
  );
  const retried = requests.filter(
    (r) =>
      r.body?.method === "tools/list" &&
      r.headers["mcp-session-id"] === "session-2",
  );
  assert.equal(retried.length, 3);
});

test("HTTP: a new session that can't be set up stops the client", async (t) => {
  let gone = false;
  const { url, requests } = await httpServer(t, (entry, res) => {
    const m = entry.body;
    if (gone && entry.method === "POST") {
      // Redeployed: old sessions are unknown and the server isn't up yet.
      res.writeHead(m?.method === "initialize" ? 502 : 404);
      return res.end();
    }
    basics(entry, res);
  });
  const client = httpClient(t, url);
  await client.connect();
  const exits = [];
  client.on("exit", (error) => exits.push(error));
  let changed = 0;
  client.on("toolsChanged", () => changed++);
  gone = true;
  const message = "remote answered HTTP 502.";
  await assert.rejects(client.listTools(), { message });
  assert.equal(client.ready, false);
  assert.equal(exits.length, 1);
  assert.equal(exits[0].message, message);
  assert.equal(changed, 0);
  // Later calls fail at once instead of going out without a session.
  const sent = requests.length;
  await assert.rejects(client.callTool("search", {}), { message });
  assert.equal(requests.length, sent);
});

test("HTTP: messages sent while a new session is set up wait for it", async (t) => {
  let sessions = 0;
  const expired = new Set();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { url, requests } = await httpServer(t, async (entry, res) => {
    const m = entry.body;
    if (entry.method === "DELETE") {
      res.writeHead(200);
      return res.end();
    }
    if (m?.method === "initialize") {
      if (sessions === 1) await gate;
      return json(res, initResult(m.id), {
        "Mcp-Session-Id": `session-${++sessions}`,
      });
    }
    const session = entry.headers["mcp-session-id"];
    if (!session) {
      res.writeHead(400);
      return res.end();
    }
    if (expired.has(session)) {
      res.writeHead(404);
      return res.end();
    }
    if (m?.method === "tools/call")
      return json(res, { jsonrpc: "2.0", id: m.id, result: { content: [] } });
    basics(entry, res);
  });
  const client = httpClient(t, url);
  await client.connect();
  expired.add("session-1");
  const initializes = () =>
    requests.filter((r) => r.body?.method === "initialize").length;
  const first = client.listTools();
  await until(() => initializes() === 2);
  // A request, and the cancel notice of a stopped one, while it's slow.
  const second = client.callTool("search", {});
  const controller = new AbortController();
  const third = client.callTool("search", {}, { signal: controller.signal });
  controller.abort();
  await assert.rejects(third, { name: "AbortError" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(requests.length, 4);
  release();
  assert.equal((await first).length, 1);
  assert.deepEqual(await second, { content: [] });
  await until(() =>
    requests.some((r) => r.body?.method === "notifications/cancelled"),
  );
  const later = requests.filter((r) =>
    ["tools/call", "notifications/cancelled"].includes(r.body?.method),
  );
  // The stopped call itself never went out.
  assert.deepEqual(
    later.map((r) => [r.body.method, r.headers["mcp-session-id"]]).sort(),
    [
      ["notifications/cancelled", "session-2"],
      ["tools/call", "session-2"],
    ],
  );
  assert.equal(initializes(), 2);
});

test("HTTP: stopping connect while initialized is on its way still rejects", async (t) => {
  const controller = new AbortController();
  const { fetch } = fakeFetch(() => {
    throw Error("unexpected request");
  });
  const client = httpClient(
    t,
    "https://mcp.example.com/mcp",
    {},
    {
      fetch: async (url, init) => {
        if (JSON.parse(init.body).method === "notifications/initialized")
          controller.abort();
        return fetch(url, init);
      },
    },
  );
  await assert.rejects(client.connect({ signal: controller.signal }), {
    name: "AbortError",
  });
  assert.equal(client.ready, false);
});

test("HTTP: 401 and 403 explain without header values, other errors name the status", async (t) => {
  let status = 401;
  const { url } = await httpServer(t, (entry, res) => {
    if (entry.body?.method === "tools/call") {
      res.writeHead(500);
      return res.end("Internal error with " + SECRET);
    }
    if (status && entry.body?.method === "initialize") {
      res.writeHead(status, { "WWW-Authenticate": 'Bearer realm="x"' });
      return res.end();
    }
    basics(entry, res);
  });
  for (const code of [401, 403]) {
    status = code;
    const client = httpClient(t, url);
    await assert.rejects(client.connect(), (error) => {
      assert.equal(
        error.message,
        `remote refused access (HTTP ${code}). Check the headers in mcp.json. Sign-in (OAuth) isn't supported yet.`,
      );
      return true;
    });
  }
  status = 0;
  const client = httpClient(t, url);
  await client.connect();
  await assert.rejects(client.callTool("x", {}), (error) => {
    assert.equal(error.message, "remote answered HTTP 500.");
    assert(!error.message.includes("secret"));
    return true;
  });
});

test("HTTP: an SSE stream that closes early resumes with GET and Last-Event-ID", async (t) => {
  const { url, requests } = await httpServer(t, (entry, res) => {
    const m = entry.body;
    if (basics(entry, res)) return;
    if (entry.method === "GET") {
      const call = requests.find((r) => r.body?.method === "tools/call");
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        `id: e-2\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: call.body.id, result: { content: [] } })}\n\n`,
      );
      return;
    }
    if (m?.method === "tools/call") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("retry: 20\nid: e-1\ndata:\n\n");
    }
  });
  const client = httpClient(t, url);
  await client.connect();
  assert.deepEqual(await client.callTool("search", {}), { content: [] });
  const get = requests.find((r) => r.method === "GET");
  assert.equal(get.headers.accept, "text/event-stream");
  assert.equal(get.headers["last-event-id"], "e-1");
  assert.equal(get.headers["mcp-session-id"], "session-1");
  assert.equal(get.headers["mcp-protocol-version"], "2025-11-25");
  assert.equal(get.headers.authorization, SECRET);
  assert.equal(get.headers["content-type"], undefined);
  assert.equal(get.body, undefined);
});

test("HTTP: a stream closed early without an id, or after 3 resumes in a row with nothing new, rejects", async (t) => {
  const { url, requests } = await httpServer(t, (entry, res) => {
    const m = entry.body;
    if (basics(entry, res)) return;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (entry.method === "GET") return res.end("id: again\ndata:\n\n");
    if (m.params.name === "no-id") return res.end(": nothing\n\n");
    res.end("retry: 5\nid: first\ndata:\n\n");
  });
  const client = httpClient(t, url);
  await client.connect();
  const message = "The server closed the connection before answering.";
  await assert.rejects(client.callTool("no-id", {}), { message });
  assert.equal(requests.filter((r) => r.method === "GET").length, 0);
  await assert.rejects(client.callTool("resume", {}), { message });
  const gets = requests.filter((r) => r.method === "GET");
  // The first resume brought a new id; the 3 after it brought nothing.
  assert.deepEqual(
    gets.map((r) => r.headers["last-event-id"]),
    ["first", "again", "again", "again"],
  );
  assert.equal(client.ready, true);
});

test("HTTP: a server that closes after every event is resumed while events keep coming", async (t) => {
  let gets = 0;
  const { url, requests } = await httpServer(t, (entry, res) => {
    if (basics(entry, res)) return;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (entry.method === "POST") return res.end("retry: 5\nid: p-0\ndata:\n\n");
    gets++;
    const call = requests.find((r) => r.body?.method === "tools/call");
    const message =
      gets < 6
        ? { jsonrpc: "2.0", method: "notifications/progress", params: {} }
        : { jsonrpc: "2.0", id: call.body.id, result: { content: [] } };
    res.end(`id: p-${gets}\ndata: ${JSON.stringify(message)}\n\n`);
  });
  const client = httpClient(t, url);
  await client.connect();
  assert.deepEqual(await client.callTool("slow", {}), { content: [] });
  assert.deepEqual(
    requests
      .filter((r) => r.method === "GET")
      .map((r) => r.headers["last-event-id"]),
    ["p-0", "p-1", "p-2", "p-3", "p-4", "p-5"],
  );
});

test("HTTP: a timeout aborts the request and POSTs notifications/cancelled", async (t) => {
  let dropped = false;
  const { url, requests } = await httpServer(t, (entry, res) => {
    if (basics(entry, res)) return;
    if (entry.body?.method === "tools/call") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("id: 1\ndata:\n\n");
      res.on("close", () => (dropped = true));
    }
  });
  const client = httpClient(t, url);
  await client.connect();
  await assert.rejects(client.callTool("slow", {}, { timeout: 100 }), {
    message: "remote didn't answer within 0.1 seconds.",
  });
  await until(() =>
    requests.some((r) => r.body?.method === "notifications/cancelled"),
  );
  const call = requests.find((r) => r.body?.method === "tools/call");
  const cancel = requests.find(
    (r) => r.body?.method === "notifications/cancelled",
  );
  assert.deepEqual(cancel.body.params, {
    requestId: call.body.id,
    reason: "timeout",
  });
  assert.equal(cancel.headers["mcp-session-id"], "session-1");
  await until(() => dropped);
  // Stop works the same way, with reason "cancelled".
  const controller = new AbortController();
  const stopped = client.callTool("slow", {}, { signal: controller.signal });
  await until(
    () => requests.filter((r) => r.body?.method === "tools/call").length === 2,
  );
  controller.abort();
  await assert.rejects(stopped, { name: "AbortError" });
  await until(
    () =>
      requests.filter((r) => r.body?.method === "notifications/cancelled")
        .length === 2,
  );
  assert.equal(
    requests.filter((r) => r.body?.method === "notifications/cancelled")[1].body
      .params.reason,
    "cancelled",
  );
});

test("HTTP: an unreachable server names the network error, never header values", async (t) => {
  const { url } = await httpServer(t, () => {});
  const closed = http.createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  const client = httpClient(t, `http://127.0.0.1:${port}/mcp`);
  await assert.rejects(client.connect(), {
    message: "Couldn't reach remote: ECONNREFUSED",
  });
  // Errors that would quote a header value don't.
  const failures = [
    TypeError(`Headers.append: "${SECRET}" is an invalid header value.`),
    TypeError("fetch failed", { cause: Error(`bad ${SECRET}`) }),
  ];
  for (const failure of failures) {
    const other = httpClient(
      t,
      url,
      {},
      {
        fetch: async () => {
          throw failure;
        },
      },
    );
    await assert.rejects(other.connect(), (error) => {
      assert(!error.message.includes("secret-token"), error.message);
      assert.match(error.message, /^Couldn't reach remote: /);
      return true;
    });
  }
});

// HTTP with an injected fetch, to control exactly how bytes arrive.
function fakeFetch(answer) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, init, body });
    if (body?.method === "initialize")
      return new Response(JSON.stringify(initResult(body.id)), {
        headers: { "Content-Type": "application/json" },
      });
    if (body && !("id" in body)) return new Response(null, { status: 202 });
    return answer(body, init);
  };
  return { fetch, calls };
}

function streamed(chunks, type) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks)
          controller.enqueue(
            typeof chunk === "string" ? encoder.encode(chunk) : chunk,
          );
        controller.close();
      },
    }),
    { headers: { "Content-Type": type } },
  );
}

test("HTTP: SSE parsing survives any chunk boundary", async (t) => {
  const { fetch, calls } = fakeFetch((body) => {
    const message = JSON.stringify({
      jsonrpc: "2.0",
      id: body.id,
      result: { content: [{ type: "text", text: "ok" }] },
    });
    const head = '{"jsonrpc":"2.0",';
    assert(message.startsWith(head));
    return streamed(
      [
        "\uFEFFid: 1\r",
        "\ndata:\r",
        "\n\r",
        "\n: keep-alive\ndata: not json\n\n",
        "event: message\ndata",
        ": ",
        head + "\r",
        "\ndata: " + message.slice(head.length) + "\r",
        "\n",
        "\r\n",
      ],
      "text/event-stream",
    );
  });
  const client = httpClient(t, "https://mcp.example.com/mcp", {}, { fetch });
  await client.connect();
  assert.deepEqual(await client.callTool("x", {}), {
    content: [{ type: "text", text: "ok" }],
  });
  assert.equal(client.ignoredLines, 1);
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[0].url, "https://mcp.example.com/mcp");
});

test("HTTP: a JSON array answer is handled item by item", async (t) => {
  const { fetch } = fakeFetch((body) =>
    Response.json([
      { jsonrpc: "2.0", method: "notifications/message", params: {} },
      { jsonrpc: "2.0", id: body.id, result: { content: [] } },
    ]),
  );
  const client = httpClient(t, "https://mcp.example.com/mcp", {}, { fetch });
  await client.connect();
  assert.deepEqual(await client.callTool("x", {}), { content: [] });
});

test("HTTP: unreadable or empty answers reject", async (t) => {
  const answers = {
    html: () =>
      new Response("<html>", { headers: { "Content-Type": "text/html" } }),
    junk: () =>
      new Response("{oops", {
        headers: { "Content-Type": "application/json" },
      }),
    accepted: () => new Response(null, { status: 202 }),
    other: (body) => Response.json({ jsonrpc: "2.0", id: body.id + 100 }),
  };
  const { fetch } = fakeFetch((body) => answers[body.params.name](body));
  const client = httpClient(t, "https://mcp.example.com/mcp", {}, { fetch });
  await client.connect();
  await assert.rejects(client.callTool("html", {}), {
    message: "remote sent an unreadable answer.",
  });
  await assert.rejects(client.callTool("junk", {}), {
    message: "remote sent an unreadable answer.",
  });
  const closed = "The server closed the connection before answering.";
  await assert.rejects(client.callTool("accepted", {}), { message: closed });
  await assert.rejects(client.callTool("other", {}), { message: closed });
  assert.equal(client.ready, true);
});

test("HTTP: an answer or event over 8 MiB closes the connection", async (t) => {
  const mib = new Uint8Array(1024 * 1024).fill(0x61);
  for (const type of ["application/json", "text/event-stream"]) {
    const { fetch } = fakeFetch(() =>
      streamed(
        [
          type === "text/event-stream" ? "data: " : "",
          ...Array.from({ length: 9 }, () => mib),
        ],
        type,
      ),
    );
    const client = httpClient(t, "https://mcp.example.com/mcp", {}, { fetch });
    await client.connect();
    const exits = [];
    client.on("exit", (error) => exits.push(error));
    const message = "The server sent a message that is too large.";
    await assert.rejects(client.callTool("big", {}), { message });
    assert.equal(exits.length, 1, type);
    assert.equal(client.ready, false);
    await assert.rejects(client.listTools(), { message });
  }
});
