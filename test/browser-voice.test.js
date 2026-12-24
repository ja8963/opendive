const test = require("node:test");
const assert = require("node:assert/strict");
const { local } = require("../app/commands");
const { planRequest } = require("../app/task-plan");
const { desktopRequest } = require("../app/desktop-voice");
const { destinationURL, liveBrowserSpeech } = require("../app/browser-voice");
const { navigateTab } = require("../app/browser-tabs");
function parse(text, platform = "win32") {
  return (
    planRequest(text, platform) ||
    desktopRequest(text, platform) ||
    local(text, "auto", platform)
  );
}
test("a whole spoken scroll defaults down and honors explicit direction and amount", () => {
  for (const [dy, phrases] of [
    [
      600,
      [
        "scroll kar do",
        "scroll karo",
        "scroll kr do",
        "scroll kro",
        "scroll",
        "स्क्रॉल कर दो",
        "page ko neeche scroll kar do",
        "please scroll down",
      ],
    ],
    [
      -600,
      [
        "upar scroll kardo",
        "स्क्रोल ऊपर कर दो",
        "scroll up",
        "ऊपर की तरफ स्क्रॉल करो",
      ],
    ],
    [200, ["thoda sa scroll kar do", "थोड़ा नीचे स्क्रोल कर दो", "scroll a bit"]],
    [-1200, ["zyada upar scroll karo", "scroll up a lot"]],
  ])
    for (const phrase of phrases) assert.equal(parse(phrase)?.dy, dy, phrase);
  for (const phrase of [
    "please don't scroll",
    "scroll mat karo",
    "scroll up down",
    "type scroll",
    "scroll scroll",
    "click scroll",
    "scroll kar do aur delete karo",
  ])
    assert.notEqual(parse(phrase)?.action, "scroll", phrase);
});
test("new tabs accept Hindi, Hinglish and mixed script without swallowing a follow-up", () => {
  for (const platform of ["win32", "darwin"]) {
    for (const text of [
      "Naye tab khol lo",
      "नई टैब खोल दो।",
      "नये tab खोल लो",
      "new tab open kardo",
      "ek naya tab khol do",
    ]) {
      assert.equal(parse(text, platform)?.kind, "new_tab", text);
    }
    for (const [text, url] of [
      ["naye tab mein jaake YouTube kholo", "https://www.youtube.com/"],
      ["नये टैब में जाकर यूट्यूब खोल दो", "https://www.youtube.com/"],
      [
        "नया टैब खोलकर गूगल पर मौसम सर्च करो",
        "https://www.google.com/search?q=" + encodeURIComponent("मौसम"),
      ],
      [
        "Naya tab khol ke YouTube par lofi music search karo",
        "https://www.youtube.com/results?search_query=lofi%20music",
      ],
      [
        "Open a new tab and search for coffee",
        "https://www.google.com/search?q=coffee",
      ],
      [
        "naye tab mein jaakar Google par weather search karo",
        "https://www.google.com/search?q=weather",
      ],
      ["open github in a new tab", "https://github.com/"],
      ["naye tab mein example.com kholo", "https://example.com/"],
      [
        "search for coffee in a new tab",
        "https://www.google.com/search?q=coffee",
      ],
      [
        "Open a new tab, and search YouTube for coffee",
        "https://www.youtube.com/results?search_query=coffee",
      ],
    ])
      assert.equal(
        destinationURL(parse(text, platform)?.destination),
        url,
        text,
      );
  }
  assert.equal(parse("Edge mein naye tab mein Gmail kholo").browser, "edge");
  assert.equal(parse("naye tab mein jaake ye kar do").kind, "clarify");
  assert.deepEqual(
    parse("new tab khol ke scroll kar do").steps.map((s) => s.kind),
    ["new_tab", "local"],
  );
  for (const phrase of [
    "naya tab kholo aur YouTube kholo aur scroll kar do",
    "naye tab mein jaake YouTube kholo aur phir scroll kar do",
    "open a new tab and search for coffee and scroll down",
  ]) {
    const plan = parse(phrase);
    assert.equal(plan.kind, "plan", phrase);
    assert.equal(plan.steps.length, 2);
    assert.equal(
      plan.steps[0].destination.site,
      phrase.includes("coffee") ? "google" : "youtube",
    );
    assert.equal(plan.steps[1].step.dy, 600);
  }
  assert.equal(
    parse("open a new tab and search for coffee and click send")?.destination,
    undefined,
  );
});
test("dictation, negation, fragments and arbitrary protocols cannot trigger automatic navigation", () => {
  for (const text of [
    "type new tab mein YouTube kholo",
    "don't open YouTube in a new tab",
    "new tab mein jaake mail mat kholo",
    "new tab mein jaake",
    "naye tab mein javascript:alert(1) kholo",
    "open file:///test in a new tab",
    "new tab mein Google kholo aur delete karo",
    "new tab mein https://user@example.com kholo",
  ]) {
    assert.ok(!parse(text)?.destination, text);
  }
  assert.equal(liveBrowserSpeech("NetApp call low."), "new tab");
  assert.equal(
    liveBrowserSpeech("type NetApp call low."),
    "type NetApp call low.",
  );
  assert.equal(liveBrowserSpeech("Scroll cardu."), "scroll down");
  assert.equal(liveBrowserSpeech("Scroll card."), "scroll down");
  assert.equal(liveBrowserSpeech("scroll card you"), "scroll down");
  assert.equal(
    liveBrowserSpeech("type scroll card you"),
    "type scroll card you",
  );
  assert.equal(liveBrowserSpeech("NetApp kholo"), "NetApp kholo");
});
test("navigation needs the same window, selected tab and focused address field before Enter", async () => {
  const view = {
    window: "w",
    tabs: [{ id: "one", selected: true, name: "New Tab" }],
  };
  for (const mode of [
    "ok",
    "other tab",
    "no address",
    "new window",
    "changed field",
    "no navigation",
    "loading",
  ]) {
    const events = [];
    let reads = 0;
    const context = {
      reader: {
        read: async () => {
          const i = ++reads;
          const page = i > 2 && mode === "ok";
          return {
            window: mode === "new window" ? "other" : "w",
            address:
              mode === "no address"
                ? null
                : mode === "changed field" && i > 1
                  ? "second"
                  : "first",
            tabs: [
              {
                id: i > 1 && mode === "other tab" ? "two" : "one",
                selected: true,
                name: page
                  ? "YouTube"
                  : mode === "loading"
                    ? "Loading..."
                    : "New Tab",
              },
            ],
          };
        },
      },
      check: () => {},
      delay: () => {},
      type: (text) => events.push(text),
      enter: () => events.push("enter"),
    };
    const result = navigateTab(view, { site: "youtube" }, context);
    if (mode === "ok") assert.match(await result, /opened in a new tab/);
    else await assert.rejects(result);
    assert.deepEqual(
      events,
      ["no address", "new window"].includes(mode)
        ? []
        : ["other tab", "changed field"].includes(mode)
          ? ["https://www.youtube.com/"]
          : ["https://www.youtube.com/", "enter"],
      mode,
    );
  }
});
