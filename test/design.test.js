const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const current = require("../scripts/design");

// The dashboard, floating bar and review styles keep their counts of raw
// colors, text sizes and corners. New files get zero.
test("Open Dive styles gain no raw colors, text sizes or corners", () => {
  const allowed = {
    "bar.css": 3,
    "brand.css": 29,
    "island.css": 19,
    "dashboard.css": 63,
    "overlay.html": 3,
    "pulse.css": 22,
    "controls/review.css": 25,
  };
  const folder = path.join(current.root, "app");
  for (const file of fs.readdirSync(folder, { recursive: true })) {
    if (!/\.(css|html)$/.test(file) || file === "tokens.css") continue;
    const name = file.replaceAll("\\", "/");
    const actual = current.raw(
      fs.readFileSync(path.join(folder, file), "utf8"),
    );
    assert.equal(
      actual,
      allowed[name] ?? 0,
      name +
        " changed its raw style count. Prefer design tokens and lower the budget when possible.",
    );
  }
});
test("README links this project's releases and only files that exist", () => {
  const page = fs.readFileSync(path.join(current.root, "README.md"), "utf8");
  assert.ok(page.includes("https://github.com/ja8963/OpenDive/releases"));
  assert.match(page, /\[MIT License\]\(LICENSE\)/);
  for (const [, target] of page.matchAll(/(?:\]\(|src=")([^)"#:]+)(?:#[^)"]*)?[)"]/g))
    assert.ok(fs.existsSync(path.join(current.root, target)), target);
});
