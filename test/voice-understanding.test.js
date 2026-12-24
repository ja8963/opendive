const test = require("node:test");
const assert = require("node:assert/strict");
const { local, LocalCommands, declinedAction } = require("../app/commands");
const { planRequest } = require("../app/task-plan");
const { desktopRequest } = require("../app/desktop-voice");
const { destinationURL, liveBrowserSpeech } = require("../app/browser-voice");
const { calculation } = require("../app/voice-math");

const direct = (s, platform = "win32") =>
  planRequest(s, platform) || desktopRequest(s, platform);
const parse = (s, platform = "win32") =>
  direct(s, platform) || local(s, "auto", platform);

test("fresh, another and ambiguous spoken tab commands remain distinct", () => {
  for (const platform of ["win32", "darwin"]) {
    for (const phrase of [
      "open a fresh tab",
      "go to a new tab",
      "open another tab",
      "could you please open one more tab",
      "एक और टैब खोल दो",
      "nueva pestaña",
      "ek aur tab khol de",
    ])
      assert.equal(direct(phrase, platform)?.kind, "new_tab", phrase);
    assert.equal(
      direct("please open a fresh tab in Edge", platform).browser,
      "edge",
    );
    for (const phrase of [
      "doosra tab kholo",
      "दूसरा टैब खोल दो",
      "open the second tab",
    ]) {
      const task = direct(phrase, platform);
      assert.equal(task.kind, "clarify", phrase);
      assert.match(task.message, /\?$/);
    }
  }
  assert.equal(direct("click on the second tab").ordinal, 1);
  assert.equal(parse("close the second tab").text, "index:2");
  assert.deepEqual(direct("open a fresh tab and search for tea").destination, {
    site: "google",
    query: "tea",
  });
});
test("direction and strength survive alternate word order and bilingual page units", () => {
  for (const phrase of [
    "scroll this page down a little",
    "thoda sa page neeche kar do",
    "इस पेज को थोड़ा नीचे कर दो",
    "scroll down slightly",
    "scroll the page a bit",
  ])
    assert.equal(parse(phrase)?.dy, 200, phrase);
  for (const [pages, phrase] of [
    [0.5, "scroll down half a page"],
    [-0.5, "आधा पेज ऊपर स्क्रॉल कर दो"],
    [-2, "scroll up two pages"],
    [2, "do page neeche scroll kar do"],
    [-3, "scroll 3 pages up"],
    [1, "go down a full page"],
  ]) {
    assert.deepEqual(
      direct(phrase),
      { kind: "scroll", pages, dy: pages * 600 },
      phrase,
    );
  }
  assert.equal(parse("scroll up 200").dy, -200);
  assert.equal(
    direct("open a new tab and scroll down half a page").steps.at(-1).pages,
    0.5,
  );
  for (const phrase of [
    "up",
    "scroll down a few pages",
    "scroll down 200 pages",
    "scroll two pages",
    "scroll up down",
    "half the text",
    "scroll down one page and delete file",
  ])
    assert.notEqual(parse(phrase)?.kind, "scroll", phrase);
});
test("follow-ups reuse a recent scroll amount without replaying other inputs", () => {
  let now = 0;
  const history = new LocalCommands(() => now);
  history.completed({ action: "click" });
  assert.equal(history.peek("scroll again"), undefined);
  history.completed({ action: "scroll", dy: -900 });
  assert.equal(history.peek("again"), undefined);
  assert.equal(history.peek("scroll again").dy, -900);
  assert.equal(history.peek("fir se scroll karo").dy, -900);
  assert.equal(history.peek("thoda aur").dy, -200);
  now = 15000;
  assert.equal(history.peek("scroll again"), undefined);
});
test("browser media and reload requests need an explicit, complete intent", () => {
  for (const [op, phrases] of [
    [
      "reload",
      [
        "reload",
        "refresh this page",
        "is page ko refresh kar do",
        "पेज रिफ्रेश करो",
      ],
    ],
    [
      "pause",
      [
        "pause the video",
        "video rok do",
        "वीडियो रोक दो",
        "is video ko pause kar do",
      ],
    ],
    [
      "play",
      [
        "play the video",
        "resume this video",
        "ye video chala do",
        "वीडियो चलाओ",
      ],
    ],
    ["mute", ["mute the video", "video mute karo", "वीडियो म्यूट कर दो"]],
    [
      "unmute",
      ["unmute this video", "video ko unmute kar do", "वीडियो अनम्यूट करो"],
    ],
  ])
    for (const phrase of phrases)
      assert.deepEqual(direct(phrase), { kind: "browser_control", op }, phrase);
  for (const phrase of [
    "pause",
    "resume",
    "mute",
    "stop",
    "mute Open Dive",
    "video band karo",
    "don't play the video",
    "open a video",
    "pause it",
    "refresh my bank account",
    "when I say reload",
    "pause video and send mail",
  ])
    assert.notEqual(direct(phrase)?.kind, "browser_control", phrase);
  assert.equal(direct("play the first video").ordinal, 0);
  assert.equal(direct(liveBrowserSpeech("Paws the video.")).op, "pause");
  assert.equal(liveBrowserSpeech("pose it"), "pose it");
  assert.equal(
    liveBrowserSpeech("write pose the video"),
    "write pose the video",
  );
  assert.equal(
    direct("refresh the page then scroll down").steps[0].op,
    "reload",
  );
  if (["win32", "darwin"].includes(process.platform)) {
    const localCommands = new LocalCommands();
    assert.equal(localCommands.complete("naye tab khol lo"), true);
    assert.equal(localCommands.complete("pause the video"), true);
    assert.equal(localCommands.complete("pause"), false);
  }
});
test("named hover preserves the visible control, gesture and optional position", () => {
  for (const [phrase, label, position] of [
    ["hover over the Save button", "save"],
    ["Save button par mouse le jao", "save"],
    ["Search button par mouse le jao", "search"],
    ["mouse ko Save button pe le jao", "save"],
    ["माउस को सेव बटन पर ले जाओ", "सेव"],
    ["hover over the Save button on the right", "save", "right"],
    ["बाएं वाले सेव बटन पर माउस ले जाओ", "सेव", "left"],
    ["bottom Connect button pe cursor rakho", "connect", "bottom"],
    ["Move the pointer to the left Save button", "save", "left"],
    ["कनेक्ट वाले बटन पर माउस ले जाओ", "कनेक्ट"],
  ]) {
    const task = direct(phrase);
    assert.equal(task?.kind, "target", phrase);
    assert.equal(task.label, label, phrase);
    assert.equal(task.gesture, "move", phrase);
    assert.equal(task.position, position, phrase);
    assert.equal(task.goal, undefined);
  }
  const upper = direct("top Connect button pe click kar do");
  assert.deepEqual(upper, {
    kind: "target",
    gesture: "click",
    label: "connect",
    role: "button",
    position: "top",
    goal: true,
  });
  assert.equal(
    direct("Test Connect wale button pe click kar do").label,
    "test connect",
  );
  assert.equal(direct("konekt pe click karo").label, "konekt");
  assert.equal(direct("Search button par click kar do").gesture, "click");
  assert.equal(direct("Click the button labeled Submit").label, "submit");
  assert.equal(direct("Connect pe right click karo").gesture, "right_click");
  assert.equal(direct("double click on Save").gesture, "double_click");
  for (const phrase of [
    "click on the left",
    "click on the top button",
    "click Save or Send",
    "hover over the button",
    "save button par mouse le jao mat karo",
    "hover over it",
    "click top left Connect button",
    "click Save instead of Send",
    "search for button par click karo",
    "hover over Save\nclick Send",
  ])
    assert.equal(direct(phrase), undefined, phrase);
});
test("a Maps lookup has exactly one escaped query and no extra actions", () => {
  for (const text of [
    "search coffee & chai on Maps",
    "find coffee & chai in google maps",
    "maps pe coffee & chai search karo",
    "new tab mein maps par coffee & chai search kar do",
  ]) {
    const task = direct(text);
    assert.equal(task.kind, "new_tab", text);
    assert.equal(
      destinationURL(task.destination),
      "https://www.google.com/maps/search/?api=1&query=coffee%20%26%20chai",
    );
  }
  assert.equal(direct("गूगल मैप्स पर चाय सर्च करो").destination.query, "चाय");
  for (const t of [
    "search for on maps",
    "search coffee on maps and click send",
    "search phone on Maps then download",
    "type search coffee on Maps",
    "don't search coffee on Maps",
    "search coffee on Maps\nclick Connect",
  ])
    assert.equal(direct(t)?.destination, undefined, t);
});
test("only explicit, bounded arithmetic can produce a calculator action", () => {
  for (const [text, expression, result, show] of [
    ["open calculator and multiply 23 by 7", "23*7", "161", true],
    ["open the calculator and search 30 plus 44", "30+44", "74", true],
    ["calculator khol ke 23 ko 7 se multiply karo", "23*7", "161", true],
    ["कैलकुलेटर में २३ को ७ से गुणा करो", "23*7", "161", true],
    ["calculator mein paanch aur nau jodo", "5+9", "14", true],
    ["divide one hundred by four", "100/4", "25", false],
    ["subtract eighteen from fifty six", "56-18", "38", false],
    ["add two hundred and fifty and seventy five", "250+75", "325", false],
    ["calculate 2 × 9", "2*9", "18", false],
    ["open calculator and multiply -23 by 7", "-23*7", "-161", false],
    ["what is negative five minus negative three", "-5-(-3)", "-2", false],
  ])
    assert.deepEqual(
      direct(text),
      { kind: "calculation", expression, result, show },
      text,
    );
  assert.equal(direct("open calculator and divide 7 by zero").kind, "clarify");
  for (const phrase of [
    "click 8 plus 7",
    "type 2+2",
    "123-456",
    "12/07",
    "1-2-3",
    "calculate 10000 * 8",
    "multiply 2 by 4 and open Chrome",
    "phone 4 plus 3",
    "call +44 512",
    "what is 1/0 +2",
    "calculate 2+2; press enter",
    "send 5 minus 2 to my friend",
    "3**9",
    "open calculator and multiply two by two on my phone",
    "open calculator and search for email",
    "what is this.constructor()",
  ])
    assert.equal(calculation(phrase), undefined, phrase);
});
test("negated speech never triggers the recognized request or an early action", () => {
  for (const t of [
    "do not hover over Save",
    "don't reload",
    "please don't mute the video",
    "never pause the video",
    "scroll mat karo",
    "video ko मत चलाओ",
    "naya tab mat kholna",
    "don't scroll down and open a tab",
  ]) {
    assert.equal(declinedAction(t), true, t);
    assert.equal(direct(t), undefined, t);
  }
  for (const phrase of [
    "type refresh the page",
    "type mute the video",
    "type hover over Save button",
    "type open a fresh tab",
    "type 3 plus 8",
  ])
    assert.equal(parse(phrase).action, "type", phrase);
});
