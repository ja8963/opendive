// Interactive Windows smoke check. Only operate on this process's temporary
// Chrome profile and only while its synthetic pages have foreground focus.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { setTimeout: wait } = require("node:timers/promises");
if (!process.versions.electron)
  require("koffi")
    .load("user32.dll")
    .func("void *SetThreadDpiAwarenessContext(intptr_t)")(-4);
const driver = require("../app/native");
const owner = require("koffi")
  .load("user32.dll")
  .func("uint32_t GetWindowThreadProcessId(void *, _Out_ uint32_t *)");
async function smoke(count, voice, newTabOnly = false) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "DashboardTabs-"));
  const prefix = path.basename(profile);
  const pages = Array.from({ length: count }, (_, i) => {
    const file = path.join(profile, String(i) + ".html");
    fs.writeFileSync(
      file,
      "<style>body{min-height:4000px}</style><script>let lastY=0;addEventListener('scroll',()=>{if(scrollY>0&&!document.title.includes(' scrolled'))document.title+=' scrolled';if(scrollY<lastY&&!document.title.includes(' upward'))document.title+=' upward';lastY=scrollY})</script><title>" +
        prefix +
        "-" +
        i +
        `</title><h1>Open Dive isolated test</h1>
        <style>button{font-size:19px;padding:12px;margin:16px}</style>
        <button onmouseenter="if(!this.dataset.once){this.dataset.once='y';document.title+=' hovered'}" onclick="document.title+=' wrong'">Save</button>
        <button id="moving" onclick="document.title+=' clicked';this.innerText='Connected'">Connect</button>
        <button onclick="document.title+=' paused';this.innerText='Play (k)'">Pause (k)</button>
        <button onclick="document.title+=' muted';this.innerText='Unmute (m)'">Mute (m)</button>
        <div style="margin-top:110px">
          <button onmouseenter="if(document.title.includes(' muted'))document.title+=' left-review'" onclick="document.title+=' wrong'">Review</button>
          <button onmouseenter="if(document.title.includes(' muted'))document.title+=' right-review'" onclick="document.title+=' selected-review';this.innerText='Reviewed'">Review</button>
        </div>
        <div role='tablist'><div role='tab'><button>Close</button><button>New tab</button><button onclick="document.title+=' wrong'">Reload</button></div></div>
        <script>
        if(performance.getEntriesByType("navigation")[0].type==="reload")document.title+=" refreshed";
        moving.addEventListener("mouseenter",()=>{
          if(!document.title.includes(" hovered")||document.title.includes(" shifted"))return;
          moving.style.transform="translateY(92px)";
          document.title+=" shifted";
        });
        </script>`,
    );
    return pathToFileURL(file).href;
  });
  const chrome = spawn(
    path.join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe"),
    [
      "--user-data-dir=" + profile,
      "--no-first-run",
      "--disable-sync",
      "--disable-background-networking",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-component-update",
      ...pages,
    ],
    { stdio: "ignore" },
  );
  const reader = require("../app/controls/windows").tabReader();
  function focused() {
    const pid = [0];
    return (
      owner(driver.active(), pid) &&
      pid[0] === chrome.pid &&
      chrome.exitCode === null
    );
  }
  try {
    console.log(prefix);
    reader.prepare();
    // Wait for this profile, even when Chrome launched behind the dashboard.
    const desktop = new (require("../app/desktop-state").Desktop)();
    for (let i = 0; i < 50; i++) {
      await wait(200);
      if (focused()) {
        await wait(700);
        if (focused()) break;
      }
      const mine = (await desktop.fresh()).find((win) => {
        const pid = [0];
        return (
          win.title.includes(prefix) &&
          owner(BigInt(win.id), pid) &&
          pid[0] === chrome.pid &&
          chrome.exitCode === null
        );
      });
      if (mine) await desktop.focus(mine);
    }
    if (!focused()) throw Error("Test window not focused");
    console.time("read");
    const view = await reader.read();
    console.timeEnd("read");
    const assert = require("node:assert/strict");
    assert.equal(view?.tabs.length, pages.length);
    assert.ok(view.tabs.every((t) => t.name.includes(prefix)));
    const { closeTabs } = require("../app/browser-tabs");
    const check = () => {
      assert.ok(focused(), "Test window no longer active");
      assert.ok(!driver.typing(), "Keyboard in use");
      assert.ok(!driver.pressing(), "Mouse button held");
    };
    const handle = driver.active();
    const context = {
      windowClosed: () => !driver.isWindow(handle),
      reader: {
        read: async (...args) => {
          const v = await reader.read(...args);
          assert.ok(v?.tabs.every((t) => t.name.includes(prefix)));
          return v;
        },
      },
      check,
      move: ([x, y]) => {
        check();
        driver.move({ x, y });
      },
      click: ([x, y]) => {
        check();
        driver.click({ x, y }, "left", 1);
      },
    };
    if (newTabOnly) {
      const { openTab } = require("../app/browser-tabs");
      if (voice) {
        const expectTitle = async (pattern) => {
          let title;
          for (let i = 0; i < 16; i++) {
            check();
            const active = (await reader.read())?.tabs.find((t) => t.selected);
            title = active?.name || "";
            assert.ok(!title.includes(" wrong"), "Wrong control");
            if (title.includes(prefix) && pattern.test(title)) return;
            await wait(85);
          }
          assert.match(title, pattern);
        };
        await voice("hover", check, view.tabs.find((t) => t.selected).header);
        await expectTitle(/ hovered/);
        await voice("named_click", check);
        await expectTitle(/ shifted clicked/);
        check();
        const changed = await reader.read();
        assert.equal(
          changed.tabs.find((t) => t.selected).name.split(" clicked").length,
          2,
        );
        console.log("Named control clicked exactly once on synthetic page");
        await voice("pause", check);
        await voice("pause_again", check);
        await voice("mute", check);
        await expectTitle(/ clicked paused muted(?:$| - )/);
        console.log(
          "Hover, moving target, pause, already paused and mute verified",
        );
        await voice("choose", check);
        await voice("choose_right", check);
        await expectTitle(/ right-review/);
        console.log(
          "Verified an ambiguous name waited for the spoken side before hover",
        );
        await voice("follow_click", check);
        await expectTitle(/ right-review selected-review/);
        console.log("Follow-up clicked the same right-hand control once");
        await voice("reload", check);
        await expectTitle(/ refreshed/);
        console.log("Browser reload verified without pressing a shortcut");
        await voice("scroll", check);
        let moved = false;
        for (let i = 0; i < 10 && !moved; i++) {
          await wait(100);
          check();
          const active = (await reader.read()).tabs.find((tab) => tab.selected);
          moved = active?.name.includes(" refreshed scrolled");
        }
        assert.ok(moved, "Scroll did not move the selected test page");
        console.log("Real scroll verified on the selected Chrome page");
        await wait(300);
        await voice("scroll_up", check);
        let up = false;
        for (let i = 0; i < 12 && !up; i++) {
          await wait(100);
          check();
          up = (await reader.read()).tabs
            .find((t) => t.selected)
            ?.name.includes(" upward");
        }
        assert.ok(up, "Scroll up did not move the selected test page");
        console.log("Real upward scroll verified");
      }
      const opened = voice
        ? await voice("new_tab", check)
        : await openTab({ ...context, reader });
      console.log(opened);
      check();
      const after = await reader.read();
      assert.equal(after.tabs.length, pages.length + 1);
      assert.ok(
        after.tabs.some(
          (tab) => tab.selected && !view.tabs.some((old) => old.id === tab.id),
        ),
      );
      console.log("Verified a new selected tab in an isolated browser");
      if (voice) {
        const type = driver.type;
        let typed = "";
        const expected = "https://www.google.com/search?q=weather%20test";
        // Substitute a temporary file only at the native input boundary.
        // The browser receives no external query, and its tab title proves
        // whether the requested navigation reached the new tab.
        driver.type = (chunk) => {
          check();
          typed += chunk;
          assert.ok(expected.startsWith(typed), "Unexpected search address");
          if (typed === expected) type(pages[0]);
        };
        try {
          await voice("search_tab", check);
          assert.equal(typed, expected);
          check();
          const navigated = await reader.read();
          assert.equal(navigated.tabs.length, pages.length + 2);
          const page = navigated.tabs.find((t) => t.selected);
          assert.ok(!after.tabs.some((t) => t.id === page.id));
          assert.ok(page.name.includes(prefix + "-0"));
          console.log("New-tab search URL and offline navigation verified");
        } finally {
          driver.type = type;
        }
      }
      return;
    }
    let expected = pages.length;
    for (const text of ["current", "index:2", "count:2", "others", "all"]) {
      check();
      const before = await reader.read();
      const active = before.tabs.find((t) => t.selected);
      const wanted = text === "index:2" ? before.tabs[1] : active;
      console.time(text);
      const result = voice
        ? await voice(text, check)
        : await closeTabs({ text }, context);
      console.timeEnd(text);
      console.log(result);
      if (text === "all") {
        assert.equal(context.windowClosed(), true);
        break;
      }
      expected =
        text === "others" ? 1 : expected - (text === "count:2" ? 2 : 1);
      check();
      const after = await reader.read();
      assert.equal(after.tabs.length, expected);
      assert.equal(
        after.tabs.some((t) => t.name === wanted.name),
        text === "others",
      );
    }
  } finally {
    reader.stop();
    if (chrome.exitCode === null) chrome.kill();
    await wait(600);
    if (
      path.dirname(fs.realpathSync(profile)) === fs.realpathSync(os.tmpdir()) &&
      /^DashboardTabs-[\w-]+$/.test(prefix)
    )
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
module.exports = smoke;
if (require.main === module)
  smoke(
    Number(process.argv[2]) || 6,
    undefined,
    process.argv.includes("--new-tab"),
  ).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
