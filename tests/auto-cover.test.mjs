import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const image = await sharp({ create: { width: 640, height: 360, channels: 3, background: "#dce5ed" } }).png().toBuffer();

test("微信草稿自动生图；品牌素材可选配置并按内容推荐", async (t) => {
  const fixture = await fs.mkdtemp(path.join(root, ".cache", "cover-test-"));
  await Promise.all(["src", "config", "assets"].map((name) => fs.cp(path.join(root, name), path.join(fixture, name), { recursive: true })));
  const requests = [];
  const remote = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/feed.xml") { res.writeHead(200, { "Content-Type": "application/rss+xml" }); return res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>测试</title><link>https://example.org</link><description>测试</description><item><title>测试热点</title><link>https://example.org/news</link><guid>https://example.org/news</guid><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`); }
    if (url.pathname === "/image.png") { res.writeHead(200, { "Content-Type": "image/png" }); return res.end(image); }
    let data = "";
    for await (const chunk of req) data += chunk;
    requests.push({ path: url.pathname, body: data });
    res.setHeader("Content-Type", "application/json");
    if (url.pathname === "/cgi-bin/token") return res.end(JSON.stringify({ access_token: "fake-token", expires_in: 7200 }));
    if (url.pathname === "/cgi-bin/material/add_material") return res.end(JSON.stringify({ media_id: "fake-thumb" }));
    if (url.pathname === "/cgi-bin/media/uploadimg") return res.end(JSON.stringify({ url: "https://mmbiz.qpic.cn/mock.png" }));
    if (url.pathname === "/cgi-bin/draft/add") return res.end(JSON.stringify({ media_id: "fake-draft" }));
    if (url.pathname === "/generate") return res.end(JSON.stringify({ url: `http://127.0.0.1:${remote.address().port}/image.png` }));
    res.writeHead(404); res.end("{}");
  });
  await new Promise((resolve) => remote.listen(0, "127.0.0.1", resolve));
  const sourcePath = path.join(fixture, "config", "sources.json");
  const sourceConfig = JSON.parse(await fs.readFile(sourcePath, "utf8"));
  sourceConfig.sources = [{ id: "test", name: "测试来源", provider: "rss", enabled: true, url: `http://127.0.0.1:${remote.address().port}/feed.xml`, trust: 5, tags: ["AI"] }];
  await fs.writeFile(sourcePath, JSON.stringify(sourceConfig));
  const availablePort = await new Promise((resolve) => { const s = http.createServer(); s.listen(0, "127.0.0.1", () => { const port = s.address().port; s.close(() => resolve(port)); }); });
  await fs.writeFile(path.join(fixture, ".env"), [
    `WECHAT_API_BASE=http://127.0.0.1:${remote.address().port}`, "WECHAT_APP_ID=fake-app", "WECHAT_APP_SECRET=fake-secret",
    "OPENAI_API_KEY=", "SUB2API_API_KEY=", `DEVTO_IMAGE_ENDPOINT=http://127.0.0.1:${remote.address().port}/generate`,
    "DEVTO_SESSION_COOKIE=fake-cookie", "DEVTO_CSRF_TOKEN=fake-csrf", "WECHAT_THUMB_MEDIA_ID=old-global-id", "WECHAT_THUMB_PATH="
  ].join("\n"));
  const previousPort = process.env.WEAVORA_PORT;
  process.env.WEAVORA_PORT = String(availablePort);
  const oldLog = console.log;
  let server;
  try {
    console.log = () => {};
    ({ server } = await import(pathToFileURL(path.join(fixture, "src", "server.mjs")).href));
  } finally {
    console.log = oldLog;
    if (previousPort === undefined) delete process.env.WEAVORA_PORT; else process.env.WEAVORA_PORT = previousPort;
  }
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    remote.closeAllConnections();
    await new Promise((resolve) => remote.close(resolve));
    await fs.rm(fixture, { recursive: true, force: true });
  });
  const api = `http://127.0.0.1:${availablePort}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await globalThis.fetch(`${api}/api/overview`)).ok) break; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (i === 99) throw new Error("测试服务未启动");
  }
  const fetch = (url, options = {}) => globalThis.fetch(url, { ...options, headers: { ...options.headers, Origin: api } });
  const legacyLogin = await fetch(`${api}/login.html`, { redirect: "manual" });
  assert.equal(legacyLogin.status, 302);
  assert.equal(legacyLogin.headers.get("location"), "/");
  const crossOrigin = await globalThis.fetch(`${api}/api/drafts/create`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://evil.test" }, body: "{}" });
  assert.equal(crossOrigin.status, 403);
  const missingOrigin = await globalThis.fetch(`${api}/api/drafts/create`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(missingOrigin.status, 403);
  const post = (url, payload) => fetch(api + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const scan = await post("/api/hotspots/scan", {});
  assert.equal(scan.status, 200, await scan.clone().text());
  const hotspots = await (await fetch(api + "/api/hotspots")).json();
  assert.ok(hotspots.items.some((item) => item.title === "测试热点"));
  const create = await post("/api/drafts/create", { title: "端到端测试", link: "https://example.org/news" });
  assert.equal(create.status, 200, await create.clone().text());
  const created = await create.json();
  const originalRevision = created.draft.revision;
  const article = "# 端到端测试\n\n这是测试内容。\n";
  const save = await post("/api/drafts/save", { folder: created.folder, revision: originalRevision, article });
  assert.equal(save.status, 200, await save.clone().text());
  const saved = await save.json();
  assert.equal(saved.draft.article, article);
  const stale = await post("/api/drafts/save", { folder: created.folder, revision: originalRevision, article: "过期内容" });
  assert.equal(stale.status, 409);
  const preview = await post("/api/draft/preview", { folder: created.folder, article });
  assert.equal(preview.status, 200);
  assert.match((await preview.json()).html, /端到端测试/);
  const distribute = await post("/api/distribute", { folder: created.folder });
  assert.equal(distribute.status, 200, await distribute.clone().text());
  assert.ok((await distribute.json()).outputs.length > 0);
  async function fixtureDraft(name, leadingCover) {
    const folder = `content/01-草稿/${name}`;
    const dir = path.join(fixture, folder);
    await fs.mkdir(path.join(dir, "assets"), { recursive: true });
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    await fs.writeFile(path.join(dir, "assets", "cover.png"), image);
    await fs.writeFile(path.join(dir, "assets", "inline.png"), image);
    const article = `${leadingCover ? "![封面](assets/cover.png)\n\n" : ""}# 测试文章\n\n${"这是一篇测试正文，用来检查图片上传过程。".repeat(9)}\n\n## 讨论\n\n![插图](assets/inline.png)\n`;
    await Promise.all([
      fs.writeFile(path.join(dir, "article.md"), article),
      fs.writeFile(path.join(dir, "brief.md"), "这是具体的选题动机，记录开发者面对真实工程问题时希望验证什么以及为什么。"),
      fs.writeFile(path.join(dir, "sources.md"), "https://example.org/source"),
      fs.writeFile(path.join(dir, "dist", "wechat.html"), "<p><img src=\"../assets/inline.png\"></p>"),
      fs.writeFile(path.join(dir, "dist", "manifest.json"), JSON.stringify({ outputs: [{ channel: "wechat", path: `${folder}/dist/wechat.html` }] }))
    ]);
    return { folder, article, dir };
  }
  for (const [name, leadingCover] of [["existing", true], ["generated", false]]) {
    const draft = await fixtureDraft(name, leadingCover);
    const before = requests.length;
    const response = await fetch(`${api}/api/wechat/draft`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: draft.folder }) });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    assert.equal(data.thumbnail.source, leadingCover ? "article-cover" : "ai-generated-cover");
    assert.equal(data.thumbnail.accessToken, undefined);
    if (!leadingCover) {
      assert.match(data.thumbnail.path, /cover-devto-.*\.png$/);
      assert.equal((await sharp(path.join(fixture, data.thumbnail.path)).metadata()).width, 640);
    }
    assert.equal(await fs.readFile(path.join(draft.dir, "article.md"), "utf8"), draft.article);
    const received = requests.slice(before);
    assert.equal(received.some((r) => r.path === "/generate"), !leadingCover);
    assert.equal(received.filter((r) => r.path === "/cgi-bin/material/add_material").length, 1);
    assert.equal(received.filter((r) => r.path === "/cgi-bin/media/uploadimg").length, 1);
    const uploaded = JSON.parse(received.find((r) => r.path === "/cgi-bin/draft/add").body);
    assert.equal(uploaded.articles[0].thumb_media_id, "fake-thumb");
    assert.match(uploaded.articles[0].content, /https:\/\/mmbiz\.qpic\.cn\/mock\.png/);
  }
  const assetDraft = await fixtureDraft("assets", true);
  const libraryPath = path.join(fixture, "assets", "brand", "asset-library.json");
  await fs.mkdir(path.dirname(libraryPath), { recursive: true });
  await fs.writeFile(libraryPath, JSON.stringify({ version: 1, brand: { name: "Test brand", character: "" }, assets: [] }));
  const emptyPlanResponse = await fetch(`${api}/api/assets/plan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: assetDraft.folder, article: "# 排查 Bug\n\n遇到故障。\n\n## 失败原因\n\n测试没有通过。" }) });
  const emptyPlan = await emptyPlanResponse.json();
  assert.equal(emptyPlanResponse.status, 200, JSON.stringify(emptyPlan));
  assert.equal(emptyPlan.assetPlan.cover.useCharacter, false);
  assert.equal(emptyPlan.assetPlan.inline.length, 0);
  const stickerPath = path.join(fixture, "assets", "brand", "sticker-test.png");
  await fs.writeFile(stickerPath, image);
  await fs.writeFile(libraryPath, JSON.stringify({ version: 1, brand: { name: "Test brand", character: "" }, assets: [{ id: "sticker-test", type: "sticker", path: "assets/brand/sticker-test.png", caption: "Test sticker", moods: ["bug"], tags: ["bug"] }] }));
  const planResponse = await fetch(`${api}/api/assets/plan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: assetDraft.folder, article: "# 排查 Bug\n\n遇到故障。\n\n## 失败原因\n\n测试没有通过。" }) });
  const plan = await planResponse.json();
  assert.equal(planResponse.status, 200, JSON.stringify(plan));
  assert.equal(plan.assetPlan.mode, "rule");
  assert.ok(plan.assetPlan.inline[0].assetId.startsWith("sticker-"));
  assert.equal(plan.assetPlan.inline[0].anchor, "失败原因");
  const copyResponse = await fetch(`${api}/api/assets/copy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: assetDraft.folder, ids: [plan.assetPlan.inline[0].assetId] }) });
  const copied = await copyResponse.json();
  assert.equal(copyResponse.status, 200, JSON.stringify(copied));
  assert.match(copied.results[0].articlePath, /^assets\/brand\/sticker-/);
  assert.ok((await fs.stat(path.join(assetDraft.dir, copied.results[0].articlePath))).isFile());
});
