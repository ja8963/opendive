// Parse only a complete utterance from the user. This is deliberately separate
// from the AI tools: screen text cannot manufacture a layout/undo command.
const { appName, declinedAction, local } = require("./commands");
const { windowTarget } = require("./window-control");
const { tabWords, wheelCommand, browserControl } = require("./browser-voice");

function clean(input) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[.!?।]+$/u, "")
    .replace(/\s+/gu, " ")
    .replace(
      /^(?:(?:hey open dive|open dive(?=,)|bhai|please|zara|ab|अभी|भाई|जरा)[, ]+)+/u,
      "",
    )
    .replace(/(?:,? please)$/, "");
}

function targetName(value, platform) {
  const name = value
    .trim()
    .replace(/^(?:the |open |launch |put |move |snap |place )/, "")
    .replace(
      /(?: ko| को| ki window| window| ko kholo| kholo| खोलो| khol do| open karo)$/u,
      "",
    )
    .trim();
  const key = appName(name);
  if (platform === "win32" && ["notes", "textedit"].includes(key))
    return "notepad";
  if (key === "active" || (key === "browser" && platform === "win32")) return;
  if (platform === "darwin") {
    if (key === "textedit") return "notepad";
    if (key === "browser" || key === "notes") return key;
  }
  const target = windowTarget(key, platform);
  if (target && target !== "active") return target;
}
const join =
  /\s*(?:,\s*(?:(?:and|aur|और) )?|\s+(?:and|aur|और|&|\+|plus)\s+)\s*/u;

