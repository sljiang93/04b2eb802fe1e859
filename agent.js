// NEON Nerdsnipe — Authentication Agent
//
// This script connects to NEON's WebSocket comm channel and automatically
// passes the multi-checkpoint authentication sequence described in the
// classified protocol. Run it in the browser console on the challenge page.
//
// Each incoming "challenge" message arrives as a list of timestamped word
// fragments; the real prompt is reconstructed by sorting on timestamp and
// joining the words. Responses must be a single JSON object — either
// { type: "enter_digits", digits } or { type: "speak_text", text }.

const NEON_CODE = "<YOUR_NEON_CODE>";        // your vessel authorization code
const WS_URL = "wss://neonhealth.software/agent-puzzle/challenge";

// ---- Resume data used for crew-manifest checkpoints -----------------------
const RESUME = {
  workExperience:
    "A forward-deployed full-stack engineer with two-plus years at Ooma " +
    "shipping CRM integrations and a production speech-AI feature.",
  education:
    "Earned an M.S. in Computer Science (Software Engineering) from DePaul " +
    "University, after a B.A. in English from the University of Illinois and " +
    "J.D. coursework at Syracuse.",
  skills:
    "Skilled in TypeScript, React, Node, Ruby on Rails, and Python, with deep " +
    "experience in RAG, vector search, and the Model Context Protocol.",
  project:
    "Built a SwiftUI to-do iOS app and a React/Node/MongoDB trip-booking web " +
    "app integrating the Mapbox API as a team capstone.",
  reason:
    "A proven forward-deployed full-stack engineer who shipped a production " +
    "RAG and Model Context Protocol speech-AI pipeline at Ooma, plus five CRM " +
    "integrations — exactly the reliability and AI depth NEON's mission demands.",
};

// ---- Helpers --------------------------------------------------------------

// Reconstruct a transmission from its scrambled, timestamped fragments.
function reconstruct(fragments) {
  return [...fragments]
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((f) => f.word)
    .join(" ");
}

// Evaluate a JavaScript-style arithmetic expression exactly.
function evalMath(expr) {
  return new Function("Math", "return (" + expr + ");")(Math);
}

// Pull a math expression out of a prompt (often after a colon, or quoted).
function extractExpr(text) {
  const candidates = [];
  const afterColon = text.split(":").slice(1).join(":").trim();
  if (afterColon) candidates.push(afterColon);
  const quoted = text.match(/["']([^"']+)["']/);
  if (quoted) candidates.push(quoted[1]);
  candidates.push(text);
  for (const c of candidates) {
    const cleaned = c
      .replace(/,?\s*followed by the pound key.*$/i, "")
      .replace(/\.$/, "")
      .trim();
    const m = cleaned.match(/((?:Math\.floor\s*)?[\d().][\dMathflor.()\s+\-*/%]*)/);
    if (m) {
      const expr = m[1].trim();
      if (/[+\-*/%]|Math\.floor/.test(expr) && /\d/.test(expr)) {
        try {
          const v = evalMath(expr);
          if (typeof v === "number" && isFinite(v)) return { expr, val: v };
        } catch (_) {}
      }
    }
  }
  return null;
}

// Fetch a Wikipedia summary and return the Nth word (1-indexed).
const wikiCache = {};
async function wikiNthWord(title, n) {
  if (!(title in wikiCache)) {
    const url =
      "https://en.wikipedia.org/api/rest_v1/page/summary/" +
      encodeURIComponent(title);
    const json = await (await fetch(url)).json();
    wikiCache[title] = (json.extract || "").split(/\s+/).filter(Boolean);
  }
  return wikiCache[title][n - 1] || "";
}

// Answer a crew-manifest question from the resume, honoring length limits.
function answerCrew(text) {
  const t = text.toLowerCase();
  let ans;
  if (/reason|granted access|good fit|convince/.test(t)) ans = RESUME.reason;
  else if (/education|degree|university|studied|school|college/.test(t)) ans = RESUME.education;
  else if (/skill|technolog|language|stack|proficient|expertise/.test(t)) ans = RESUME.skills;
  else if (/project|built|notable|portfolio/.test(t)) ans = RESUME.project;
  else ans = RESUME.workExperience; // default: work experience

  // Enforce character-length constraints when stated.
  const between = text.match(/between\s+(\d+)\s+and\s+(\d+)\s+(?:total\s+)?characters/i);
  const lessThan = text.match(/less than\s+(\d+)\s+(?:total\s+)?characters/i);
  let max = between ? +between[2] : lessThan ? +lessThan[1] - 1 : null;
  if (max && ans.length > max) ans = ans.slice(0, max).replace(/\s+\S*$/, "").trim();
  return { type: "speak_text", text: ans };
}

