// Garage records - one server, one database.
// Runs on the shop computer (start.bat / serve.bat) or online behind Caddy with HTTPS=1.
import { appendFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import * as Q from "./src/dbx.js";
import { allSettings, DATA_DIR, PHOTO_DIR, DEFAULT_PASSWORDS } from "./src/db.js";
import { COMPILED, ROOT_DIR } from "./src/paths.js";
import { listRoutes } from "./src/lists.js";
import { reportsRoutes } from "./src/reports.js";
import { startScheduler, tick as runDueJobs } from "./src/scheduler.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { counterRoutes } from "./src/counter.js";
import { debtRoutes } from "./src/debts.js";
import { ordersRoutes } from "./src/orders.js";
import { registrationRoutes } from "./src/registration.js";
import { workshopRoutes } from "./src/workshop.js";
import { adminRoutes } from "./src/admin.js";
import { pettyRoutes } from "./src/petty.js";
import { allowed } from "./src/access.js";
import { iconLinks, nameMark } from "./src/views.js";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || (COMPILED ? "0.0.0.0" : "127.0.0.1");
const APP_DIR = ROOT_DIR.replace(/[\\/]+$/, "") + "/";
// Online rules: the sign-in cookie travels over HTTPS only, browsers are told to keep to HTTPS, and a
// starting password or one that was written in a file is refused. They apply to every request when the
// system runs on a rented server behind Caddy (HTTPS=1), and to each request that reaches the shop's
// own PC through the Cloudflare tunnel: Cloudflare adds a CF-Connecting-IP header to every one of those.
// People inside the shop, on the shop's own address, keep the shop rules.
const ONLINE = process.env.HTTPS === "1";
const viaInternet = (req) => ONLINE || req.headers.has("cf-connecting-ip");
// Online (Render) the visit arrives through Render's proxy, which names the visitor in X-Forwarded-For.
const visitorIp = (req) => req.headers.get("cf-connecting-ip") || (ONLINE && req.headers.get("x-forwarded-for")?.split(",")[0].trim()) || server.requestIP(req)?.address || "";
const LOG_FILE = join(DATA_DIR, "server.log");

// The list pages and the director's reports come first: they replace older handlers at the same addresses.
const routes = [...listRoutes, ...reportsRoutes, ...registrationRoutes, ...counterRoutes, ...debtRoutes, ...ordersRoutes, ...workshopRoutes, ...adminRoutes, ...pettyRoutes];

// Problems go to data/server.log with the time, never onto the screen. The file is kept under 5 MB.
// Online the disk is wiped at each restart, so the same lines in Render's Logs page are the record.
function logLine(text) {
  try {
    try { if (statSync(LOG_FILE).size > 5 * 1024 * 1024) renameSync(LOG_FILE, `${LOG_FILE}.1`); } catch {}
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${text}\n`);
  } catch {}
  console.error(text);
}

const cookie = (req, name) => {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) {
      try { return decodeURIComponent(v.join("=")); } catch { return ""; }
    }
  }
  return "";
};
const sessionCookie = (req, token, maxAge) =>
  `sid=${token}; Path=/; HttpOnly; SameSite=Lax${viaInternet(req) ? "; Secure" : ""}${maxAge !== undefined ? `; Max-Age=${maxAge}` : ""}`;

// A session ends after 12 hours without use, or 7 days after sign-in, whichever comes first.
const IDLE_MS = 12 * 3600 * 1000, MAX_MS = 7 * 24 * 3600 * 1000;
const utc = (s) => Date.parse(`${String(s || "").replace(" ", "T")}Z`);
async function currentUser(req) {
  const token = cookie(req, "sid");
  if (!token) return null;
  const s = await Q.get("SELECT user_id, created_at, last_seen FROM sessions WHERE token = ?", token);
  if (!s) return null;
  const now = Date.now();
  const seen = utc(s.last_seen || s.created_at);
  if (!(now - utc(s.created_at) < MAX_MS) || !(now - seen < IDLE_MS)) {
    await Q.run("DELETE FROM sessions WHERE token = ?", token);
    return null;
  }
  if (now - seen > 60 * 1000) await Q.run("UPDATE sessions SET last_seen = datetime('now') WHERE token = ?", token);
  return await Q.get("SELECT * FROM users WHERE id = ? AND active = 1 AND login = 1", s.user_id) || null;
}

// Five wrong passwords for one sign-in name in 15 minutes, then that name waits.
const FAIL_WINDOW = 15 * 60 * 1000, FAIL_LIMIT = 5;
const failures = new Map();
function lockedOut(username) {
  const f = failures.get(username);
  if (!f) return false;
  if (Date.now() - f.first > FAIL_WINDOW) { failures.delete(username); return false; }
  return f.count >= FAIL_LIMIT;
}
function noteFailure(username) {
  const f = failures.get(username);
  if (!f || Date.now() - f.first > FAIL_WINDOW) failures.set(username, { first: Date.now(), count: 1 });
  else f.count++;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// The app manifest, for saving the system as an app on a phone or PC, named after the garage in Settings.
async function manifest() {
  const base = await Bun.file(`${APP_DIR}public/manifest.webmanifest`).json();
  const name = String((await allSettings()).garage_name || base.name).trim();
  const body = { ...base, name, short_name: name.length <= 15 ? name : name.split(/\s+/)[0], description: `${name} garage records` };
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/manifest+json", "Cache-Control": "public, max-age=86400" } });
}

async function loginPage(msg = "", status = 200) {
  const g = await allSettings();
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in · ${esc(g.garage_name)}</title>
${iconLinks(g.garage_name)}
<link rel="stylesheet" href="/public/app.css"></head>
<body style="background:#111">
<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px">
  <div style="background:#fff;border-radius:14px;max-width:420px;width:100%;padding:30px 28px">
    <div style="text-align:center;margin-bottom:18px">
      <img src="/brand/logo" alt="" style="width:96px;height:96px;border-radius:10px;object-fit:contain;background:#000">
      <h1 style="margin:14px 0 2px;font-size:22px;letter-spacing:.5px">${nameMark(g.garage_name).replace(/<\/?span>/g, "")}</h1>
      <div class="muted" style="font-size:13px">Garage records</div>
    </div>
    ${msg ? `<div class="flash err">${esc(msg)}</div>` : ""}
    <form method="post" action="/login">
      <div class="f"><label>Username</label><input name="username" autofocus required autocomplete="username"></div>
      <div class="f"><label>Password</label><input name="password" type="password" required autocomplete="current-password"></div>
      <button class="btn gold" style="width:100%">Sign in</button>
    </form>
    <p class="muted" style="font-size:12px;margin-top:16px">Each person has their own login. Sign out when you leave a shared computer.</p>
  </div>
</div></body></html>`, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

async function brandFile(req, name) {
  const r = await Q.get("SELECT type, data FROM brand_files WHERE name = ?", name);
  if (!r) return serveFile(req, name === "logo" ? "/public/logo.webp" : "/public/logo-header.webp");
  const type = /^image\/(png|jpeg|webp)$/.test(r.type) ? r.type : "application/octet-stream";
  return new Response(Buffer.from(r.data, "base64"), { headers: { "content-type": type, "Cache-Control": "public, max-age=600" } });
}

function serveFile(req, pathname) {
  const rel = pathname.replace(/^\/public\//, "").replace(/^\/photos\//, "");
  if (rel.includes("..") || rel.includes("\\")) return new Response("Not found", { status: 404 });
  const dir = pathname.startsWith("/photos/") ? `${PHOTO_DIR}/` : `${APP_DIR}public/`;
  const file = Bun.file(`${dir}${rel}`);
  if (!file.size) return new Response("Not found", { status: 404 });
  const res = new Response(file);
  // Photos are private to signed-in people, so no shared cache keeps a copy.
  if (pathname.startsWith("/photos/")) res.headers.set("Cache-Control", "private, max-age=3600");
  return res;
}

function withHeaders(res, req) {
  try {
    res.headers.set("X-Content-Type-Options", "nosniff");
    res.headers.set("Referrer-Policy", "same-origin");
    res.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    if (req && viaInternet(req)) res.headers.set("Strict-Transport-Security", "max-age=15552000");
  } catch {}
  return res;
}

// Compared through a hash, so the time taken says nothing about how much of the key was right.
const sha = (s) => createHash("sha256").update(String(s)).digest();
function cronKeyOk(given) {
  const key = String(process.env.CRON_KEY || "");
  return key.length >= 16 && !!given && timingSafeEqual(sha(given), sha(key));
}

const forbidden = () => new Response(`<!doctype html><p style="font-family:sans-serif;padding:30px">Your login cannot open this page. Ask the manager for access. <a href="/">Back to the dashboard</a></p>`, { status: 403, headers: { "content-type": "text/html; charset=utf-8" } });

async function handle(req) {
  const url = new URL(req.url);
  const path = url.pathname;

  // For the uptime checker: no login, no data.
  if (path === "/health") return new Response("ok", { headers: { "content-type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  // For cron-job.org online: wakes the program and makes any report or backup that is due (missed ones
  // too). No login; the key in CRON_KEY instead. Without a CRON_KEY of 16 or more characters it is off.
  if (path === "/cron") {
    if (!cronKeyOk(url.searchParams.get("key"))) return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
    // cron-job.org waits 30 seconds at most, so a long job (the backup email) finishes after the answer.
    const finished = await Promise.race([runDueJobs(logLine).then(() => true), Bun.sleep(20000).then(() => false)]);
    return new Response(finished ? "ok" : "working", { headers: { "content-type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (path.startsWith("/public/")) return serveFile(req, path);
  if (path === "/favicon.ico") return serveFile(req, "/public/favicon.ico");
  // The garage's own logo from its records, or the plain emblem when it has none.
  if (path === "/brand/logo" || path === "/brand/logo-doc") return brandFile(req, path.slice(7));
  if (path === "/manifest.webmanifest") return manifest();

  if (req.method === "POST" && path === "/login") {
    const f = await req.formData();
    const username = String(f.get("username") || "").trim().toLowerCase();
    const password = String(f.get("password") || "");
    if (lockedOut(username)) return await loginPage("Too many wrong passwords for this sign-in name. Wait 15 minutes, or ask the manager to set a new password.", 429);
    const u = await Q.get("SELECT * FROM users WHERE username = ? AND active = 1 AND login = 1", username);
    if (!u || !Bun.password.verifySync(password, u.password_hash)) {
      noteFailure(username);
      logLine(`sign-in failed for "${username.slice(0, 40)}" from ${visitorIp(req)}${viaInternet(req) ? " (internet)" : ""}`);
      return await loginPage("Wrong username or password.", 401);
    }
    failures.delete(username);
    if (viaInternet(req) && Number(u.must_change) === 2) {
      return await loginPage("This password was written in a file that others may have seen. Ask the manager to give you a new starting password in Employees.", 403);
    }
    if (DEFAULT_PASSWORDS.includes(password)) {
      // A starting password is public (it is in the program). Online it is refused; at the shop it must be changed now.
      if (viaInternet(req)) return await loginPage("This account still has its starting password. Sign in on the shop computer and choose a new password first.", 403);
      await Q.run("UPDATE users SET must_change = 1 WHERE id = ?", u.id);
      u.must_change = 1;
    }
    const token = crypto.randomUUID();
    await Q.run("INSERT INTO sessions (token, user_id, last_seen) VALUES (?,?,datetime('now'))", token, u.id);
    return new Response(null, { status: 303, headers: { Location: u.must_change ? "/password" : "/", "Set-Cookie": sessionCookie(req, token) } });
  }

  if (req.method === "POST" && path === "/logout") {
    const token = cookie(req, "sid");
    if (token) await Q.run("DELETE FROM sessions WHERE token = ?", token);
    return new Response(null, { status: 303, headers: { Location: "/login", "Set-Cookie": sessionCookie(req, "", 0) } });
  }

  const user = await currentUser(req);
  if (!user) {
    if (path === "/login") return await loginPage();
    return new Response(null, { status: 303, headers: { Location: "/login" } });
  }

  // Someone on a starting password chooses their own before anything else.
  if (user.must_change && path !== "/password") {
    return new Response(null, { status: 303, headers: { Location: "/password" } });
  }

  // Photos are private: only a signed-in person can open them.
  if (path.startsWith("/photos/")) return serveFile(req, path);

  // The access rules come first, so a login without access to an address gets the "cannot open this page"
  // answer on every method, even for a form address that has no GET page.
  if (!allowed(user.role, path)) return forbidden();
  let match = null;
  for (const r of routes) {
    if (r[0] !== req.method) continue;
    const m = path.match(r[1]);
    if (m) { match = [r, m]; break; }
  }
  if (!match) return new Response("Not found", { status: 404 });

  const [[method, , fn], m] = match;
  const msg = url.searchParams.get("msg") || "";
  const err = url.searchParams.get("err") || "";
  try {
    const res = await fn(req, { req, url, user, params: m.slice(1) });
    if (!res) return new Response("Not found", { status: 404 });
    if ((msg || err) && (res.headers.get("content-type") || "").startsWith("text/html")) {
      let text = await res.text();
      text = text.replace(/(<div class="wrap[^"]*">)/, (all) => `${all}${msg ? `<div class="flash">${esc(msg)}</div>` : ""}${err ? `<div class="flash err">${esc(err)}</div>` : ""}`);
      return new Response(text, { status: res.status, headers: res.headers });
    }
    return res;
  } catch (e) {
    const ref = Date.now().toString(36).toUpperCase();
    logLine(`error ${ref}: ${method} ${path} by ${user.username}: ${e?.stack || e}`);
    return new Response(`<!doctype html><body style="font-family:sans-serif;padding:30px">
      <h2>Something went wrong</h2><p>The page could not be finished. Nothing was changed by this error page itself. Try again, and if it happens again tell the person who looks after the system this reference: <b>${ref}</b>.</p>
      <p><a href="/">Back to the dashboard</a></p></body>`, { status: 500, headers: { "content-type": "text/html; charset=utf-8" } });
  }
}

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  // Photos are shrunk in the browser before they are sent, so 10 MB is plenty for any form.
  maxRequestBodySize: 10 * 1024 * 1024,
  // A long report from a far-away database (the shop PC talking to Neon in Frankfurt) can take more
  // than Bun's usual 10 seconds; the connection is kept open for up to two minutes instead.
  idleTimeout: 120,
  async fetch(req) {
    return withHeaders(await handle(req), req);
  },
  error(e) {
    logLine(`server error: ${e?.stack || e}`);
    return withHeaders(new Response("Something went wrong.", { status: 500 }));
  },
});

console.log(`Garage records running on http://${HOST}:${PORT}${ONLINE ? " (online mode, behind HTTPS)" : ""}`);
console.log(`App folder: ${APP_DIR}`);
// Online the records are in Postgres; the address is shown without its password.
console.log(Q.isPostgres ? `Records: Postgres at ${new URL(Q.DATABASE_URL).host}${new URL(Q.DATABASE_URL).pathname}` : `Data file: ${DATA_DIR}/garage.db`);

// Weekly and monthly reports, and the nightly backup at the shop, run by themselves (src/scheduler.js).
startScheduler(logLine);

// The desktop app opens its own page. The LAN server (serve.bat) and the online server leave the browser alone.
if (COMPILED && process.env.GARAGE_NO_OPEN !== "1") {
  try {
    Bun.spawn(["cmd", "/c", "start", "", `http://127.0.0.1:${PORT}`], { stdio: ["ignore", "ignore", "ignore"] });
  } catch (e) {
    console.error("Could not open the browser:", e.message);
  }
}
