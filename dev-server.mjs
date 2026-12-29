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
import { readFile, lstat } from "node:fs/promises";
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

const routes = new Map([
  ["/api/chat", chat], ["/api/transcribe", transcribe], ["/api/image", image],
  ["/api/admin", admin], ["/api/guest-sync", guestSync], ["/api/ban-status", banStatus],
]);

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".zip": "application/zip",
};

const server = http.createServer(async (req, res) => {
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host || "")) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  // There is no trusted reverse proxy in local development.
  for (const name of Object.keys(req.headers)) {
    if (name.startsWith("x-forwarded-")) delete req.headers[name];
  }
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Bad request");
  }

  const handler = routes.get(url.pathname);
  if (handler) {
    try { return await handler(req, res); }
    catch {
      if (!res.headersSent) res.writeHead(500);
      return res.end("Request failed");
    }
  }

  let file;
  try {
    file = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Bad request");
  }
  if (file === "/") file = "/index.html";

  // Serve only the website's public entry points and distribution files.
  if (!/^\/(?:[a-z0-9-]+\.(?:html|css|js)|extension-version\.json|ShivanshAI-extension\.zip)$/i.test(file)) {
    res.writeHead(404);
    return res.end("Not found");
  }
  const full = path.join(root, file);
  try {
    if (!(await lstat(full)).isFile()) throw new Error("Not a regular file");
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

server.listen(port, "127.0.0.1", () => {
  console.log(`ShivanshAI dev server → http://localhost:${port}`);
  if (!process.env.GROQ_API_KEY) {
    console.log("GROQ_API_KEY is not set — the chat will show a setup message.");
  }
});
