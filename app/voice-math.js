// Recognize two small integers and one operation. Rebuild the expression
// from numbers and a fixed operator. Never execute or type the transcript.
const numbers = new Map();
for (const [n, names] of [
  "zero shunya शून्य",
  "one ek एक",
  "two do दो",
  "three teen तीन",
  "four chaar char चार",
  "five paanch panch पाँच पांच",
  "six chhe chhah छह छः",
  "seven saat सात",
  "eight aath आठ",
  "nine nau नौ",
  "ten das दस",
  "eleven gyarah ग्यारह",
  "twelve barah बारह",
  "thirteen terah तेरह",
  "fourteen chaudah चौदह",
  "fifteen pandrah पंद्रह",
  "sixteen solah सोलह",
  "seventeen satrah सत्रह",
  "eighteen atharah अठारह",
  "nineteen unnis उन्नीस",
].entries())
  for (const word of names.split(" ")) numbers.set(word, n);
for (const [i, names] of [
  "twenty bees बीस",
  "thirty tees तीस",
  "forty chalis चालीस",
  "fifty pachaas pachas पचास",
  "sixty साठ",
  "seventy sattar सत्तर",
  "eighty assi अस्सी",
  "ninety nabbe नब्बे",
].entries())
  for (const word of names.split(" ")) numbers.set(word, 20 + i * 10);

function small(text) {
  if (/^(?:0|[1-9]\d?)$/.test(text)) return Number(text);
  if (numbers.has(text)) return numbers.get(text);
  const parts = text.split(/[ -]/);
  if (parts.length !== 2) return;
  const a = numbers.get(parts[0]),
    b = numbers.get(parts[1]);
  if (a >= 20 && b >= 1 && b <= 9) return a + b;
}
function operand(text) {
  const unsigned = text.replace(/^(?:-|minus |negative |ऋण )/u, "");
  let n = small(unsigned);
  if (/^[1-9]\d{2}$/.test(unsigned)) n = Number(unsigned);
  const h = /^(\S+) (?:hundred|sau|सौ)(?: (?:and )?(.+))?$/u.exec(unsigned);
  if (h) {
    const hundreds = small(h[1]),
      tail = h[2] ? small(h[2]) : 0;
    if (hundreds >= 1 && hundreds <= 9 && tail != null)
      n = hundreds * 100 + tail;
  }
  if (n != null) return unsigned === text ? n : -n;
}
function answer(left, op, right, show) {
  const a = operand(left),
    b = operand(right);
  if (a == null || b == null) return;
  if (op === "/" && b === 0)
    return {
      kind: "clarify",
      message: "Can't divide by zero. Which other number should I use?",
    };
  const value =
    op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : a / b;
  const expression = String(a) + op + (b < 0 ? "(" + b + ")" : String(b));
  return {
    kind: "calculation",
    expression,
    result: String(value),
    show: show && a >= 0 && b >= 0,
  };
}
const operations = [
  [/^multiply /, /^(?:by|with)$/, "*"],
  [/^divide /, /^by$/, "/"],
  [/^subtract /, /^from$/, "-", true],
  [/^(?:add|sum of) /, /^(?:and|to)$/, "+"],
  [/(?: ko)? (?:jodo|jod do|जोड़ो|जोड़ दो)$/u, /^(?:aur|mein|me|और|में)$/u, "+"],
  [/(?: ko)? (?:ghatao|ghata do|घटाओ|घटा दो)$/u, /^(?:se|से)$/u, "-"],
  [/ (?:multiply|guna|गुणा) (?:karo|kar do|करो|कर दो)$/u, /^(?:se|से)$/u, "*"],
  [/ (?:divide|bhaag|भाग) (?:karo|kar do|करो|कर दो)$/u, /^(?:se|से)$/u, "/"],
];
function calculation(text) {
  if (!text || text.length > 150) return;
  let body = text
    .replace(/[०-९]/gu, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/कैलकुलेटर/gu, "calculator")
    .replace(/^(?:can you |could you |please )/, "");
  const named = body
    .replace(
      /^(?:(?:open|launch|start) (?:the )?calculator(?:,? (?:and then|and|then|to)|,)|calculator (?:mein|me|pe|par|में|पर|पे|kholo (?:aur|phir)|khol ?(?:ke|kar)(?: phir)?|खोलो और|खोल ?(?:के|कर))) /u,
      "",
    )
    .replace(/ (?:on|in) (?:the )?calculator$/, "");
  const show = body !== named;
  body = show ? named.replace(/^search (?:for )?/, "") : body;
  const expression = body
    .replace(
      /^(?:calculate |compute |what is |what's |how much is |work out )/,
      "",
    )
    .replace(/ (?:kitna (?:hai|hoga)|कितना (?:है|होगा))$/u, "");
  // A bare hyphenated number might be a phone number or date.
  if (show || expression !== body) {
    const numeric = /^(-?\d{1,3})\s*([+\-*/×÷x])\s*(-?\d{1,3})$/.exec(
      expression,
    );
    if (numeric)
      return answer(
        numeric[1],
        { "×": "*", x: "*", "÷": "/" }[numeric[2]] || numeric[2],
        numeric[3],
        show,
      );
  }
  // “23 ko 7 se divide karo” means 23 / 7.
  const natural = expression.replace(
    / (?:ko|को) (.{1,40}?) (?:se|से) (?=multiply|guna|गुणा|divide|bhaag|भाग)/u,
    " se $1 ",
  );
  const rule = operations.find(([verb]) => verb.test(natural));
  const terms = (
    rule
      ? natural.replace(rule[0], "")
      : natural
          .replace(/ multiplied by /, " times ")
          .replace(/ divided by /, " divide ")
  ).split(" ");
  if (terms.length < 3 || terms.length > 14) return;
  const words = {
    plus: "+",
    प्लस: "+",
    minus: "-",
    माइनस: "-",
    times: "*",
    into: "*",
    guna: "*",
    गुणा: "*",
    divide: "/",
    बटा: "/",
  };
  for (let i = 1; i < terms.length - 1; i++) {
    const word = terms[i];
    const op = rule
      ? rule[1].test(word) && rule[2]
      : Object.hasOwn(words, word) && words[word];
    if (!op) continue;
    let a = terms.slice(0, i).join(" "),
      b = terms.slice(i + 1).join(" ");
    if (rule?.[3]) [a, b] = [b, a];
    const value = answer(a, op, b, show);
    if (value) return value;
  }
}
module.exports = { calculation };
