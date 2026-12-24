// These decisions are made exclusively from the user's named local request
// and the foreground accessibility map. Never change a model's coordinates
// or an OCR-only match using an approximate spelling.
const { cleanName, labelText } = require("./map");
const { named } = require("./cost");

// Limit corrections to common navigation controls. A generic edit distance
// would also convert unrelated words such as "concert" or "contact" to Connect.
const variants = new Map([
  [
    "connect",
    [
      "konnect",
      "konekt",
      "koneckt",
      "conekt",
      "con nect",
      "कनेक्ट",
      "कनेक्त",
      "कनैक्ट",
      "कनेकट",
    ],
  ],
  ["disconnect", ["dis connect", "डिसकनेक्ट"]],
  ["settings", ["setting", "सेटिंग", "सेटिंग्स"]],
  ["search", ["सर्च", "खोजें"]],
  ["next", ["नेक्स्ट", "अगला"]],
  ["previous", ["पिछला"]],
  ["home", ["होम"]],
  ["back", ["बैक", "वापस"]],
  ["help", ["हेल्प", "सहायता"]],
]);
const aliases = new Map();
for (const [word, names] of variants) {
  for (const name of names) aliases.set(name, word);
  if (word.length < 6) continue;
  for (let i = 1; i < word.length; i++) {
    // Accept one omitted repeated letter or a swapped pair inside a term.
    if (word[i] === word[i - 1])
      aliases.set(word.slice(0, i) + word.slice(i + 1), word);
    else if (i > 1 && i < word.length - 1)
      aliases.set(
        word.slice(0, i - 1) + word[i] + word[i - 1] + word.slice(i + 1),
        word,
      );
  }
}
const roleNames = new Map([
  ["बटन", "button"],
  ["टैब", "tab"],
  ["लिंक", "link"],
]);
function details(label, role) {
  const full = labelText(label);
  const suffix =
    /^(.+?) (?:wal[aei] |वाल[ेाी] )?(button|tab|link|field|switch|checkbox|radio|menuitem|बटन|लिंक|टैब)$/u.exec(
      full,
    );
  const type = suffix && (roleNames.get(suffix[2]) || suffix[2]);
  return { name: suffix?.[1] || full, full, role: role || type };
}
// A short follow-up ("the left one") refers to the entire set we offered.
// If one button disappears, its neighbour must never inherit that choice.
// Keep only opaque native identities across turns, not labels or screen data.
function verifyChoices(items, choices) {
  if (choices === undefined || !items.length) return;
  const window = items[0].target?.window;
  const ids = new Set(items.map((c) => c.target?.control?.id));
  if (
    !window ||
    !Array.isArray(choices) ||
    choices.length !== items.length ||
    ids.size !== items.length ||
    !items.every((c) => c.target?.window === window) ||
    !choices.every((c) => c?.window === window && c.id && ids.delete(c.id))
  ) {
    const err = Error(
      "The available controls changed. Please name the control again.",
    );
    err.code = "STALE_CONTROL_CHOICES";
    throw err;
  }
}
function choose(items, position, choices) {
  verifyChoices(items, choices);
  if (items.length <= 1) return items[0];
  if (position && ["left", "right", "top", "bottom"].includes(position)) {
    const horizontal = position === "left" || position === "right";
    const axis = horizontal ? "x" : "y",
      edge = horizontal ? "left" : "top",
      span = horizontal ? "w" : "h";
    const reverse = position === "right" || position === "bottom";
    const [first, ...others] = [...items].sort((a, b) =>
      reverse ? b[axis] - a[axis] : a[axis] - b[axis],
    );
    // A tiny center offset between two stacked buttons is not "on the right".
    if (
      others.every((c) =>
        reverse
          ? c[edge] + c[span] <= first[edge]
          : first[edge] + first[span] <= c[edge],
      )
    )
      return first;
  }
  const err = Error(
    "Multiple controls have that name. Which one should I use? Say left, right, top or bottom.",
  );
  err.code = "AMBIGUOUS_CONTROL";
  if (items.every((c) => c.target?.window && c.target.control?.id))
    err.choices = items.map((c) => ({
      window: c.target.window,
      id: c.target.control.id,
    }));
  throw err;
}
function spokenControl(items, task, smart) {
  const text = cleanName(task.label);
  if (!text) return;
  const { name, role, full } = details(text, task.role);
  let exact = items.filter((c) => {
    const actual = labelText(c.name);
    return (
      (actual === full && (!task.role || task.role === c.role)) ||
      (role === c.role && (actual === name || actual === name + " " + role))
    );
  });
  // A search field and the Search button often share a name.
  if (exact.length > 1 && !role && exact.some((c) => c.role !== "field"))
    exact = exact.filter((c) => c.role !== "field");
  if (exact.length) return choose(exact, task.position, task.choices);
  if (!smart || named(text)) return;
  // Device names often precede the button verb. Preserve every word of
  // that prefix and correct only the final word, e.g. "Desk Konekt".
  const at = name.lastIndexOf(" ") + 1;
  const suffix = aliases.get(name.slice(at));
  const canonical = aliases.get(name) || (suffix && name.slice(0, at) + suffix);
  if (!canonical) return;
  // No substring matching, no risky actions, no crossing roles.
  const matches = items.filter(
    (c) =>
      ["button", "menuitem", "link"].includes(c.role) &&
      (!role || role === c.role) &&
      labelText(c.name) === canonical &&
      !named(c.name),
  );
  return choose(matches, task.position, task.choices);
}

// Treat a hotkey as a decoration only on a known player label and only for
// its own command. "Unmute microphone" must never become "Unmute video".
const opposites = {
  pause: "play",
  play: "pause",
  mute: "unmute",
  unmute: "mute",
};
function mediaName(text) {
  const name = labelText(text).replace(/ button$/, "");
  if (/^(?:चलाएं|चलाएँ|प्ले करें) \(k\)$/u.test(name)) return "play";
  if (/^(?:रोकें|विराम दें|पॉज़ करें) \(k\)$/u.test(name)) return "pause";
  if (/^म्यूट करें \(m\)$/u.test(name)) return "mute";
  if (/^(?:अनम्यूट करें|आवाज़ चालू करें) \(m\)$/u.test(name)) return "unmute";
  return (
    /^(play|pause)(?: (?:video|player))?(?: \(k\))?$/.exec(name)?.[1] ||
    /^(mute|unmute)(?: (?:video|player))?(?: \(m\))?$/.exec(name)?.[1]
  );
}
function mediaControl(items, task) {
  const goal = task.label;
  if (!Object.hasOwn(opposites, goal)) return;
  const candidates = items.filter(
    (c) => c.role === "button" && mediaName(c.name),
  );
  const matches = candidates.filter((c) => {
    const action = mediaName(c.name);
    if (action !== goal && action !== opposites[goal]) return false;
    if (!/^(?:un)?mute(?: button)?$/.test(labelText(c.name))) return true;
    // A bare audio button can belong to a call. Require nearby playback.
    return candidates.some(
      (p) =>
        /^(?:play|pause)$/.test(mediaName(p.name)) &&
        p.target.window === c.target.window &&
        Math.abs(p.x - c.x) < 200 &&
        Math.abs(p.y - c.y) < 55,
    );
  });
  const item = choose(matches, task.position, task.choices);
  if (item) return { item, satisfied: mediaName(item.name) !== goal };
}
module.exports = {
  spokenControl,
  mediaControl,
  mediaName,
  choose,
  verifyChoices,
};
