const path = require("node:path");

// Servers people can add with one click. Versions are pinned (checked on npm),
// so a package can't change under a server that was trusted. Each preset is
// written into mcp.json like any other entry and stays off until turned on.
const presets = [
  {
    id: "files",
    label: "Files (your Documents folder)",
    about: "Reads and writes files only inside your Documents folder.",
    entry: ({ documents }) => ({
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem@2.5.0", documents],
    }),
  },
  {
    id: "memory",
    label: "Memory",
    about:
      "Lets the AI save notes and recall them later, in a file in Open Dive's folder.",
    entry: ({ userData }) => ({
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-memory@2.2.4"],
      env: { MEMORY_FILE_PATH: path.join(userData, "mcp-memory.jsonl") },
    }),
  },
  {
    id: "browser",
    label: "Browser (Playwright)",
    about:
      "Opens its own Chrome window the AI can read and click. It never sees your saved logins.",
    entry: () => ({
      command: "npx",
      args: ["-y", "@playwright/mcp@0.0.88", "--isolated"],
    }),
  },
];

function preset(id) {
  return presets.find((p) => p.id === id) ?? null;
}

module.exports = { presets, preset };
