const { setTimeout: wait } = require("node:timers/promises");
const { hit } = require("./controls/map");

// Keep the path inside the segment. Overshooting a small toolbar button can
// open a neighbouring menu before the final hit test.
async function glide(
  from,
  to,
  { check, move, slow = false, delay = wait, now = () => performance.now() },
) {
  const dx = to.x - from.x,
    dy = to.y - from.y;
  const d = Math.hypot(dx, dy);
  if (!d) return;
  const ms = Math.round(
    Math.min(
      slow ? 330 : 198,
      (slow ? 68 : 35) + Math.sqrt(d) * (slow ? 7 : 4.7),
    ),
  );
  const frames = Math.max(1, Math.min(Math.ceil(d), Math.round(ms / 12)));
  const start = now();
  let prev = from;
  for (let i = 1; i <= frames; i++) {
    const due = (ms * i) / frames;
    if (i < frames && now() - start > due + 15) continue;
    const pause = start + due - now();
    if (pause > 0) await delay(pause);
    const t = i / frames,
      u = t * t * t * (10 + t * (-15 + 6 * t));
    const p = {
      x: Math.round(from.x + dx * u),
      y: Math.round(from.y + dy * u),
    };
    if (prev.x === p.x && prev.y === p.y) continue;
    await check();
    await move(p);
    prev = p;
  }
}

// An approved click is bound to its original position. An unreviewed one
// may follow the same native button across a reflow. Never trust the text
// alone, switch windows, change state or activate from this routine.
async function followControl(guard, before, step, check) {
  const { target, reviewed } = before;
  const old = target?.control;
  if (!old?.id || !target.window || reviewed || step.visualOnly) return;
  const { signal, observation } = guard;
  const current = () =>
    !signal.aborted &&
    guard.observation === observation &&
    (!observation.window || guard.activeWindow() === observation.window);
  if (!observation || !current()) return;
  await check();
  const frame = await guard.read();
  if (!frame || !current()) return;
  const items = await guard.map();
  await check();
  if (!current()) return;
  const same = items.filter(
    (c) => c.target.window === target.window && c.target.control.id === old.id,
  );
  if (same.length !== 1) return;
  const c = same[0],
    control = c.target.control;
  if (
    control.role !== old.role ||
    control.name !== old.name ||
    control.selected !== old.selected ||
    hit(items, c.x, c.y) !== c ||
    (c.x === step.x && c.y === step.y)
  )
    return;
  if (!(await guard.access.run("matches", c.target)) || !current()) return;
  await check();
  if (!current()) return;
  guard.observation = { frame, window: observation.window, map: items };
  return {
    step: { ...step, x: c.x, y: c.y, ordinalOnly: true },
    before: { ...before, frame, target: c.target },
  };
}

// Re-read the selected control after moving. Corrections are bounded and
// performed only before any click, never by repeating an uncertain input.
async function track(
  guard,
  before,
  step,
  { check, travel, point, delay = wait },
) {
  for (let n = 0; n < 3; n++) {
    await travel(step);
    await delay(22);
    await check();
    const { target } = before;
    if (!target || before.reviewed) return { before, step };
    const at = point();
    if (
      await guard.access.run("matches", at ? { ...target, point: at } : target)
    ) {
      await check();
      return { before, step };
    }
    if (n === 2) break;
    const updated = await followControl(guard, before, step, check);
    if (!updated) break;
    ({ before, step } = updated);
  }
  throw Error(
    "I couldn't keep track of the same control. Nothing was clicked.",
  );
}

function pageWheel(pages, height) {
  if (
    !Number.isFinite(pages) ||
    !pages ||
    Math.abs(pages) > 10 ||
    !Number.isFinite(height) ||
    height < 1
  )
    throw Error("How many pages should I scroll?");
  // Wheel units depend on the target app and OS settings, so this is an
  // estimate of 85% of the usable page per screen, in 120-unit notches.
  return (
    Math.sign(pages) *
    120 *
    Math.min(
      25,
      Math.max(1, Math.round((height * 0.85 * Math.abs(pages)) / 120)),
    )
  );
}

async function clickReload({ reader, move, click, check }) {
  const read = async () => {
    await check();
    const view = await reader.read("reload");
    await check();
    const tabs = view?.tabs?.filter((t) => t.selected);
    if (
      !view?.window ||
      tabs?.length !== 1 ||
      !tabs[0].id ||
      !Array.isArray(view.reload) ||
      view.reload.length !== 2 ||
      !view.reload.every(Number.isInteger)
    )
      throw Error("I couldn't verify the browser's Reload button.");
    return { point: view.reload, window: view.window, tab: tabs[0].id };
  };
  const original = await read();
  await move(original.point);
  const current = await read();
  if (
    current.window !== original.window ||
    current.tab !== original.tab ||
    current.point.some((v, i) => v !== original.point[i])
  )
    throw Error("The browser changed before reload. Nothing was clicked.");
  await check();
  await click(current.point);
  return "Clicked Reload once.";
}
module.exports = { glide, followControl, track, pageWheel, clickReload };
