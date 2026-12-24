// A whole-utterance grammar keeps instructions embedded in dictation or
// searches out of the fast path. Directions and units may be code-switched.
const pageSizes = new Map(
  [
    [0.5, "half aadha adha aadhi adhi आधा आधी"],
    [1, "a one 1 ek १ एक"],
    [2, "two 2 do २ दो"],
    [3, "three 3 teen ३ तीन"],
    [4, "four 4 char chaar ४ चार"],
    [5, "five 5 paanch panch ५ पांच पाँच"],
  ].flatMap(([n, words]) => words.split(" ").map((w) => [w, n])),
);
function pageScroll(phrase) {
  // Require a unit. Plain "scroll up 200" is the existing pixel command.
  const words = phrase
    .replace(/\bhalf (?:of )?(?:a |the )?/, "half ")
    .replace(/\b(full|whole) (?=pages?\b)/, "")
    .replace(/\bby (?=\S)/, "")
    .split(" ");
  if (words.length < 3 || words.length > 4) return;
  const verb = words.findIndex((w) => ["scroll", "go", "move"].includes(w));
  if (verb !== -1) words.splice(verb, 1);
  const dir = words.findIndex((w) => w === "up" || w === "down");
  if ((dir !== 0 && dir !== 2) || words.length !== 3) return;
  const sign = words.splice(dir, 1)[0] === "up" ? -1 : 1;
  if (
    !pageSizes.has(words[0]) ||
    !/^(?:pages?|screens?|पेज|स्क्रीन)$/u.test(words[1])
  )
    return;
  const pages = sign * pageSizes.get(words[0]);
  return { action: "scroll", pages, dy: pages * 600 };
}
function wheelCommand(text) {
  if (typeof text !== "string" || text.length > 200) return;
  const phrase = text
    .replace(/[।.!?]+$/u, "")
    .replace(/^(?:(?:please|zara|bhai|ab|ज़रा|जरा|भाई|अब)[, ]+)+/u, "")
    .replace(
      / (?:please|ka?ro|ka?r ?(?:do|de|lo|dena|dijiye)|करो|कर ?(?:दो|दे|लो|दीजिए)|करना)$/u,
      "",
    )
    .replace(/ (?:ki taraf|की तरफ|की ओर)(?= |$)/u, "")
    .replace(/(?:स्क्रॉल|स्क्रोल|स्क्रौल|स्करोल|स्करॉल)/gu, "scroll")
    .replace(/(?:थोड़ा|थोड़ा|थोडा)(?: सा)?/gu, "thoda")
    .replace(/(^| )(?:नीचे|डाउन|neeche|niche|neechay|nichey)(?= |$)/gu, "$1down")
    .replace(/(^| )(?:ऊपर|उपर|अप|upar|oopar)(?= |$)/gu, "$1up")
    .replace(
      /\bscroll (?:it|this|the|this page|the page|this screen|the screen) (?=up|down)/,
      "scroll ",
    )
    .replace(
      /(?:^| )(?:thoda sa|thoda|thora|a little bit|a little|a bit|a touch|slightly|थोड़ी)(?= |$)/u,
      " small",
    )
    .replace(/(?:^| )(?:zyada|jyada|a lot|ज्यादा|ज़्यादा)(?= |$)/u, " large")
    .trim();
  const page = pageScroll(phrase);
  if (page) return page;
  const subject =
    /(?:^| )(?:(?:is|ye|iss|the|this|इस|ये|यह) )?(?:page|screen|पेज|स्क्रीन)(?: ko| को)?(?= |$)/u;
  // "Thoda sa page neeche kar do" and "is screen ko upar karo" are
  // deliberate direction requests. Keep bare "up", "down", "page up" and
  // incomplete clauses on the normal route.
  const scoped = phrase.replace(subject, "").trim();
  const parts = scoped.split(" ");
  if (
    !parts.includes("scroll") &&
    scoped !== phrase &&
    / (?:ka?ro|ka?r ?(?:do|de|lo|dena|dijiye)|करो|कर ?(?:दो|दे|लो|दीजिए)|करना)[।.!?]*$/u.test(
      text,
    ) &&
    parts.some((w) => w === "down" || w === "up")
  )
    parts.push("scroll");
  if (!parts.includes("scroll") || parts.length > 3) return;
  let direction, amount;
  for (const token of parts) {
    if (token === "scroll") continue;
    if ((token === "up" || token === "down") && !direction)
      direction = token === "up" ? -1 : 1;
    else if (["small", "large"].includes(token) && !amount)
      amount = token === "small" ? 200 : 1200;
    else return;
  }
  if (parts.indexOf("scroll") !== parts.lastIndexOf("scroll")) return;
  return { action: "scroll", dy: (direction || 1) * (amount || 600) };
}

