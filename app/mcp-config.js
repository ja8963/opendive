const crypto = require("node:crypto");
const path = require("node:path");

// mcp.json uses the Claude Desktop layout, so people can paste a server they
// already use. Nothing here reads files or starts anything.
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const template = '{\n  "mcpServers": {}\n}\n';
const MAX_SERVERS = 20;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
// Open Dive sets these itself; a copy from mcp.json would break the protocol.
const RESERVED_HEADERS = [
  "content-type",
  "accept",
  "content-length",
  "host",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
];
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
// Env names that look like they hold a secret. Every other env value can
// change what runs (NODE_OPTIONS, PATH, npm_config_registry, ...), so it is
// shown and counts as a change; a secret's value doesn't, so a rotated token
// keeps consent. Only which ${NAME} a secret fills in counts.
const SECRETISH =
  /KEY|TOKEN|SECRET|PASS|PWD|AUTH|CREDENTIAL|COOKIE|SESSION|PRIVATE/i;
// Shorter filled-in values are too common to hide from error text.
const SECRET_MIN = 6;

const plain = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const text = (value, max) =>
  typeof value === "string" && value.length <= max && !value.includes("\0");

// Show hidden or direction-changing characters as \uXXXX, so what the user
// approves is what runs.
const visible = (value) =>
  value.replace(/\p{C}/gu, (c) =>
    Array.from(
      { length: c.length },
      (_, i) => "\\u" + c.charCodeAt(i).toString(16).padStart(4, "0"),
    ).join(""),
  );