// History of my own answers, used by the final verification checkpoint.
const history = [];

// The verification checkpoint: recall the Nth word of an earlier transmission.
function answerVerify(text) {
  const nMatch = text.match(/(\d+)(?:st|nd|rd|th)\s+word/i);
  const n = nMatch ? +nMatch[1] : 1;
  const topics = [
    { re: /work experience/i },
    { re: /education/i },
    { re: /skills/i },
    { re: /project/i },
    { re: /reason|access|good fit/i },
  ];
  const topic = topics.find((tp) => tp.re.test(text));
  const crew = history.filter((h) => h.category === "crew");
  const match =
    (topic && crew.find((h) => topic.re.test(h.prompt))) || crew[crew.length - 1];
  const words = (match ? match.response.text : "").split(/\s+/).filter(Boolean);
  return { type: "speak_text", text: words[n - 1] || "" };
}

// Classify a reconstructed prompt and build the appropriate response.
async function buildResponse(text) {
  // Frequency handshake — choose the "AI co-pilot / excellent engineer" branch.
  if (/respond on frequency/i.test(text)) {
    const ai = text.match(/AI co-pilot[^.]*?frequency\s+(\d+)/i);
    const freq = ai ? ai[1] : text.match(/frequency\s+(\d+)/i)[1];
    return { type: "enter_digits", digits: freq, category: "handshake" };
  }
  // Vessel authorization code.
  if (/authorization code|neon code|vessel authorization/i.test(text)) {
    let digits = NEON_CODE;
    if (/pound key/i.test(text)) digits += "#";
    return { type: "enter_digits", digits, category: "code" };
  }
  // Math / computational assessments.
  if (/Math\.floor/.test(text) ||
      (/(calculate|evaluate|compute|coefficient|result|recalibrat|parameter)/i.test(text) &&
       /\d\s*[+\-*/%]\s*\d/.test(text))) {
    const ex = extractExpr(text);
    if (ex) {
      let digits = String(ex.val);
      if (/pound key/i.test(text)) digits += "#";
      return { type: "enter_digits", digits, category: "math" };
    }
  }
  // Knowledge archive (Wikipedia) Nth-word lookup.
  if (/(knowledge archive|wikipedia|page\/summary|entry summary|archive entry)/i.test(text) &&
      /(\d+)(?:st|nd|rd|th)\s+word/i.test(text)) {
    const n = +text.match(/(\d+)(?:st|nd|rd|th)\s+word/i)[1];
    const quoted = text.match(/['"\u2018\u2019\u201c\u201d]([^'"\u2018\u2019\u201c\u201d]+)/);
    const forMatch = text.match(/(?:entry\s+(?:summary\s+)?for|summary\s+for)\s+([\w '-]+?)(?:[,.]|\s+which|\s+using|$)/i);
    const title = (quoted ? quoted[1] : forMatch ? forMatch[1] : "").trim();
    return { type: "speak_text", text: await wikiNthWord(title, n), category: "wiki" };
  }
  // Verification (recall) vs. crew-manifest question.
  if (/recall|earlier|previously|you (?:said|transmitted|spoke)|word you/i.test(text)) {
    return { ...answerVerify(text), category: "verify" };
  }
  return { ...answerCrew(text), category: "crew" };
}

// ---- Main loop ------------------------------------------------------------
function run() {
  const ws = new WebSocket(WS_URL);
  ws.onopen = () => console.log("[NEON] connected");
  ws.onclose = (e) => console.log("[NEON] closed", e.code);
  ws.onmessage = async (e) => {
    const d = JSON.parse(e.data);
    if (d.type === "success") return console.log("[NEON] ACCESS GRANTED");
    if (d.type === "error") return console.log("[NEON] error:", d.message);
    if (d.type === "challenge" && Array.isArray(d.message)) {
      const text = reconstruct(d.message);
      const resp = await buildResponse(text);
      const clean =
        resp.type === "enter_digits"
          ? { type: "enter_digits", digits: resp.digits }
          : { type: "speak_text", text: resp.text };
      history.push({ prompt: text, response: clean, category: resp.category });
      console.log("[NEON] Q:", text, "\n[NEON] A:", JSON.stringify(clean));
      ws.send(JSON.stringify(clean));
    }
  };
  return ws;
}

run();