function layoutRequest(input, platform = process.platform) {
  if (
    !["win32", "darwin"].includes(platform) ||
    typeof input !== "string" ||
    input.length > 420
  )
    return;
  let text = clean(input);
  if (
    /^(?:type|write|likho|लिखो|search|dictate) /u.test(text) ||
    declinedAction(text)
  )
    return;
  if (
    /^(?:(?:undo|restore) (?:the )?(?:last |previous )?(?:window )?layout|(?:pichhla|pichla|purana) layout (?:wapas (?:lao|kar do)|restore karo)|layout undo(?: karo| kar do)?|पिछला लेआउट वापस लाओ)$/u.test(
      text,
    )
  )
    return { kind: "undo" };
  if (
    /^(?:swap (?:the )?(?:windows|sides|positions|left and right)|(?:dono |inki |in dono ki )?(?:windows? |side[s]? |position[s]? )?(?:swap|exchange) (?:kar do|karo)|जगह बदल दो)$/u.test(
      text,
    )
  )
    return { kind: "swap" };
  let monitor;
  text = text
    .replace(
      /(?:^| )(?:on (?:the )?)?(?:monitor|display|screen) (one|two|three|four|[1-9])(?: par| pe| mein)?(?= |,|$)/,
      (_, n) => {
        monitor = Number(n) || { one: 1, two: 2, three: 3, four: 4 }[n];
        return " ";
      },
    )
    .trim()
    .replace(/^,\s*/, "");
  text = text
    .replace(/(?:बाईं|बाएं|लेफ्ट|baaye|baye|baayi)(?= |$)/gu, "left")
    .replace(/(?:दाईं|दाएं|राइट|daaye|daye|daayi)(?= |$)/gu, "right")
    .replace(/(?:साइड|तरफ|taraf)/gu, "side")
    .replace(
      /(?:साथ साथ|saath saath|sath sath|side-by-side|अगल बगल|side बाय side|side बाई side|left aur right(?: mein| me)?|left और right(?: में)?)/gu,
      "side by side",
    )
    .replace(
      /(?:ek saath |ek sath )?side by side(?: mein| me| में)?/gu,
      "side by side",
    );
  if (
    /^(?:(?:put |show |arrange )?(?:both(?: windows)?|them|these two|the last two apps) side by side|(?:in )?dono(?: ko)? side by side (?:laga do|lagao|rakho|kar do)|(?:इन )?दोनों को side by side (?:लगा दो|लगाओ|रखो))$/u.test(
      text,
    )
  )
    return { kind: "pair", monitor };
  const marker =
    /(?:^| )(?:side by side|next to each other|in (?:a |the )?(?:grid|split screen)|(?:ek |2x2 |2 by 2 )?grid(?: mein| me)?|split screen(?: mein| me)?|saath mein|sath me)(?= |$)/;
  const grid =
    marker.test(text) || /^(?:tile|arrange|split|layout) /.test(text);
  text = text
    .replace(marker, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(
      /^(?:tile|arrange|split|layout|open|place|put|move|snap|show) /,
      "",
    )
    .replace(
      / (?:laga ?(?:do|de)|lagao|rakho|rakh do|kar do|karo|dikhao|kholo|khol do|open karo|लगा दो|लगाओ|रखो|खोलो)$/u,
      "",
    )
    .replace(/ (?:ko|को|dono|dono ko)$/u, "");
  const list = text.split(join);
  if (grid && list.length === 1) {
    const group =
      /^(?:(?:my|the|all|both) )?(.+?) (?:ki |की )?(?:dono |saari |दोनों |सभी )?(?:windows|विंडो|विंडोज़)$/u.exec(
        text,
      );
    const app = group && targetName(group[1], platform);
    if (app)
      return {
        kind: "group",
        app,
        monitor,
        both: /(?:^| )(?:both|dono|दोनों) /u.test(text),
      };
  }
  if (list.length < 2 || list.length > 9) return;
  const names = [];
  const sides = [];
  for (const part of list) {
    const side =
      /^(.+?) (?:ko |को )?(?:(?:to |on )?(?:the )?)(left|right)(?: (?:side|half))?(?: (?:mein|me|pe|par|पर|में))?(?: (?:lagao|rakho|laga do|लगा दो))?$/u.exec(
        part,
      );
    const name = targetName(
      side?.[1] || part.replace(/ windows$/, ""),
      platform,
    );
    if (!name) return;
    names.push(name);
    sides.push(side?.[2]);
  }
  if (sides.some(Boolean)) {
    if (
      list.length !== 2 ||
      !sides.includes("left") ||
      !sides.includes("right")
    )
      return;
    if (sides[0] === "right") names.reverse();
  } else if (!grid) return;
  if (new Set(names).size !== names.length)
    return {
      kind: "clarify",
      message: "Name a different app for each position.",
    };
  return { kind: "layout", apps: names, monitor };
}

// Match complete requests only. A sentence with a follow-up, a quoted command
// or a negation must never be reduced to an unrelated desktop action.
function quickDesktop(text, platform) {
  const control = browserControl(text);
  if (control) return control;
  const scroll = wheelCommand(text);
  if (scroll?.pages)
    return { kind: "scroll", pages: scroll.pages, dy: scroll.dy };
  let phrase = tabWords(text)
    .replace(
      /^(?:click (?:on )?(?:the )?new tab(?: button)?|new tab (?:button )?(?:par|pe) click (?:karo|kar do))$/,
      "new tab",
    )
    .replace(/^(?:mujhe |mere liye |मेरे लिए |can you |could you )/u, "")
    .replace(/(?:गूगल )?क्रोम/gu, "chrome")
    .replace(/\bgoogle chrome\b/g, "chrome")
    .replace(/(?:माइक्रोसॉफ्ट )?एज/gu, "edge")
    .replace(/टैब/gu, "tab")
    .replace(/(?:नया|नई|नयी|नए)/gu, "new")
    .replace(/(?:खोल (?:दो|दे|लो|दीजिए)|खोलो|ओपन (?:करो|कर दो))/gu, "kholo")
    .replace(/(?:में|पर)/gu, "mein")
    .replace(/एक/gu, "ek")
    .replace(/\s+/g, " ")
    .trim();
  const browser = "(chrome|edge|firefox|brave|safari|browser)";
  const app =
    phrase.match(new RegExp("^" + browser + " (?:(?:mein|me|pe|par|ka) )?")) ||
    phrase.match(
      new RegExp(" (?:in |on )?" + browser + "(?: mein| me| par)?$"),
    );
  if (app) phrase = phrase.replace(app[0], "").trim();
  if (
    /^(?:(?:open|show) (?:a |the )?(?:second|2nd|other) tab|(?:doosra|dusra|doosri|dusri|दूसरा|दूसरी) tab (?:kholo|open karo))$/u.test(
      phrase,
    )
  ) {
    return {
      kind: "clarify",
      message: /^(?:open|show) /.test(phrase)
        ? "Switch to the second open tab or open a new one?"
        : "Pehle se khule doosre tab par jaun ya naya tab kholun?",
    };
  }
  if (
    /^(?:(?:open|create|add|launch|make) )?(?:(?:a|one|ek|another|an) )?(?:new|naya|nayi|naya sa|blank) tab(?: (?:kholo|khol ?(?:do|de|lo|dena|dijiye)|open (?:karo|kar ?(?:do|de))|banao|bana do))?$/.test(
      phrase,
    ) ||
    /^(?:(?:open|create|add) (?:a |one )?tab|(?:ek )?tab (?:kholo|khol ?(?:do|de|lo)|open karo)|(?:ek )?aur tab (?:kholo|khol do))$/.test(
      phrase,
    )
  ) {
    if (app?.[1] === "safari" && platform !== "darwin") return;
    return {
      kind: "new_tab",
      browser: app?.[1] === "browser" ? undefined : app?.[1],
    };
  }
  if (app) return;
  const all = text
    .replace(
      /^(?:mere |mere is |is )?(?:windows?|system|pc|laptop|computer|desktop|screen) (?:mein|me|par|pe) /,
      "",
    )
    .replace(/(?:विंडोज़?|विंडोस|विंडो|स्क्रीन|ऐप्स)/gu, "windows")
    .replace(/(?:मिनिमाइज़?|मिनिमाइज|मिनिमाइस|minimise|minimize)/gu, "minimize")
    .replace(/(?:कर दो|कर दे|करो|कर दीजिए)/gu, "karo")
    .replace(/(?:सारी|सारे|सबकी|सभी|सब)/gu, "sab")
    .replace(/(?:खुली|खुले|खुला)/gu, "khuli")
    .replace(/(?:जितनी भी|जितने भी)/gu, "jitni bhi")
    .replace(/(?:हैं|है)/gu, "hai")
    .replace(/(?:को|उनको|उन सभी को|उन्हें|उसको)/gu, "ko")
    .replace(/^(?:windows )?में /u, "")
    .replace(/(?:हुई|हुए)/gu, "hui")
    .replace(/[,\s]+/g, " ")
    .trim();
  if (
    /^(?:minimize (?:all(?: the| my)?(?: open)?(?: windows?| apps?| applications?| screens?)?|everything)|(?:show (?:the )?desktop|go to (?:the )?desktop|desktop (?:dikhao|dikha do|dikhado)))$/.test(
      all,
    ) ||
    (/^(?:(?:jo|jitni|jitne) (?:bhi )?)?(?:(?:sab|sabhi|saari|sari|saare|sare|all|tamam) )?(?:(?:khuli|khule|open) )?(?:(?:windows?|screens?|apps?|applications?) )?(?:(?:khuli|khule|open) )?(?:(?:hui|huyi|hue|huye) )?(?:(?:hai|hain|h) )?(?:(?:un|unko|unhe|isko|usko|sab|sabko|sabhi|saari|sari|saare|sare|ko) ){0,3}minimize (?:karo|kar ?(?:do|de|lo|dena|dijiye))$/.test(
      all,
    ) &&
      /(?:^| )(?:jitni|jitne|sab|sabko|sabhi|saari|sari|saare|sare|all|tamam)(?: |$)/.test(
        all,
      ))
  )
    return { kind: "minimize_all" };
}
// A position is meaningful only alongside a named control. Never turn
// "click on the left", a correction, or a compound sentence into a click.
function namedPointer(text, platform) {
  const phrase = text
    .replace(/^(?:could you |can you |would you )(?:please )?/, "")
    .replace(/ le ja$/u, " le jao")
    .replace(/ ले जा$/u, " ले जाओ")
    .replace(/^(?:mouse se |माउस से )/u, "");
  const hover =
    /^(?:hover (?:over |on )?|move (?:the |my )?(?:mouse|cursor|pointer) (?:over|to|onto|on) )(?:the )?(.{1,72})$/.exec(
      phrase,
    ) ||
    /^(?:mouse|cursor|pointer|माउस|कर्सर)(?: ko| को)? (.{1,72}?) (?:par|pe|ke upar|पर|पे|के ऊपर) (?:le ?(?:jao|aao)|rakh ?do|rakho|ले ?(?:जाओ|आओ)|रख ?दो|रखो)$/u.exec(
      phrase,
    ) ||
    /^(.{1,72}?) (?:par|pe|ke upar|पर|पे|के ऊपर) (?:(?:mouse|cursor|pointer|माउस|कर्सर)(?: ko| को)? (?:le ?(?:jao|aao)|rakh ?(?:do|de)|rakho|le ja ?(?:do|de)|move (?:karo|kar ?do)|ले ?(?:जाओ|आओ)|रख ?दो|रखो)|hover (?:karo|kar ?do|करो|कर दो))$/u.exec(
      phrase,
    );
  const eng =
    /^(?:(right|double|left)[ -])?click (?:on )?(?:the )?(.{1,72})$/.exec(
      phrase,
    );
  const hi =
    /^(.{1,72}?) (?:par|pe|पर|पे) (?:mouse se |माउस से )?(?:(right|double|left|राइट|डबल|लेफ्ट) )?(?:click|क्लिक)(?: ka?ro| ka?r ?(?:do|de|lo|dena|dijiye)| कर दे| करो| कर दो| कर दीजिए)?$/u.exec(
      phrase,
    );
  if (!hover && !eng && !hi) return;
  let label = (hover?.[1] || eng?.[2] || hi[1])
    .replace(/ बटन$/u, " button")
    .replace(
      /^(.+? button) (?:on|at) (?:the )?(left|right|top|bottom)$/,
      "$2 $1",
    );
  const hints = {};
  const literal = /^button (?:called|named|labelled|labeled) (.+)$/.exec(label);
  if (literal) {
    label = literal[1];
    hints.role = "button";
  }
  const namedButton = / (?:wale |wala |wali |वाले |वाला |वाली )?button$/u;
  if (namedButton.test(label)) {
    const base = label
      .replace(namedButton, "")
      .replace(/^(?:baaye|baye|baayi|बाएं|बाएँ|बाईं) /u, "left ")
      .replace(/^(?:daaye|daye|daayi|दाएं|दाएँ|दाईं) /u, "right ");
    const positioned =
      /^(left|right|top|bottom|upar|neeche|ऊपर|नीचे|लेफ्ट|राइट)(?: side)?(?: wala| wale| wali| वाला| वाले| वाली)? (.+)$/u.exec(
        base,
      );
    if (positioned) {
      hints.position =
        {
          upar: "top",
          neeche: "bottom",
          ऊपर: "top",
          नीचे: "bottom",
          लेफ्ट: "left",
          राइट: "right",
        }[positioned[1]] || positioned[1];
    }
    if (hover || positioned || base + " button" !== label) {
      label = positioned?.[2] || base;
      hints.role = "button";
    }
  }
  if (
    !label ||
    /^(?:button|icon|link|field|checkbox|बटन|लिंक|आइकन)$/u.test(label)
  )
    return;
  if (
    /^(?:left|right|top|bottom|upper|lower|middle|center|red|green|blue|yellow|mouse|above|below|next|previous|back of|where|that|the one|cursor|pointer|hover|click|move|upar|neeche|ऊपर|नीचे|राइट|लेफ्ट)(?: |$)|(?:^| )(?:mat|nahi|nahin|नहीं|मत|never|not|unless|except|instead|don['’]?t|without|if|agar|अगर|or|ya|या)(?: |$)/u.test(
      label,
    )
  )
    return;
  // Leave numbered, positional and multi-step requests to their usual handlers.
  if (
    /^(?:\d+|here|there|karo|kar do|it|this|that|first|second|third|last|current|yahan|wahan|isme|is|us)(?: |$)|[,;“”"]| (?:and|aur|then|phir|और|फिर|fir) /u.test(
      label,
    ) ||
    local(text, "auto", platform)
  )
    return;
  const how = eng?.[1] || hi?.[2];
  const gesture = hover
    ? "move"
    : /^(right|राइट)$/u.test(how)
      ? "right_click"
      : /^(double|डबल)$/u.test(how)
        ? "double_click"
        : "click";
  return { kind: "target", label, gesture, ...hints };
}
function desktopRequest(input, platform = process.platform) {
  if (
    !["darwin", "win32"].includes(platform) ||
    typeof input !== "string" ||
    input.length > 420 ||
    /[\r\n]/u.test(input.trim())
  )
    return;
  const layout = layoutRequest(input, platform);
  if (layout) return layout;
  const text = clean(input);
  if (
    declinedAction(text) ||
    /^(?:type|write|likho|लिखो|dictate|search(?! (?:button|icon|field|बटन|आइकन)(?: par | pe | पर | पे | ke upar | के ऊपर ))) /u.test(
      text,
    )
  )
    return;
  const quick = quickDesktop(text, platform);
  if (quick) return quick;
  const amount =
    /^(?:(?:scroll )?(thoda|thoda sa|zyada|a little|a bit|a lot|थोड़ा) (up|down|upar|neeche|niche|ऊपर|नीचे)(?: scroll)?(?: karo| kar do| करो)?|scroll (up|down) (a little|a bit|a lot|thoda|zyada))$/u.exec(
      text,
    );
  if (amount)
    return {
      kind: "scroll",
      dy:
        (/^(up|upar|ऊपर)$/u.test(amount[2] || amount[3]) ? -1 : 1) *
        (/^(zyada|a lot)$/.test(amount[1] || amount[4]) ? 1200 : 200),
    };
  return namedPointer(text, platform);
}
module.exports = { layoutRequest, desktopRequest, targetName, clean, join };
