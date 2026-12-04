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

/* Lightweight markdown that is safe to inject as HTML. */
function formatText(text, cursor = false) {
  let html = escapeHTML(sanitizeIdentity(text));
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/`([^`]+?)`/g, "<code>$1</code>");

  const blocks = html.split("\n\n");
  let out = blocks.map((block) => {
    const lines = block.split("\n");
    if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
      return "<ul>" + lines.map((l) => `<li>${l.replace(/^\s*[-•]\s+/, "")}</li>`).join("") + "</ul>";
    }
    if (lines.every((l) => /^\s*\d+\.\s+/.test(l))) {
      return "<ol>" + lines.map((l) => `<li>${l.replace(/^\s*\d+\.\s+/, "")}</li>`).join("") + "</ol>";
    }
    return `<p>${lines.join("<br>")}</p>`;
  }).join("");

  if (cursor) out += '<span class="typing-cursor"></span>';
  return out;
}
