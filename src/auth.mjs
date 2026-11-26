import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes, scrypt as scryptCallback, createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const token = () => randomBytes(32).toString("hex");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const equal = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
const roles = ["admin", "editor", "viewer"];
const reads = new Set("/api/overview /api/onboarding /api/profile /api/style/status /api/assets/library /api/image /api/hotspots /api/topics /api/library /api/library/file /api/calendar /api/package /api/review /api/review/snapshots /api/review/export /api/draft /preview".split(" "));
const writes = new Set("/api/style/learn /api/profile /api/images/plan /api/assets/plan /api/assets/copy /api/images/devto/batch /api/images/devto /api/hotspots/summarize /api/topics/status /api/review/snapshots /api/review /api/draft/preview /api/drafts/ai-write /api/drafts/check /api/drafts/preflight /api/drafts/reason /api/drafts/assist /api/drafts/candidate /api/drafts/create /api/drafts/archive /api/topics/triage /api/drafts/save /api/drafts/restore /api/drafts/status /api/drafts/action /api/publish-record /api/wechat/draft /api/publish-edit /api/publish-retry /api/sources /api/hotspots/scan /api/distribute".split(" "));
const adminRoutes = new Set(["GET /api/settings", "POST /api/settings", "GET /api/wechat/settings", "POST /api/wechat/settings", "POST /api/wechat/test", "GET /api/models", "POST /api/settings/test"]);
const pages = new Set(["/", "/index.html", "/editor.html", "/account.html", "/account.js", "/auth.css", "/styles.css", "/editor.css", "/app.js", "/editor.js", "/auth-client.js"]);
const publicPages = new Set(["/login.html", "/login.js", "/auth.css"]);
const idleMs = 30 * 60 * 1000, absoluteMs = 12 * 60 * 60 * 1000;

function publicUser(user) { return { username: user.username, role: user.role, active: user.active }; }
function validName(name) { return typeof name === "string" && /^[a-zA-Z0-9_.-]{3,40}$/.test(name); }
function validPassword(password) { return typeof password === "string" && password.length >= 12 && Buffer.byteLength(password) <= 256; }
async function passwordRecord(password) {
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: (await scrypt(password, salt, 64)).toString("hex") };
}
async function verifyPassword(password, record) {
  if (typeof password !== "string" || Buffer.byteLength(password) > 256) return false;
  const actual = (await scrypt(password, record.salt, 64)).toString("hex");
  return equal(actual, record.hash);
}

