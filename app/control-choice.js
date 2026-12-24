// A single, short-lived answer to an ambiguous voice request. Reading a
// partial transcript cannot consume a choice. The resolver must confirm all
// original native identities before it may use the requested position.
const direction = {
  left: "left",
  baaya: "left",
  baya: "left",
  बायां: "left",
  बाएं: "left",
  बाएँ: "left",
  बायाँ: "left",
  right: "right",
  daaya: "right",
  daya: "right",
  दायां: "right",
  दाएं: "right",
  दाएँ: "right",
  दायाँ: "right",
  top: "top",
  upar: "top",
  ऊपर: "top",
  bottom: "bottom",
  neeche: "bottom",
  niche: "bottom",
  नीचे: "bottom",
};
class ControlChoice {
  constructor(now = () => performance.now()) {
    this.now = now;
  }
  clear() {
    this.task = null;
    this.fresh = false;
    clearTimeout(this.timer);
  }
  offer(task, choices) {
    this.clear();
    if (
      !Array.isArray(choices) ||
      choices.length < 2 ||
      choices.some((c) => !c?.window || !c.id)
    )
      return false;
    return this.keep({ ...task, choices });
  }
  remember(target, point) {
    this.clear();
    const c = target?.control;
    const label = require("./controls/map").cleanName(c?.name);
    if (!target?.window || !c?.id || !label || !point) return false;
    // Keep just the binding, never a frame or a blind click location.
    return this.keep({
      kind: "target",
      gesture: "click",
      label,
      anchor: {
        window: target.window,
        id: c.id,
        role: c.role,
        name: c.name,
        selected: c.selected,
        x: point.x,
        y: point.y,
      },
    });
  }
  keep(task) {
    this.task = task;
    this.until = this.now() + 15000;
    this.fresh = true;
    this.timer = setTimeout(() => this.clear(), 15000);
    this.timer.unref();
    return true;
  }
  finish() {
    if (!this.fresh) this.clear();
    this.fresh = false;
  }
  match(text) {
    if (!this.task || typeof text !== "string" || this.now() >= this.until)
      return;
    const phrase = text
      .toLowerCase()
      .trim()
      .replace(/[.!?।]+$/u, "")
      .trim();
    if (this.task.anchor) {
      if (
        /^(?:(?:now )?click (?:on )?(?:it|that|this)(?: please)?|(?:ab |अब )?(?:ispe|uspe|is par|us par|is pe|us pe|इसपे|उसपे|इस पर|उस पर|इस पे|उस पे) (?:click|क्लिक)(?: ka?ro| ka?r ?(?:do|de)| करो| कर दो| कर दे)?)$/u.test(
          phrase,
        )
      )
        return { ...this.task };
      return;
    }
    const answer = phrase
      .replace(/^(?:the |us |woh |वो |जो )/u, "")
      .replace(/ (?:one|wala|wale|wali|वाला|वाली|वाले|side)(?: please)?$/u, "");
    if (Object.hasOwn(direction, answer))
      return { ...this.task, position: direction[answer] };
  }
  accept(task) {
    const valid =
      (!task.choices && !task.anchor) ||
      (this.now() < this.until &&
        task.choices === this.task?.choices &&
        task.anchor === this.task?.anchor);
    this.clear();
    return valid;
  }
}
function hoveredControl(items, anchor, point) {
  const matches = items.filter(
    (c) =>
      c.target?.window === anchor.window && c.target.control?.id === anchor.id,
  );
  const c = matches[0]?.target.control;
  if (
    matches.length !== 1 ||
    point.x !== anchor.x ||
    point.y !== anchor.y ||
    c.name !== anchor.name ||
    c.role !== anchor.role ||
    c.selected !== anchor.selected
  )
    throw Error("The hovered control changed. No input was sent.");
  return matches[0];
}
module.exports = { ControlChoice, hoveredControl };
