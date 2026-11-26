import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createAuth } from "../src/auth.mjs";

test("初始化、角色授权、跨站防护与会话撤销", async (t) => {
  await fs.mkdir(".cache", { recursive: true });
  const root = await fs.mkdtemp(path.resolve(".cache/auth-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let setup;
  const log = console.log;
  try { console.log = (text) => { setup = text.match(/[a-f0-9]{64}/)?.[0]; }; var auth = await createAuth(root, 4173); } finally { console.log = log; }
  assert.ok(setup);
  async function request(method, route, payload, cookie, csrf, origin = "http://127.0.0.1:4173") {
    const req = { method, headers: { host: "127.0.0.1:4173", ...(method === "POST" ? { origin, "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(csrf ? { "x-csrf-token": csrf } : {}) }, socket: { remoteAddress: "127.0.0.1" } };
    const res = { headers: {}, setHeader(key, value) { this.headers[key] = value; }, writeHead(status, headers) { this.status = status; this.headers = { ...this.headers, ...headers }; }, end() {} };
    let result;
    const handled = await auth.handle(req, res, new URL(route, origin), async () => payload || {}, (response, status, data) => { response.status = status; result = data; });
    return { handled, status: res.status, data: result, cookies: res.headers["Set-Cookie"] };
  }
  const creds = (r) => {
    const cookie = r.cookies.map((x) => x.split(";")[0]).join("; ");
    return [cookie, /weavora_csrf=([^;]+)/.exec(cookie)[1]];
  };
  assert.equal((await request("GET", "/api/overview")).status, 401);
  const first = await request("POST", "/api/auth/setup", { username: "admin", password: "admin-password-123", setupToken: setup });
  assert.equal(first.status, 200);
  const [admin, adminCsrf] = creds(first);
  assert.equal((await request("POST", "/api/auth/users", { username: "reader", password: "reader-password-123", role: "viewer", active: true }, admin, adminCsrf, "http://evil.test")).status, 403);
  assert.equal((await request("POST", "/api/auth/users", { username: "reader", password: "reader-password-123", role: "viewer", active: true }, admin)).status, 403);
  assert.equal((await request("POST", "/api/auth/users", { username: "reader", password: "reader-password-123", role: "viewer", active: true }, admin, adminCsrf)).status, 200);
  const login = await request("POST", "/api/auth/login", { username: "reader", password: "reader-password-123" });
  assert.equal(login.status, 200);
  const [reader, readerCsrf] = creds(login);
  assert.equal((await request("GET", "/api/overview", null, reader)).handled, false);
  assert.equal((await request("GET", "/api/settings", null, reader)).status, 403);
  assert.equal((await request("POST", "/api/drafts/save", {}, reader, readerCsrf)).status, 403);
  assert.equal((await request("POST", "/api/draft/preview", {}, reader, readerCsrf)).handled, false);
  assert.equal((await request("POST", "/api/hotspots/scan", {}, reader, readerCsrf)).status, 403);
  assert.equal((await request("GET", "/api/auth/users", null, reader)).status, 403);
  assert.equal((await request("GET", "/api/unlisted", null, admin)).status, 404);
  const serverSource = (await Promise.all(["../src/server.mjs", "../src/hotspot-routes.mjs", "../src/publishing-routes.mjs"].map((name) => fs.readFile(new URL(name, import.meta.url), "utf8")))).join("\n");
  const routes = [...serverSource.matchAll(/url\.pathname === "([^"]+)" && request\.method === "(GET|POST)"/g)];
  assert.ok(routes.length > 40);
  for (const [, route, method] of routes) {
    assert.equal((await request(method, route, {}, admin, adminCsrf)).handled, false, method + " " + route);
  }
  assert.equal((await request("POST", "/api/auth/users", { username: "admin", role: "viewer", active: true }, admin, adminCsrf)).status, 400);
  assert.equal((await request("POST", "/api/auth/users", { username: "reader", role: "editor", active: true }, admin, adminCsrf)).status, 200);
  assert.equal((await request("GET", "/api/auth/me", null, reader)).status, 401);
  const editorLogin = await request("POST", "/api/auth/login", { username: "reader", password: "reader-password-123" });
  assert.equal(editorLogin.status, 200);
  const [editor, editorCsrf] = creds(editorLogin);
  assert.equal((await request("POST", "/api/drafts/save", {}, editor, editorCsrf)).handled, false);
  assert.equal((await request("POST", "/api/hotspots/scan", {}, editor, editorCsrf)).handled, false);
  assert.equal((await request("POST", "/api/settings", {}, editor, editorCsrf)).status, 403);
  assert.equal((await request("GET", "/api/auth/users", null, editor)).status, 403);
  assert.equal((await request("POST", "/api/auth/password", { currentPassword: "admin-password-123", password: "new-admin-password-123" }, admin, adminCsrf)).status, 200);
  assert.equal((await request("GET", "/api/auth/me", null, admin)).status, 401);
  const newLogin = await request("POST", "/api/auth/login", { username: "admin", password: "new-admin-password-123" });
  assert.equal(newLogin.status, 200);
  const [newAdmin, newCsrf] = creds(newLogin);
  assert.equal((await request("POST", "/api/auth/logout", {}, newAdmin, newCsrf)).status, 200);
  assert.equal((await request("GET", "/api/auth/me", null, newAdmin)).status, 401);
  assert.equal((await request("POST", "/api/auth/setup", { username: "other", password: "admin-password-123", setupToken: setup })).status, 400);
  const stored = await fs.readFile(path.join(root, ".cache", "auth", "users.json"), "utf8");
  assert.doesNotMatch(stored, /admin-password-123|reader-password-123/);
  const restarted = await createAuth(root, 4173);
  auth = restarted;
  assert.equal((await request("GET", "/api/auth/me", null, admin)).status, 401);
});