const quote = (value) =>
  value === "" || /[\s"'\p{C}]/u.test(value)
    ? visible(JSON.stringify(value))
    : value;

// The ${NAME}s a raw value fills in.
const refs = (value) =>
  typeof value === "string"
    ? [...new Set([...value.matchAll(VARIABLE)].map((m) => m[1]))]
    : [];
// A password inside an address stays off the screen.
const unpassword = (value) => value.replace(/(:\/\/)[^/?#@\s]*@/g, "$1•••@");

// What counts for consent in env and headers. `filled` holds what ${...}
// filled into non-secret env values, so pointing one elsewhere counts too.
function counted(server) {
  const env = plain(server?.env) ? server.env : {};
  const headers = plain(server?.headers) ? server.headers : {};
  const filled = plain(server?.filled) ? server.filled : {};
  return [
    Object.keys(env)
      .sort()
      .map((name) =>
        SECRETISH.test(name)
          ? [name, refs(env[name])]
          : [name, env[name] ?? null, filled[name] ?? null],
      ),
    Object.keys(headers)
      .sort()
      .map((name) => [name, refs(headers[name])]),
  ];
}

// Secret values are left out on purpose: a rotated token shouldn't revoke
// consent, but a new command, argument, folder, address, variable name,
// non-secret env value or ${NAME} behind a secret should. `origin` is where
// a ${...} url points.
function fingerprint(server) {
  const keys = (value) => (plain(value) ? Object.keys(value).sort() : []);
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify([
        server?.transport ?? null,
        server?.command ?? null,
        server?.args ?? [],
        keys(server?.env),
        server?.cwd ?? null,
        server?.url ?? null,
        keys(server?.headers),
        counted(server),
        server?.origin ?? null,
      ]),
    )
    .digest("hex");
}

// Windows treats ${PATH} and Path as the same variable.
function lookup(env, name) {
  if (Object.hasOwn(env, name) && typeof env[name] === "string")
    return env[name];
  if (process.platform !== "win32") return undefined;
  const key = Object.keys(env).find(
    (k) => k.toUpperCase() === name.toUpperCase(),
  );
  return key && typeof env[key] === "string" ? env[key] : undefined;
}
// Names Open Dive keeps back on purpose (its own AI provider keys).
const withheld = (env) => env[WITHHELD] ?? new Set();
const WITHHELD = Symbol("withheld");

// ${NAME} and ${NAME:-default}, filled in from Open Dive's environment.
// Each filled-in value goes to `found`, so errors can hide it later.
function expand(value, env, found = []) {
  return value.replace(VARIABLE, (match, name, fallback) => {
    let filled = lookup(env, name);
    if (filled === undefined && fallback !== undefined) filled = fallback;
    if (filled === undefined)
      throw Error(
        withheld(env).has(name.toUpperCase())
          ? `Open Dive doesn't pass its own AI provider key ${name} to servers. Write the key in this server's entry if it needs it.`
          : `Set the environment variable ${name} and restart Open Dive, or write the value in mcp.json.`,
      );
    if (filled.length >= SECRET_MIN && !found.includes(filled))
      found.push(filled);
    return filled;
  });
}

// Where a url with ${...} really connects, so the user sees it.
function originOf(url, env) {
  if (typeof url !== "string" || !url.includes("${")) return null;
  try {
    const origin = URL.parse(expand(url, env))?.origin;
    return origin && origin !== "null" ? origin : null;
  } catch {
    return null;
  }
}

function transportOf(entry) {
  if (entry.type === undefined) {
    if (entry.command !== undefined) return "stdio";
    if (entry.url !== undefined) return "http";
    throw Error("Add a command for a local server, or a url for a remote one.");
  }
  if (entry.type === "stdio") return "stdio";
  if (entry.type === "http" || entry.type === "streamable-http") return "http";
  if (entry.type === "sse")
    throw Error(
      "The old SSE transport isn't supported. Use the server's Streamable HTTP address.",
    );
  throw Error("Unknown type.");
}

function displayOf(transport, entry) {
  // An unsupported type still shows what it points at.
  transport ??= entry.command !== undefined ? "stdio" : "http";
  if (transport === "stdio") {
    const command = typeof entry.command === "string" ? entry.command : "";
    const args = Array.isArray(entry.args)
      ? entry.args.filter((a) => typeof a === "string")
      : [];
    return [command, ...args].map(quote).join(" ");
  }
  // A password in the address is refused anyway; don't show it either.
  if (typeof entry.url !== "string") return "";
  return visible(entry.url.replace(/^([^:/?#]*:\/\/)[^/?#]*@/, "$1•••@"));
}

// " (fills in A, B)" for a value that takes a secret from the environment.
const fills = (value) => {
  const names = refs(value);
  return names.length ? ` (fills in ${names.map(visible).join(", ")})` : "";
};

// The rest of what the user approves, from the raw entry. Secret values stay
// out; which ${NAME} each one fills in is shown.
function detailsOf(transport, entry, origin) {
  transport ??= entry.command !== undefined ? "stdio" : "http";
  const lines = [];
  if (transport === "stdio") {
    const names = [];
    for (const arg of Array.isArray(entry.args) ? entry.args : [])
      if (typeof arg === "string")
        for (const [, name] of arg.matchAll(VARIABLE))
          if (!names.includes(name)) names.push(name);
    if (names.length) lines.push("Fills in: " + names.join(", "));
    if (typeof entry.cwd === "string")
      lines.push("Folder: " + visible(entry.cwd));
    const env = plain(entry.env) ? Object.keys(entry.env) : [];
    if (env.length)
      lines.push(
        "Environment: " +
          env
            .map((name) =>
              typeof entry.env[name] !== "string"
                ? visible(name)
                : SECRETISH.test(name)
                  ? visible(name) + fills(entry.env[name])
                  : `${visible(name)}=${quote(unpassword(entry.env[name]))}`,
            )
            .join(", "),
      );
  } else {
    if (origin) lines.push("Connects to: " + visible(origin));
    const headers = plain(entry.headers) ? Object.keys(entry.headers) : [];
    if (headers.length)
      lines.push(
        "Headers: " +
          headers
            .map((name) => visible(name) + fills(entry.headers[name]))
            .join(", "),
      );
  }
  return lines;
}

// Checks the shape before any ${VAR} is filled in, then the filled-in values.
function stdio(entry, env, found) {
  if (
    typeof entry.command !== "string" ||
    !entry.command.trim() ||
    !text(entry.command, 1024)
  )
    throw Error("Write the command as text (up to 1024 characters).");
  const args = entry.args ?? [];
  if (!Array.isArray(args) || args.length > 64)
    throw Error("args must be a list of up to 64 strings.");
  if (!args.every((a) => text(a, 4096)))
    throw Error("Each arg must be text (up to 4096 characters).");
  const vars = entry.env ?? {};
  if (!plain(vars) || Object.keys(vars).length > 64)
    throw Error("env must be an object with up to 64 entries.");
  for (const [key, value] of Object.entries(vars)) {
    if (!ENV_NAME.test(key))
      throw Error("Use env names made of letters, digits or _.");
    if (!text(value, 8192))
      throw Error("Each env value must be text (up to 8192 characters).");
  }
  if (
    entry.cwd !== undefined &&
    (!text(entry.cwd, 4096) || !path.isAbsolute(entry.cwd))
  )
    throw Error("cwd must be a full folder path.");

  const server = {
    command: entry.command,
    args: args.map((a) => expand(a, env, found)),
    env: {},
    cwd: entry.cwd,
  };
  for (const [key, value] of Object.entries(vars))
    server.env[key] = expand(value, env, found);
  if (!server.args.every((a) => text(a, 8192)))
    throw Error("An arg is too long or has a NUL character after ${...}.");
  if (!Object.values(server.env).every((v) => text(v, 8192)))
    throw Error(
      "An env value is too long or has a NUL character after ${...}.",
    );
  if (server.cwd === undefined) delete server.cwd;
  return server;
}

function http(entry, env, found) {
  if (!text(entry.url, 8192) || !entry.url.trim())
    throw Error("Write the server's url as text.");
  const headers = entry.headers ?? {};
  if (!plain(headers) || Object.keys(headers).length > 32)
    throw Error("headers must be an object with up to 32 entries.");
  const seen = new Set();
  for (const [key, value] of Object.entries(headers)) {
    if (!HEADER_NAME.test(key)) throw Error("A header name isn't valid.");
    const lower = key.toLowerCase();
    if (RESERVED_HEADERS.includes(lower))
      throw Error(`Open Dive sets the ${key} header itself. Remove it.`);
    if (seen.has(lower)) throw Error(`Write the ${key} header only once.`);
    seen.add(lower);
    if (!text(value, 8192) || /[\r\n]/.test(value))
      throw Error(
        "Header values must be one line of text (up to 8192 characters).",
      );
  }

  const url = URL.parse(expand(entry.url, env, found));
  if (!url) throw Error("The url isn't a valid address.");
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOOPBACK.includes(url.hostname))
  )
    throw Error(
      "Use an https:// address. http:// only works for localhost, 127.0.0.1 or [::1].",
    );
  if (url.username || url.password)
    throw Error("Put credentials in headers, not in the url.");
  if (url.hash) throw Error("Remove the # part from the url.");

  const server = { url: url.href, headers: {} };
  for (const [key, value] of Object.entries(headers)) {
    const filled = expand(value, env, found);
    if (!text(filled, 8192) || /[\r\n]/.test(filled))
      throw Error(
        `The ${key} header has a line break, NUL or too much text after \${...}.`,
      );
    server.headers[key] = filled;
  }
  return server;
}

function entryOf(raw, value, env) {
  const valid = NAME.test(raw);
  // Invalid names are still listed, without hidden characters.
  const name = valid
    ? raw
    : Array.from(raw.replace(/\p{C}/gu, "")).slice(0, 64).join("");
  const entry = plain(value) ? value : {};
  let transport = null;
  let error = null;
  try {
    transport = transportOf(entry);
  } catch (e) {
    error = e.message;
  }
  const origin = transport === "http" ? originOf(entry.url, env) : null;
  // What ${...} fills into non-secret env values, for the fingerprint only.
  const filled = {};
  if (transport === "stdio" && plain(entry.env))
    for (const [name, value] of Object.entries(entry.env))
      if (!SECRETISH.test(name) && refs(value).length)
        try {
          filled[name] = expand(value, env);
        } catch {
          filled[name] = null;
        }
  const raws = {
    filled,
    transport,
    command: entry.command,
    args: entry.args,
    env: entry.env,
    cwd: entry.cwd,
    url: entry.url,
    headers: entry.headers,
    origin,
  };
  const server = {
    name,
    transport,
    display: displayOf(transport, entry),
    details: detailsOf(transport, entry, origin),
    fingerprint: fingerprint(raws),
    timeout: 60000,
    error,
  };
  // For redacting errors only: never shown, saved or compared.
  Object.defineProperty(server, "secrets", { value: [], writable: true });
  if (!plain(value)) server.error = "Each server must be an object.";
  else if (!valid)
    server.error = "Use a name made of letters, digits, - or _ (up to 64).";
  if (!server.error)
    try {
      if (entry.timeout !== undefined) {
        const seconds = entry.timeout;
        if (
          typeof seconds !== "number" ||
          !Number.isFinite(seconds) ||
          seconds < 1 ||
          seconds > 600
        )
          throw Error("timeout must be a number of seconds from 1 to 600.");
        server.timeout = Math.round(seconds * 1000);
      }
      Object.assign(
        server,
        transport === "stdio"
          ? stdio(entry, env, server.secrets)
          : http(entry, env, server.secrets),
      );
    } catch (e) {
      server.error = e.message;
    }
  // A name that fails NAME can never match a server that runs, so the
  // dashboard and dialogs can't mix an invalid entry up with a valid one.
  if (server.error) server.name = name + " (invalid)";
  return server;
}

// V8 quotes part of the file in some JSON errors. Keep only the reason, so a
// token next to the mistake never reaches the screen.
function jsonReason(message) {
  const reason = /\bis not valid JSON$/.test(message)
    ? message.split(/, (?:\.\.\.)?"/)[0]
    : message;
  return reason.replace(/\p{C}/gu, "").slice(0, 200);
}

function parse(input, { env = {}, withheld: kept = [] } = {}) {
  env = Object.assign(Object.create(null), env ?? {}, {
    [WITHHELD]: new Set(kept.map((name) => String(name).toUpperCase())),
  });
  let data;
  try {
    data = JSON.parse(String(input ?? "").replace(/^\uFEFF/, ""));
  } catch (error) {
    return {
      error: `mcp.json isn't valid JSON: ${jsonReason(error.message)}`,
      servers: [],
    };
  }
  if (!plain(data))
    return {
      error: 'mcp.json must be an object like {"mcpServers": {}}.',
      servers: [],
    };
  if (!Object.hasOwn(data, "mcpServers")) return { error: null, servers: [] };
  if (!plain(data.mcpServers))
    return { error: "mcpServers must be an object.", servers: [] };
  const list = Object.assign(Object.create(null), data.mcpServers);
  const names = Object.keys(list).filter(
    (n) => !["__proto__", "constructor", "prototype"].includes(n),
  );
  const servers = names
    .slice(0, MAX_SERVERS)
    .map((name) => entryOf(name, list[name], env ?? {}));
  return {
    error:
      names.length > MAX_SERVERS ? "Only the first 20 servers are used." : null,
    servers,
  };
}

module.exports = { parse, fingerprint, template, NAME };