export async function createAuth(root, port) {
  const dir = path.join(root, ".cache", "auth");
  const file = path.join(dir, "users.json");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  let users;
  try {
    const data = JSON.parse(await fs.readFile(file, "utf8"));
    if (!Array.isArray(data.users)) throw new Error("账号文件格式无效");
    users = data.users;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    users = [];
  }
  let setupToken = users.length ? null : token();
  const setupDeadline = Date.now() + 15 * 60 * 1000;
  if (setupToken) console.log("首次初始化管理员的临时凭证（重启后失效）: " + setupToken);
  const sessions = new Map(), attempts = new Map();
  let pending = Promise.resolve();
  const serial = (fn) => { const result = pending.then(fn); pending = result.catch(() => {}); return result; };
  async function persist(next) {
    const temp = path.join(dir, "users-" + token() + ".tmp");
    try {
      await fs.writeFile(temp, JSON.stringify({ version: 1, users: next }, null, 2), { mode: 0o600, flag: "wx" });
      await fs.rename(temp, file);
      users = next;
    } finally { await fs.unlink(temp).catch(() => {}); }
  }
  function revoke(name) { for (const [key, session] of sessions) if (session.username === name) sessions.delete(key); }
  function sessionOf(req) {
    const cookiePrefix = "weavora_session=";
    const raw = (req.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(cookiePrefix))?.slice(cookiePrefix.length);
    if (!raw || !/^[a-f0-9]{64}$/.test(raw)) return null;
    const key = digest(raw), session = sessions.get(key), now = Date.now();
    if (!session || now - session.last > idleMs || now - session.created > absoluteMs) { sessions.delete(key); return null; }
    const user = users.find((item) => item.username === session.username && item.active);
    if (!user) { sessions.delete(key); return null; }
    session.last = now;
    return { key, session, user };
  }
  function allowedAttempt(key) {
    const now = Date.now();
    for (const [k, value] of attempts) if (now - value.since > 15 * 60 * 1000) attempts.delete(k);
    const record = attempts.get(key);
    if (record && now < record.until) return false;
    if (!record && attempts.size >= 1000) return false;
    return true;
  }
  function failedAttempt(key) {
    const now = Date.now(), record = attempts.get(key) || { count: 0, since: now, until: 0 };
    record.count++; record.until = now + Math.min(30000, 500 * 2 ** Math.min(record.count - 1, 6)); attempts.set(key, record);
  }
  function issue(res, user) {
    const raw = token(), csrf = token(), now = Date.now();
    for (const [key, session] of sessions) if (now - session.last > idleMs || now - session.created > absoluteMs) sessions.delete(key);
    if (sessions.size >= 1000) sessions.delete(sessions.keys().next().value);
    sessions.set(digest(raw), { username: user.username, csrf, created: now, last: now });
    res.setHeader("Set-Cookie", ["weavora_session=" + raw + "; HttpOnly; SameSite=Strict; Path=/", "weavora_csrf=" + csrf + "; SameSite=Strict; Path=/"]);
    return csrf;
  }
  function clearCookie(res) { res.setHeader("Set-Cookie", ["weavora_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0", "weavora_csrf=; SameSite=Strict; Path=/; Max-Age=0"]); }
  async function handle(req, res, url, body, json) {
    const host = req.headers.host;
    if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) { json(res, 403, { error: "invalid_host" }); return true; }
    if (req.headers.origin && req.headers.origin !== "http://" + host) { json(res, 403, { error: "invalid_origin" }); return true; }
    if (!["GET", "POST"].includes(req.method)) { json(res, 405, { error: "method_not_allowed" }); return true; }
    if (req.method === "POST" && (req.headers.origin !== "http://" + host || !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || ""))) { json(res, 403, { error: "invalid_request" }); return true; }
    const pathname = url.pathname;
    if (req.method === "GET" && publicPages.has(pathname)) return false;
    if (req.method === "GET" && pathname === "/api/auth/status") { json(res, 200, { initialized: users.length > 0 }); return true; }
    if (req.method === "POST" && ["/api/auth/setup", "/api/auth/login"].includes(pathname)) {
      const payload = await body(req);
      const ipKey = "ip:" + String(req.socket.remoteAddress);
      const key = "user:" + String(payload.username || "").toLowerCase().slice(0, 40);
      if (!allowedAttempt(key) || !allowedAttempt(ipKey)) { json(res, 429, { error: "请稍后重试" }); return true; }
      if (pathname.endsWith("setup")) {
        const result = await serial(async () => {
          if (users.length || !setupToken || Date.now() > setupDeadline || !equal(payload.setupToken || "", setupToken) || !validName(payload.username) || !validPassword(payload.password)) return false;
          const record = await passwordRecord(payload.password);
          await persist([{ username: payload.username, role: "admin", active: true, ...record }]);
          setupToken = null; return true;
        });
        if (!result) { failedAttempt(key); failedAttempt(ipKey); json(res, 400, { error: "初始化失败，请检查凭证、账号和密码" }); return true; }
        attempts.delete(key); attempts.delete(ipKey); issue(res, users[0]); json(res, 200, { ok: true, user: publicUser(users[0]) }); return true;
      }
      const user = users.find((item) => item.username.toLowerCase() === String(payload.username || "").toLowerCase());
      const dummy = { salt: "00000000000000000000000000000000", hash: "0".repeat(128) };
      const ok = await verifyPassword(payload.password, user || dummy);
      if (!user || !user.active || !ok) { failedAttempt(key); failedAttempt(ipKey); json(res, 401, { error: "账号或密码错误" }); return true; }
      attempts.delete(key); attempts.delete(ipKey); issue(res, user); json(res, 200, { ok: true, user: publicUser(user) }); return true;
    }
    const current = sessionOf(req);
    if (!current) {
      if (req.method === "GET" && (pathname === "/" || pathname.endsWith(".html"))) { res.writeHead(302, { Location: "/login.html", "Cache-Control": "no-store" }); res.end(); }
      else json(res, 401, { error: "authentication_required" });
      return true;
    }
    if (req.method === "POST" && !equal(req.headers["x-csrf-token"] || "", current.session.csrf)) { json(res, 403, { error: "invalid_csrf" }); return true; }
    if (req.method === "GET" && pathname === "/api/auth/me") { json(res, 200, { user: publicUser(current.user), csrf: current.session.csrf }); return true; }
    if (req.method === "POST" && pathname === "/api/auth/logout") { sessions.delete(current.key); clearCookie(res); json(res, 200, { ok: true }); return true; }
    if (req.method === "POST" && pathname === "/api/auth/password") {
      const payload = await body(req);
      const result = await serial(async () => {
        const user = users.find((item) => item.username === current.user.username && item.active);
        if (!user || !validPassword(payload.password) || !await verifyPassword(payload.currentPassword, user)) return false;
        const record = await passwordRecord(payload.password);
        await persist(users.map((item) => item.username === user.username ? { ...item, ...record } : item));
        revoke(user.username); return true;
      });
      if (!result) json(res, 400, { error: "原密码错误或新密码不符合要求" });
      else { clearCookie(res); json(res, 200, { ok: true }); }
      return true;
    }
    if (pathname === "/api/auth/users" && current.user.role !== "admin") { json(res, 403, { error: "forbidden" }); return true; }
    if (pathname === "/api/auth/users" && current.user.role === "admin") {
      if (req.method === "GET") { json(res, 200, { users: users.map(publicUser) }); return true; }
      const payload = await body(req);
      const result = await serial(async () => {
        if (!validName(payload.username) || !roles.includes(payload.role) || typeof payload.active !== "boolean") return "账号信息无效";
        const existing = users.find((item) => item.username.toLowerCase() === payload.username.toLowerCase());
        if (!existing) {
          if (!validPassword(payload.password)) return "密码至少需要 12 个字符";
          const record = await passwordRecord(payload.password);
          await persist([...users, { username: payload.username, role: payload.role, active: payload.active, ...record }]); return "";
        }
        if (existing.role === "admin" && existing.active && (payload.role !== "admin" || !payload.active) && users.filter((item) => item.role === "admin" && item.active).length === 1) return "必须保留一个可用管理员";
        await persist(users.map((item) => item === existing ? { ...item, role: payload.role, active: payload.active } : item));
        if (existing.role !== payload.role || existing.active !== payload.active) revoke(existing.username);
        return "";
      });
      json(res, result ? 400 : 200, result ? { error: result } : { ok: true }); return true;
    }
    const route = req.method + " " + pathname;
    const permission = adminRoutes.has(route) ? "admin" : route === "POST /api/draft/preview" || (req.method === "GET" && (reads.has(pathname) || pages.has(pathname))) ? "viewer" : req.method === "POST" && writes.has(pathname) ? "editor" : null;
    if (!permission) { json(res, 404, { error: "not_found" }); return true; }
    if (roles.indexOf(current.user.role) > roles.indexOf(permission)) { json(res, 403, { error: "forbidden" }); return true; }
    return false;
  }
  return { handle };
}