// Require an explicit video target for media playback. Bare "pause", "mute"
// or "stop" belong to Open Dive's own microphone and session controls.
function browserControl(text) {
  const phrase = text
    .replace(/^(?:can you |could you |would you |please )/, "")
    .replace(/(?:वीडियो|विडियो|वीडिओ)/gu, "video")
    .replace(/(?:म्यूट|म्युट)/gu, "mute")
    .replace(/अनmute/gu, "unmute")
    .replace(/(?:पॉज़|पॉज|पॉज़|पॉस)/gu, "pause")
    .replace(/प्ले/gu, "play")
    .replace(/रीलोड/gu, "reload")
    .replace(/रिफ्रेश/gu, "refresh")
    .replace(/(?:पेज|पृष्ठ)/gu, "page")
    .replace(/(?:टैब|टेब)/gu, "tab")
    .replace(
      / (?:ka?ro|ka?r ?(?:do|de|lo|dena|dijiye)|करो|कर ?(?:दो|दे|लो|दीजिए))$/u,
      "",
    )
    .replace(/^(?:is|iss|ye|yeh|इस|ये|यह) /u, "this ")
    .replace(/ (?:ko|को) /gu, " ");
  if (
    /^(?:(?:reload|refresh)(?: (?:this |the |current )?(?:page|tab|website))?|(?:this |the |current )?(?:page|tab|website) (?:reload|refresh))$/.test(
      phrase,
    )
  )
    return { kind: "browser_control", op: "reload" };
  const m =
    /^(?:(pause|play|resume|mute|unmute) (?:the |this |current )?video|(?:the |this |current )?video (pause|play|resume|mute|unmute|roko|rok ?do|chalao|chala ?do|रोको|रोक ?दो|चलाओ|चला ?दो))$/u.exec(
      phrase,
    );
  if (!m) return;
  const word = m[1] || m[2];
  const op = /^(?:rok|रोक)/u.test(word)
    ? "pause"
    : /^(?:resume|chala|चला)/u.test(word)
      ? "play"
      : word;
  return { kind: "browser_control", op };
}

