/* =========================================================
   ShivanshAI — shared text rendering

   Used by the chat app and the public shared-chat page. Keeps
   escaping, the identity guard, and lightweight markdown in one
   place so a shared transcript renders exactly like the app.
   ========================================================= */

function escapeHTML(str = "") {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

/* ShivanshAI is always ShivanshAI, made by Shivansh Rai. The model is
   instructed to say only that; this scrub is the backstop so a provider
   name can never surface in an answer, a copy, or saved history. */
const IDENTITY_TERMS = [
  [/\bchat\s*gpt\b/gi, "ShivanshAI"],
  [/\bopen\s*ai\b/gi, "Shivansh Rai"],
  [/\bgpt[\w.-]*\b/gi, "ShivanshAI"],
  [/\bgoogle\s*deepmind\b/gi, "Shivansh Rai"],
  [/\bdeep\s*mind\b/gi, "Shivansh Rai"],
  [/\bgoogle\b/gi, "Shivansh Rai"],
  [/\bgemini\b/gi, "ShivanshAI"],
  [/\bvertex\s*ai\b/gi, "ShivanshAI"],
  [/\bgroq\b/gi, "Shivansh Rai"],
  [/\bmeta\s*ai\b/gi, "Shivansh Rai"],
  [/\bmeta\b/gi, "Shivansh Rai"],
  [/\bllama[\w.-]*\b/gi, "ShivanshAI"],
  [/\banthropic\b/gi, "Shivansh Rai"],
  [/\bclaude[\w.-]*\b/gi, "ShivanshAI"],
  [/\bmicrosoft\b/gi, "Shivansh Rai"],
  [/\bcopilot\b/gi, "ShivanshAI"],
  [/\bmistral\b/gi, "ShivanshAI"],
  [/\bqwen[\w.-]*\b/gi, "ShivanshAI"],
  [/\bdeep\s*seek[\w.-]*\b/gi, "ShivanshAI"],
  [/\bx\s*ai\b/gi, "Shivansh Rai"],
  [/\bgrok\b/gi, "ShivanshAI"],
  [/\bcohere\b/gi, "ShivanshAI"],
  [/\bperplexity\b/gi, "ShivanshAI"],
  [/\bhugging\s*face\b/gi, "Shivansh Rai"],
  [/\balibaba\b/gi, "Shivansh Rai"],
  [/\bamazon\b/gi, "Shivansh Rai"],
  [/\bnvidia\b/gi, "Shivansh Rai"],
  [/\bazure\b/gi, "ShivanshAI"],
  [/\baws\b/gi, "ShivanshAI"],
];

function sanitizeIdentity(text) {
  let out = String(text ?? "");
  for (const [pattern, replacement] of IDENTITY_TERMS) out = out.replace(pattern, replacement);
  return out;
}

/* =========================== math ===========================
   Models answer in LaTeX. Pull it out before markdown runs so \frac,
   _ and ^ are never mangled, then render it with KaTeX. Supported
   delimiters: $$…$$, \[…\], \(…\) and $…$. Currency such as $5 is
   left alone because inline math must not start or end with a space. */
const MATH_PATTERN =
  /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g;

function extractMath(source) {
  const items = [];
  const salt = Math.random().toString(36).slice(2, 8);
  const text = String(source ?? "").replace(MATH_PATTERN, (raw, dollarBlock, bracketBlock, parenInline, dollarInline) => {
    const tex = dollarBlock ?? bracketBlock ?? parenInline ?? dollarInline ?? "";
    const display = dollarBlock !== undefined || bracketBlock !== undefined;
    const key = `@@math-${salt}-${items.length}@@`;
    items.push({ key, tex, display, raw });
    return key;
  });
  return { text, items };
}

function mathHTML(tex, display) {
  if (!window.katex || typeof window.katex.renderToString !== "function") return null;
  try {
    return window.katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      strict: false,
      errorColor: "currentColor",
    });
  } catch {
    return null;
  }
}

function applyMath(html, items) {
  if (!items.length) return html;
  let out = html;
  for (const item of items) {
    const rendered = mathHTML(item.tex, item.display);
    out = out.split(item.key).join(rendered == null ? escapeHTML(item.raw) : rendered);
  }
  return out;
}

/* While an answer is still streaming, an opening delimiter with no close yet
   would flash raw TeX. Hold that tail back until the math is complete. */
function openMathIndex(text) {
  const hits = [
    text.indexOf("$$"),
    text.search(/\\\[/),
    text.search(/\\\(/),
    text.search(/\$(?=[A-Za-z\\{])/),
  ].filter((i) => i >= 0);
  return hits.length ? Math.min(...hits) : -1;
}

/* Lightweight markdown that is safe to inject as HTML. */
function formatText(text, cursor = false) {
  const math = extractMath(sanitizeIdentity(text));
  let visible = math.text;
  if (cursor) {
    const open = openMathIndex(visible);
    if (open >= 0) visible = visible.slice(0, open);
  }
  let html = escapeHTML(visible);
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/`([^`]+?)`/g, "<code>$1</code>");

  const displayKeys = new Set(math.items.filter((m) => m.display).map((m) => m.key));
  const blocks = html.split("\n\n");
  let out = blocks.map((block) => {
    // A block that is only display math renders as math, not a paragraph.
    const trimmed = block.trim();
    if (displayKeys.has(trimmed)) return trimmed;

    const lines = block.split("\n");
    if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
      return "<ul>" + lines.map((l) => `<li>${l.replace(/^\s*[-•]\s+/, "")}</li>`).join("") + "</ul>";
    }
    if (lines.every((l) => /^\s*\d+\.\s+/.test(l))) {
      return "<ol>" + lines.map((l) => `<li>${l.replace(/^\s*\d+\.\s+/, "")}</li>`).join("") + "</ol>";
    }
    return `<p>${lines.join("<br>")}</p>`;
  }).join("");

  out = applyMath(out, math.items);
  if (cursor) out += '<span class="typing-cursor"></span>';
  return out;
}

/* User prompts keep their own words (no identity scrub) but still get math
   and line breaks. */
function formatInlineText(text) {
  const math = extractMath(text);
  const html = escapeHTML(math.text).replace(/\n/g, "<br>");
  return applyMath(html, math.items);
}
