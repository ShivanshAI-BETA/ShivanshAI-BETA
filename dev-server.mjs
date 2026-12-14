/* =========================================================
   ShivanshAI — local dev server

   Serves the static site and mounts api/chat.js at /api/chat,
   so the Groq proxy can be tested without Vercel.

   Usage:
     1. Put GROQ_API_KEY in .env.local
     2. node dev-server.mjs
     3. Open http://localhost:8000
   ========================================================= */

import http from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 8000;

/* Read .env.local without a dependency. Real keys stay out of git. */
try {
  const raw = await readFile(path.join(root, ".env.local"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!match || line.trim().startsWith("#")) continue;
    const [, key, value] = match;
    if (!process.env[key]) process.env[key] = value.replace(/^["']|["']$/g, "");
  }
} catch {
  /* no .env.local — fine for static-only work */
}

const chat = require("./api/chat.js");
const transcribe = require("./api/transcribe.js");
const image = require("./api/image.js");
const admin = require("./api/admin.js");
const guestSync = require("./api/guest-sync.js");
const banStatus = require("./api/ban-status.js");
const appeal = require("./api/appeal.js");
const models = require("./api/models.js");

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".md": "text/markdown; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/api/chat") {
    return chat(req, res);
  }
  if (url.pathname === "/api/transcribe") {
    return transcribe(req, res);
  }
  if (url.pathname === "/api/image") {
    return image(req, res);
  }
  if (url.pathname === "/api/admin") {
    return admin(req, res);
  }
  if (url.pathname === "/api/guest-sync") {
    return guestSync(req, res);
  }
  if (url.pathname === "/api/ban-status") {
    return banStatus(req, res);
  }
  if (url.pathname === "/api/appeal") {
    return appeal(req, res);
  }
  if (url.pathname === "/api/models") {
    return models(req, res);
  }

  let file = decodeURIComponent(url.pathname);
  if (file === "/") file = "/index.html";

  const full = path.join(root, file);
  if (full !== root && !full.startsWith(root + path.sep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Forbidden");
  }

  try {
    const data = await readFile(full);
    res.writeHead(200, {
      "Content-Type": types[path.extname(full).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
});

server.listen(port, () => {
  console.log(`ShivanshAI dev server → http://localhost:${port}`);
  if (!process.env.GROQ_API_KEY) {
    console.log("GROQ_API_KEY is not set — the chat will show a setup message.");
  }
});