function tabWords(text) {
  return text
    .replace(/^(?:would|can|could) you (?:please )?/, "")
    .replace(
      /^(open|create|add|launch|make) (?:one more|another|an additional) tab\b/,
      "$1 a new tab",
    )
    .replace(/^go to (?:a )?new tab\b/, "new tab")
    .replace(
      /^(?:(open|create|add|launch|make) (?:a )?|a )?fresh tab\b/,
      "new tab",
    )
    .replace(/(?:^| )(?:एक और|ek aur) (?:tab|टैब|टेब)(?= |$|,)/gu, " new tab")
    .replace(
      /(?:^| )(?:new|naya|nayi|naye|नया|नए|नये|नई|नयी|न्यू) (?:browser|ब्राउज़र) (?:tab|टैब)(?= |$|,)/gu,
      " new tab",
    )
    .replace(/^(?:abre (?:una )?|abrir (?:una )?)?nueva pestaña$/u, "new tab")
    .replace(/(?:गूगल )?क्रोम/gu, "chrome")
    .replace(/\bgoogle chrome\b/g, "chrome")
    .replace(
      /(?:^| )(?:new|nay[ai]|naye|nai|nayee|naya sa|नया|नए|नये|नई|नयी|न्यू)\s+(?:tab|टैब|टेब)(?= |$|,)/gu,
      " new tab",
    )
    .replace(/new tab, +/g, "new tab ")
    .replace(/(?:^| )एक (?=new tab)/gu, " ek ")
    .replace(
      /(^chrome|^edge|^firefox|^brave|^safari|new tab) (?:में|मे|पर|पे)(?= |$)/gu,
      "$1 mein",
    )
    .replace(
      /(?:^| )(?:खोलो|खोलिए|खोल ?(?:दो|दे|लो|दीजिए)|ओपन कर ?(?:दो|दे|लो)|ओपन करो|open ka?r ?(?:do|de|lo)|khol ?(?:lo|do|de|dena|dijiye)|kholo)(?= |$|,)/gu,
      " kholo",
    )
    .replace(/\s+/g, " ")
    .trim();
}
function tabContext(text) {
  if (!/(?:tab|टैब|टेब)/u.test(text)) return;
  const phrase = tabWords(text);
  const prefix =
    /^(?:(?:can you |could you |mujhe |mere liye |मेरे लिए ))?(?:(chrome|edge|brave|firefox|safari|browser) (?:mein |me |par |pe )?)?(?:open |create |launch )?(?:a |one |ek )?new tab (.+)$/u.exec(
      phrase,
    );
  if (prefix) {
    const rest = prefix[2]
      .replace(
        /^(?:mein|me|pe|par|kholo|open karo|khol ?ke|khol ?kar|खोल ?के|खोल ?कर|open kar ?ke|ओपन कर ?के)[, ]+/u,
        "",
      )
      .replace(/^(?:jaa? ?(?:ke|kar)|जा ?(?:के|कर)|jao|जाओ)[, ]+/u, "")
      .replace(/^(?:aur phir|aur|phir|and then|and|then|और|फिर) /u, "")
      .replace(/^(?:usme|usmein|uspar|उसमें|वहाँ|वहां|wahan|wahaan) /u, "")
      .replace(/^go to /, "open ");
    if (rest !== prefix[2]) return { body: rest, browser: prefix[1] };
  }
  const suffix =
    /^(.+?) (?:in|on) (?:a |the )?new tab(?: in (chrome|edge|brave|firefox|safari))?$/u.exec(
      phrase,
    );
  if (suffix) return { body: suffix[1], browser: suffix[2] };
}

