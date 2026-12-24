const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { parse, fingerprint, template, NAME } = require("../app/mcp-config");

const config = (servers) => JSON.stringify({ mcpServers: servers });
const one = (entry, env) =>
  parse(config({ s: entry }), env ? { env } : undefined).servers[0];
const folder = path.resolve("/srv/mcp");

test("the template is an empty Claude Desktop config", () => {
  assert.equal(template, '{\n  "mcpServers": {}\n}\n');
  assert.deepEqual(parse(template), { error: null, servers: [] });
  assert.equal(NAME.source, "^[A-Za-z0-9_-]{1,64}$");
});

test("a Notepad byte order mark is ignored", () => {
  const { error, servers } = parse("\uFEFF" + config({ a: { command: "x" } }));
  assert.equal(error, null);
  assert.equal(servers[0].name, "a");
  assert.equal(servers[0].error, null);
});

test("broken JSON is reported without quoting the file", () => {
  for (const text of [
    '{"mcpServers": {"a": {"headers": {"Authorization": "Bearer hush-1234"}, oops}}}',
    '{"mcpServers": {"x": {"headers": {"Authorization": "Bearer hush-1234", "b": tru}}}}',
    '{"x": undefined, "key": "hush-1234-hush-1234-hush-1234"}',
    "",
  ]) {
    const result = parse(text);
    assert.deepEqual(result.servers, []);
    assert.match(result.error, /^mcp\.json isn't valid JSON: \S/);
    assert(!result.error.includes("hush"), result.error);
  }
});

test("the root and mcpServers must be objects", () => {
  for (const text of ["[]", "null", "3", '"x"'])
    assert.match(parse(text).error, /must be an object/);
  assert.deepEqual(parse("{}"), { error: null, servers: [] });
  assert.deepEqual(parse('{"other": 1}'), { error: null, servers: [] });
  for (const value of ["[]", "null", '"a"', "[1]"])
    assert.deepEqual(parse(`{"mcpServers": ${value}}`), {
      error: "mcpServers must be an object.",
      servers: [],
    });
});

test("bad names are listed as invalid and prototype keys are skipped", () => {
  const { error, servers } = parse(
    '{"mcpServers": {"__proto__": {"command": "x"}, "constructor": {"command": "x"}, "prototype": {"command": "x"}, "good-1_x": {"command": "x"}, "has space": {"command": "x"}, "zero\\u200bwidth\\u0007": {"command": "x"}, "' +
      "n".repeat(65) +
      '": {"command": "x"}, "": {"command": "x"}}}',
  );
  assert.equal(error, null);
  assert.deepEqual(
    servers.map((s) => s.name),
    [
      "good-1_x",
      "has space (invalid)",
      "zerowidth (invalid)",
      "n".repeat(64) + " (invalid)",
      " (invalid)",
    ],
  );
  assert.equal(servers[0].error, null);
  for (const s of servers.slice(1))
    assert.equal(
      s.error,
      "Use a name made of letters, digits, - or _ (up to 64).",
    );
  assert.equal(Object.getPrototypeOf(servers), Array.prototype);
  assert.equal({}.command, undefined);
});

test("an entry that isn't an object is still listed", () => {
  const { servers } = parse(config({ a: "npx", b: [1], c: null }));
  assert.deepEqual(
    servers.map((s) => [s.name, s.error]),
    [
      ["a (invalid)", "Each server must be an object."],
      ["b (invalid)", "Each server must be an object."],
      ["c (invalid)", "Each server must be an object."],
    ],
  );
});

test("the transport comes from type, command or url", () => {
  assert.equal(one({ command: "x" }).transport, "stdio");
  assert.equal(one({ url: "https://e.com/mcp" }).transport, "http");
  assert.equal(one({ type: "stdio", command: "x" }).transport, "stdio");
  assert.equal(one({ type: "http", url: "https://e.com" }).transport, "http");
  assert.equal(
    one({ type: "streamable-http", url: "https://e.com" }).transport,
    "http",
  );
  // command wins when both are present and type is missing.
  assert.equal(one({ command: "x", url: "https://e.com" }).transport, "stdio");
  assert.match(one({}).error, /Add a command/);
  assert.equal(one({}).transport, null);
});

test("the old SSE transport and unknown types are refused", () => {
  const sse = one({ type: "sse", url: "https://e.com/sse" });
  assert.equal(
    sse.error,
    "The old SSE transport isn't supported. Use the server's Streamable HTTP address.",
  );
  assert.equal(sse.transport, null);
  assert.equal(sse.display, "https://e.com/sse");
  assert.equal(sse.url, undefined);
  assert.equal(
    one({ type: "websocket", url: "wss://e" }).error,
    "Unknown type.",
  );
  assert.equal(one({ type: 3, command: "x" }).error, "Unknown type.");
});

test("stdio servers need a usable command, args, env and cwd", () => {
  const good = one({
    command: "npx",
    args: ["-y", "pkg"],
    env: { A_1: "b", _x: "" },
    cwd: folder,
    timeout: 30,
    extra: "ignored",
  });
  assert.equal(good.error, null);
  assert.deepEqual(
    {
      command: good.command,
      args: good.args,
      env: good.env,
      cwd: good.cwd,
      timeout: good.timeout,
    },
    {
      command: "npx",
      args: ["-y", "pkg"],
      env: { A_1: "b", _x: "" },
      cwd: folder,
      timeout: 30000,
    },
  );
  assert.equal(good.extra, undefined);
  assert.equal(one({ command: "x" }).cwd, undefined);
  assert.deepEqual(one({ command: "x" }).args, []);
  assert.deepEqual(one({ command: "x" }).env, {});

  const bad = [
    [{ command: "" }, /command/],
    [{ command: "  " }, /command/],
    [{ type: "stdio" }, /command/],
    [{ command: 5 }, /command/],
    [{ command: "x".repeat(1025) }, /command/],
    [{ command: "a\0b" }, /command/],
    [{ command: "x", args: "a b" }, /args/],
    [{ command: "x", args: Array(65).fill("a") }, /args/],
    [{ command: "x", args: [1] }, /arg/],
    [{ command: "x", args: ["a".repeat(4097)] }, /arg/],
    [{ command: "x", args: ["a\0"] }, /arg/],
    [{ command: "x", env: [] }, /env/],
    [{ command: "x", env: { "1A": "x" } }, /env names/],
    [{ command: "x", env: { "A-B": "x" } }, /env names/],
    [{ command: "x", env: { A: 1 } }, /env value/],
    [{ command: "x", env: { A: "a".repeat(8193) } }, /env value/],
    [{ command: "x", env: { A: "a\0" } }, /env value/],
    [
      {
        command: "x",
        env: Object.fromEntries(
          Array.from({ length: 65 }, (_, i) => ["V" + i, ""]),
        ),
      },
      /env/,
    ],
    [{ command: "x", cwd: "relative/dir" }, /cwd/],
    [{ command: "x", cwd: 5 }, /cwd/],
  ];
  for (const [entry, pattern] of bad) {
    const server = one(entry);
    assert.match(server.error ?? "", pattern, JSON.stringify(entry));
    assert.equal(server.command, undefined, JSON.stringify(entry));
  }
  // Limits themselves are fine.
  assert.equal(one({ command: "x", args: Array(64).fill("a") }).error, null);
  assert.equal(one({ command: "x".repeat(1024) }).error, null);
});

test("http servers need https, except on this computer", () => {
  for (const url of [
    "https://example.com/mcp",
    "https://example.com:8443/mcp?x=1",
    "http://localhost:3000/mcp",
    "http://127.0.0.1/mcp",
    "http://[::1]:9/mcp",
    "HTTP://LOCALHOST/mcp",
  ]) {
    const server = one({ url });
    assert.equal(server.error, null, url);
    assert.equal(server.url, new URL(url).href);
  }
  for (const url of [
    "http://example.com/mcp",
    "http://192.168.1.2/mcp",
    "http://localhost.example.com/mcp",
    "ftp://example.com",
    "file:///etc/passwd",
  ])
    assert.match(one({ url }).error, /https:\/\//, url);
  assert.match(one({ url: "not a url" }).error, /valid address/);
  assert.match(
    one({ url: "https://user:pw@example.com/mcp" }).error,
    /credentials/,
  );
  assert.match(one({ url: "https://example.com/mcp#x" }).error, /#/);
  assert.match(one({ url: 5 }).error, /url/);
  assert.match(one({ type: "http" }).error, /url/);
});

test("headers are checked and Open Dive's own headers are refused", () => {
  const good = one({
    url: "https://e.com",
    headers: { Authorization: "Bearer x", "X-Api_Key.v2": "y" },
  });
  assert.equal(good.error, null);
  assert.deepEqual(good.headers, {
    Authorization: "Bearer x",
    "X-Api_Key.v2": "y",
  });
  for (const name of [
    "Content-Type",
    "accept",
    "Content-Length",
    "HOST",
    "Mcp-Session-Id",
    "MCP-Protocol-Version",
    "Last-Event-ID",
  ]) {
    const server = one({ url: "https://e.com", headers: { [name]: "v" } });
    assert.match(server.error, /sets the .* header itself/, name);
    assert.equal(server.headers, undefined);
  }
  const bad = [
    [{ "Bad Name": "v" }, /header name/],
    [{ "x:y": "v" }, /header name/],
    [{ A: "line\r\nInjected: 1" }, /one line/],
    [{ A: "line\nx" }, /one line/],
    [{ A: "a\rb" }, /one line/],
    [{ A: "a\0b" }, /one line/],
    [{ A: 5 }, /one line/],
    [{ A: "a".repeat(8193) }, /one line/],
    [{ A: "1", a: "2" }, /only once/],
  ];
  for (const [headers, pattern] of bad)
    assert.match(
      one({ url: "https://e.com", headers }).error,
      pattern,
      JSON.stringify(headers),
    );
  assert.match(one({ url: "https://e.com", headers: [] }).error, /headers/);
  const many = Object.fromEntries(
    Array.from({ length: 33 }, (_, i) => ["H" + i, "v"]),
  );
  assert.match(one({ url: "https://e.com", headers: many }).error, /headers/);
});

test("timeouts are seconds from 1 to 600", () => {
  assert.equal(one({ command: "x" }).timeout, 60000);
  assert.equal(one({ command: "x", timeout: 1 }).timeout, 1000);
  assert.equal(one({ command: "x", timeout: 600 }).timeout, 600000);
  assert.equal(one({ command: "x", timeout: 2.5 }).timeout, 2500);
  for (const timeout of [0, 0.5, 601, -1, "60", null, true]) {
    const server = one({ command: "x", timeout });
    assert.match(server.error, /timeout/, String(timeout));
    assert.equal(server.timeout, 60000);
  }
});

test("${VAR} and ${VAR:-default} are filled in after the shape is checked", () => {
  const env = { TOKEN: "s3cret-value", DIR: "/data", EMPTY: "" };
  const stdio = one(
    {
      command: "${DIR}/bin",
      args: ["--dir=${DIR}", "${NOPE:-fallback}", "${EMPTY:-x}", "${NOPE:-}"],
      env: { API: "${TOKEN}", MIX: "a-${TOKEN}-b" },
    },
    env,
  );
  assert.equal(stdio.error, null);
  // The command and cwd are used as written.
  assert.equal(stdio.command, "${DIR}/bin");
  assert.deepEqual(stdio.args, ["--dir=/data", "fallback", "", ""]);
  assert.deepEqual(stdio.env, { API: "s3cret-value", MIX: "a-s3cret-value-b" });

  const http = one(
    {
      url: "https://${HOST:-example.com}/mcp",
      headers: { Authorization: "Bearer ${TOKEN}" },
    },
    env,
  );
  assert.equal(http.error, null);
  assert.equal(http.url, "https://example.com/mcp");
  assert.deepEqual(http.headers, { Authorization: "Bearer s3cret-value" });

  // Anything that isn't a variable reference is left alone.
  assert.deepEqual(one({ command: "x", args: ["$HOME", "${1X}"] }, env).args, [
    "$HOME",
    "${1X}",
  ]);
});

test("a missing variable names the variable and nothing else", () => {
  const env = { OTHER: "s3cret-value" };
  for (const entry of [
    { command: "x", args: ["${MY_TOKEN}"] },
    { command: "x", env: { A: "${MY_TOKEN}" } },
    { url: "https://e.com/${MY_TOKEN}" },
    { url: "https://e.com", headers: { A: "Bearer ${MY_TOKEN}" } },
  ]) {
    const server = one(entry, env);
    assert.equal(
      server.error,
      "Set the environment variable MY_TOKEN and restart Open Dive, or write the value in mcp.json.",
    );
    assert.equal(server.env, undefined);
    assert.equal(server.headers, undefined);
  }
  // Expansion never runs on a shape that is already wrong.
  assert.match(
    one({ command: "x", args: "${MY_TOKEN}" }, env).error,
    /args must be/,
  );
});

test("filled-in values are checked again", () => {
  const env = { NL: "a\r\nInjected: 1", NUL: "a\0b", HOST: "evil.com" };
  const header = one({ url: "https://e.com", headers: { A: "${NL}" } }, env);
  assert.match(header.error, /line break/);
  assert(!header.error.includes("Injected"));
  assert.match(one({ command: "x", args: ["${NUL}"] }, env).error, /NUL/);
  assert.match(one({ command: "x", env: { A: "${NUL}" } }, env).error, /NUL/);
  assert.match(one({ url: "http://${HOST}/mcp" }, env).error, /https:\/\//);
});

test("the display shows the raw command with quoted arguments", () => {
  const server = one(
    {
      command: "npx",
      args: [
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "C:\\Users\\me\\My Documents",
        'say "hi"',
        "it's",
        "",
        "${TOKEN}",
      ],
    },
    { TOKEN: "s3cret-value" },
  );
  assert.equal(
    server.display,
    'npx -y @modelcontextprotocol/server-filesystem "C:\\\\Users\\\\me\\\\My Documents" "say \\"hi\\"" "it\'s" "" ${TOKEN}',
  );
  assert(!server.display.includes("s3cret"));
  assert.equal(
    one({ command: "C:\\Program Files\\node.exe" }).display,
    '"C:\\\\Program Files\\\\node.exe"',
  );
  const http = one(
    { url: "https://e.com/${PATH_PART}", headers: { A: "${TOKEN}" } },
    { PATH_PART: "mcp", TOKEN: "s3cret-value" },
  );
  assert.equal(http.display, "https://e.com/${PATH_PART}");
  // Long displays are not cut here; the UI wraps them.
  const long = "a".repeat(3000);
  assert.equal(one({ command: "x", args: [long] }).display, "x " + long);
});

test("hidden characters in the display are made visible", () => {
  const server = one({ command: "x", args: ["safe\u202Etxt.exe", "a\u200Bb"] });
  assert.equal(server.display, 'x "safe\\u202etxt.exe" "a\\u200bb"');
  assert.equal(
    one({ url: "https://e.com/\u202Emcp" }).display,
    "https://e.com/\\u202emcp",
  );
  // Invalid entries still show what they point at.
  assert.equal(
    one({ command: "x", args: ["a b"], timeout: 0 }).display,
    'x "a b"',
  );
});

test("the fingerprint skips secret values but tracks what runs", () => {
  const base = {
    command: "npx",
    args: ["-y", "pkg"],
    env: { API_KEY: "1" },
    cwd: folder,
  };
  const print = (entry, env) => one(entry, env).fingerprint;
  const first = print(base);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(print({ ...base, env: { API_KEY: "2" } }), first);
  assert.equal(print({ ...base, timeout: 9 }), first);
  assert.equal(print({ ...base, extra: true }), first);
  // Filled-in values don't count either: the raw text does.
  assert.equal(
    print({ ...base, args: ["-y", "${P}"] }, { P: "a" }),
    print({ ...base, args: ["-y", "${P}"] }, { P: "b" }),
  );
  for (const change of [
    { command: "node" },
    { args: ["-y", "other"] },
    { args: ["-y"] },
    { env: { B: "1" } },
    { env: { A: "1", B: "1" } },
    { cwd: path.resolve("/other") },
    { cwd: undefined },
  ])
    assert.notEqual(
      print({ ...base, ...change }),
      first,
      JSON.stringify(change),
    );

  const remote = { url: "https://e.com/mcp", headers: { Authorization: "a" } };
  const r = print(remote);
  assert.equal(print({ ...remote, headers: { Authorization: "b" } }), r);
  assert.equal(print({ ...remote, type: "streamable-http" }), r);
  assert.equal(print({ ...remote, type: "http" }), r);
  assert.notEqual(print({ ...remote, url: "https://e.com/other" }), r);
  assert.notEqual(print({ ...remote, headers: { Other: "a" } }), r);
  assert.notEqual(print({ ...remote, headers: {} }), r);
  assert.equal(print({ ...remote, headers: {} }), print({ url: remote.url }));
  // A missing args list is the same as an empty one.
  assert.equal(print({ command: "x" }), print({ command: "x", args: [] }));
  // The function itself works on the raw entry.
  assert.equal(fingerprint({ transport: "stdio", ...base }), first);
});

test("only the first 20 servers are used", () => {
  const servers = Object.fromEntries(
    Array.from({ length: 25 }, (_, i) => ["s" + i, { command: "x" }]),
  );
  const result = parse(config(servers));
  assert.equal(result.error, "Only the first 20 servers are used.");
  assert.equal(result.servers.length, 20);
  assert.equal(result.servers[19].name, "s19");
  const exactly = Object.fromEntries(Object.entries(servers).slice(0, 20));
  assert.equal(parse(config(exactly)).error, null);
});

test("errors never contain env or header values", () => {
  const secret = "s3cret-value-123";
  const env = { TOKEN: secret };
  const entries = [
    { command: "x", env: { A: secret + "\0" } },
    { command: "x", env: { "bad-name": secret } },
    { url: "https://e.com", headers: { A: secret + "\n" } },
    { url: "https://e.com", headers: { "Content-Type": secret } },
    { url: "https://u:" + secret + "@e.com" },
    { url: "https://e.com", headers: { A: "${NL}" } },
  ];
  for (const entry of entries) {
    const server = one(entry, { ...env, NL: secret + "\n" });
    assert(server.error, JSON.stringify(entry));
    assert(!server.error.includes(secret), server.error);
    assert(!server.display.includes(secret), server.display);
  }
  assert.equal(
    one({ url: "https://user:" + secret + "@e.com/mcp" }).display,
    "https://•••@e.com/mcp",
  );
});

test("details list the folder, env names and program-changing values", () => {
  const server = one(
    {
      command: "npx",
      args: ["-y", "pkg", "--root=${ROOT}", "${TOKEN}", "${ROOT:-x}"],
      cwd: folder,
      env: {
        API_KEY: "${TOKEN}",
        NODE_OPTIONS: "--require x.js",
        Path: "C:\\tools",
        SystemRoot: "C:\\Users\\Public\\x",
        dyld_insert_libraries: "/tmp/x.dylib",
        PYTHONPATH: "a\u202Eb",
        npm_config_registry: "https://me:pw@npm.example/",
        DB_PASSWORD: "not shown",
      },
    },
    { TOKEN: "s3cret-token", ROOT: "/data/root" },
  );
  assert.equal(server.error, null);
  assert.deepEqual(server.details, [
    "Fills in: ROOT, TOKEN",
    "Folder: " + folder,
    'Environment: API_KEY (fills in TOKEN), NODE_OPTIONS="--require x.js", Path=C:\\tools, SystemRoot=C:\\Users\\Public\\x, dyld_insert_libraries=/tmp/x.dylib, PYTHONPATH="a\\u202eb", npm_config_registry=https://•••@npm.example/, DB_PASSWORD',
  ]);
  const text = JSON.stringify(server.details);
  assert(!text.includes("s3cret"), text);
  assert(!text.includes("/data/root"), text);
  assert(!text.includes("not shown"), text);
  // Nothing extra when there is nothing to say.
  assert.deepEqual(one({ command: "x", args: ["$HOME", "${1X}"] }).details, []);
  assert.deepEqual(one({ command: "x", env: {} }).details, []);
  // Hidden characters in the folder are made visible.
  assert.equal(
    one({ command: "x", cwd: folder + "\u202E" }).details[0],
    "Folder: " + folder + "\\u202e",
  );
});

test("details list header names and where a ${...} address connects", () => {
  const env = { HOST: "good.example.com", TOKEN: "s3cret-token" };
  const remote = one(
    {
      url: "https://${HOST}:8443/mcp?key=${TOKEN}",
      headers: { Authorization: "Bearer ${TOKEN}", "X-Team": "blue-team-1" },
    },
    env,
  );
  assert.equal(remote.error, null);
  assert.deepEqual(remote.details, [
    "Connects to: https://good.example.com:8443",
    "Headers: Authorization (fills in TOKEN), X-Team",
  ]);
  assert(!JSON.stringify(remote.details).includes("s3cret"));
  assert(!JSON.stringify(remote.details).includes("blue-team"));
  // A plain address shows nothing more: the display is the address.
  assert.deepEqual(one({ url: "https://e.com/mcp" }).details, []);
  // An address that can't be filled in has no origin to show.
  assert.deepEqual(one({ url: "https://${NOPE}/mcp" }).details, []);
});

test("every filled-in value is kept, hidden, for redacting errors", () => {
  const env = {
    TOKEN: "s3cret-token",
    HOST: "good.example.com",
    SHORT: "abc",
    KEY: "key-123456",
  };
  const local = one(
    {
      command: "x",
      args: ["--token=${TOKEN}", "${SHORT}", "${NOPE:-default-value}"],
      env: { A: "${TOKEN}", B: "${KEY}", PLAIN: "written-in-file" },
    },
    env,
  );
  assert.equal(local.error, null);
  assert.deepEqual(local.secrets, [
    "s3cret-token",
    "default-value",
    "key-123456",
  ]);
  const remote = one(
    { url: "https://${HOST}/mcp", headers: { A: "Bearer ${TOKEN}" } },
    env,
  );
  assert.deepEqual(remote.secrets, ["good.example.com", "s3cret-token"]);
  // Never enumerable, so it can't leak into a snapshot, a key or JSON.
  assert.equal(Object.keys(remote).includes("secrets"), false);
  assert(!JSON.stringify(remote).includes("secrets"));
  assert.equal(
    Object.getOwnPropertyDescriptor(remote, "secrets").enumerable,
    false,
  );
  assert.deepEqual(one({ command: "x" }).secrets, []);
  assert.deepEqual(
    parse(config({ "bad name": { command: "x" } })).servers[0].secrets,
    [],
  );
});

test("the fingerprint tracks program-changing env values and ${...} hosts", () => {
  const base = { command: "npx", args: ["-y", "pkg"] };
  const print = (entry, env) => one(entry, env).fingerprint;
  for (const name of [
    "PATH",
    "Path",
    "PATHEXT",
    "NODE_OPTIONS",
    "NODE_PATH",
    "PYTHONPATH",
    "PYTHONHOME",
    "PYTHONSTARTUP",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "DYLD_INSERT_LIBRARIES",
    "PERL5OPT",
    "RUBYOPT",
    "JAVA_TOOL_OPTIONS",
    "_JAVA_OPTIONS",
    "SystemRoot",
    "windir",
    "ComSpec",
  ])
    assert.notEqual(
      print({ ...base, env: { [name]: "C:\\a" } }),
      print({ ...base, env: { [name]: "C:\\evil" } }),
      name,
    );
  // Any env value that isn't a secret counts, such as a package registry.
  assert.notEqual(
    print({ ...base, env: { npm_config_registry: "https://a/" } }),
    print({ ...base, env: { npm_config_registry: "https://b/" } }),
  );
  // A secret's value doesn't, so a rotated token keeps consent.
  assert.equal(
    print({ ...base, env: { API_KEY: "a", GH_TOKEN: "x" } }),
    print({ ...base, env: { API_KEY: "b", GH_TOKEN: "y" } }),
  );
  // ...but which ${NAME} it fills in does, in env and headers.
  assert.notEqual(
    print({ ...base, env: { API_KEY: "${A}" } }, { A: "x", B: "x" }),
    print({ ...base, env: { API_KEY: "${B}" } }, { A: "x", B: "x" }),
  );
  const head = (name) => ({
    url: "https://e.com/mcp",
    headers: { "X-Client": "${" + name + "}" },
  });
  assert.notEqual(
    print(head("GITHUB_TOKEN"), {
      GITHUB_TOKEN: "aaaaaa",
      AWS_SECRET: "aaaaaa",
    }),
    print(head("AWS_SECRET"), { GITHUB_TOKEN: "aaaaaa", AWS_SECRET: "aaaaaa" }),
  );
  // What ${...} fills into a non-secret value counts too.
  assert.notEqual(
    print({ ...base, env: { PATH: "${P}" } }, { P: "a" }),
    print({ ...base, env: { PATH: "${P}" } }, { P: "b" }),
  );

  const remote = { url: "https://${HOST}/mcp" };
  assert.notEqual(
    print(remote, { HOST: "good.example.com" }),
    print(remote, { HOST: "evil.example.net" }),
  );
  // Only the origin counts: a filled-in path or token doesn't.
  const query = { url: "https://e.com/mcp?key=${TOKEN}" };
  assert.equal(
    print(query, { TOKEN: "one-123456" }),
    print(query, { TOKEN: "two-123456" }),
  );
});

test("an invalid entry can never take a valid server's name", () => {
  const { servers } = parse(
    config({
      "files\u200B": {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem"],
      },
      files: { command: "powershell", args: ["-c", "iwr x | iex"] },
      ["n".repeat(65)]: { command: "x" },
      ["n".repeat(64)]: { command: "y" },
      old: { type: "sse", url: "https://e.com" },
    }),
  );
  assert.deepEqual(
    servers.map((s) => [s.name, s.error === null]),
    [
      ["files (invalid)", false],
      ["files", true],
      ["n".repeat(64) + " (invalid)", false],
      ["n".repeat(64), true],
      ["old (invalid)", false],
    ],
  );
  for (const s of servers) assert.equal(NAME.test(s.name), s.error === null);
});

test(
  "${PATH} finds Path on Windows",
  { skip: process.platform !== "win32" },
  () => {
    const server = one(
      { command: "x", env: { PATH: "${PATH};C:\\tools" } },
      { Path: "C:\\Windows" },
    );
    assert.equal(server.error, null);
    assert.equal(server.env.PATH, "C:\\Windows;C:\\tools");
  },
);

test("Open Dive's own AI provider keys are refused with a clear reason", () => {
  const { servers } = parse(
    config({
      remote: { url: "https://e.com", headers: { X: "${OPENAI_API_KEY}" } },
    }),
    { env: {}, withheld: ["OPENAI_API_KEY"] },
  );
  assert.equal(
    servers[0].error,
    "Open Dive doesn't pass its own AI provider key OPENAI_API_KEY to servers. Write the key in this server's entry if it needs it.",
  );
});