const engines = {
  google: "https://www.google.com/search?q=",
  youtube: "https://www.youtube.com/results?search_query=",
  maps: "https://www.google.com/maps/search/?api=1&query=",
};
// Maps accepts only an explicit search. Do not treat map directions, a
// chain, or a dictation fragment as a query for an external service.
function mapSearch(body) {
  if (
    typeof body !== "string" ||
    body.length > 320 ||
    /["“”\n;,]|(?:^| )(?:and|then|phir|fir|aur|और|फिर|uske baad|उसके बाद|mat|nahi|मत|नहीं)(?: |$)/u.test(
      body,
    )
  )
    return;
  const text = body
    .replace(/गूगल/gu, "google")
    .replace(/मैप्स/gu, "maps")
    .replace(/सर्च/gu, "search");
  const m =
    /^(?:(?:search(?: for)?|find|look up) (.+?) (?:on|in) (?:google )?maps|(?:search|find) (?:on |in )?(?:google )?maps for (.+)|(?:google )?maps (?:par|pe|mein|me|पर|पे|में) (.+?) (?:search (?:karo|kar ?(?:do|de|lo)|करो|कर ?(?:दो|दे|लो))|dhoondo|dhundo|ढूंढो))$/u.exec(
      text,
    );
  if (!m) return;
  const query = (m[1] || m[2] || m[3]).trim();
  if (
    !query ||
    /^(?:for|something|it|this|that|ye|woh|vo|isko|वो|ये)$/u.test(query)
  )
    return;
  return { site: "maps", query };
}
function destination(body) {
  if (
    !body ||
    body.length > 320 ||
    /["“”\n;,]|(?:^| )(?:and (?:then|scroll|click|open|close|type|send|press|delete|search|go|select|download|save|wait|move|hover|play|pause|mute|unmute|reload|refresh)|then|phir|fir|aur|और|फिर|uske baad|उसके बाद|mat|nahi|मत|नहीं)(?: |$)/u.test(
      body,
    )
  )
    return;
  const maps = mapSearch(body);
  if (maps) return maps;
  const text = body
    .replace(/यूट्यूब|यू ट्यूब|\byou tube\b/gu, "youtube")
    .replace(/गूगल/gu, "google")
    .replace(/जीमेल/gu, "gmail")
    .replace(/गिटहब/gu, "github")
    .replace(/सर्च/gu, "search")
    .replace(
      /^(?:on |in )?(google|youtube) (?:par|pe|mein|me|for|पर|पे|में) /u,
      "$1 ",
    )
    .replace(/^search (?:on |in )?(google|youtube) for /, "$1 search for ");
  const siteName = text
    .replace(/^(?:open|go to|visit|launch) /, "")
    .replace(/ (?:ko |को )?(?:kholo|open karo|ओपन करो|chalao|kholna)$/u, "")
    .trim();
  const site = require("./workspace").knownSite(siteName);
  if (site) return { site };
  const domain = siteName.replace(/^https:\/\//, "").replace(/\/$/, "");
  if (
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(domain) &&
    domain.length <= 253
  )
    return { domain };
  const engine = /^(google|youtube) /.exec(text);
  let query = engine ? text.slice(engine[0].length) : text;
  const reverse = /^search (?:for )?(.+) on (google|youtube)$/.exec(query);
  if (reverse && !engine) return { site: reverse[2], query: reverse[1] };
  const search =
    /^(?:search for |search |find )(.+)$/.exec(query) ||
    /^(.+?) search(?: ka?ro| ka?r ?(?:do|de|lo)| करो| कर ?(?:दो|दे|लो))?$/u.exec(
      query,
    );
  if (
    !search ||
    /^(?:ka?ro|ka?r ?(?:do|de|lo)|करो|कर दो|for)$/u.test(search[1])
  )
    return;
  return { site: engine?.[1] || "google", query: search[1] };
}
function destinationURL(dest) {
  if (!dest) return;
  if (dest.query) {
    if (
      !Object.hasOwn(engines, dest.site) ||
      typeof dest.query !== "string" ||
      dest.query.length > 320
    )
      return;
    return engines[dest.site] + encodeURIComponent(dest.query.toWellFormed());
  }
  if (
    dest.domain &&
    typeof dest.domain === "string" &&
    destination(dest.domain)?.domain === dest.domain
  )
    return "https://" + dest.domain + "/";
  return require("./workspace").siteURL(dest.site);
}
// Constrain phonetic corrections to short whole voice commands.
function liveBrowserSpeech(raw) {
  const s = raw
    .toLowerCase()
    .trim()
    .replace(/[.?!।]+$/u, "")
    .replace(/\s+/g, " ");
  if (
    /^(?:(?:n(?:ew|ay|aye|aya|e) tab|new tap) (?:call (?:low|lo)|khol lo|khollo|kolo|kholo|khol do)|net ?app call (?:low|lo))$/u.test(
      s,
    )
  )
    return "new tab";
  if (/^scroll (?:card(?: you)?|car ?d[ou]|kar ?du|kardo|ker do)$/u.test(s))
    return "scroll down";
  // A recognizable video object is required. "Pose it" alone could be
  // a different request and must never pause an unrelated player.
  if (
    /^(?:(?:pose|paws) (?:the |this )?video|video (?:pose|paws) (?:karo|kar ?do))$/.test(
      s,
    )
  )
    return "pause the video";
  return raw;
}
module.exports = {
  wheelCommand,
  browserControl,
  mapSearch,
  tabWords,
  tabContext,
  destination,
  destinationURL,
  liveBrowserSpeech,
};
