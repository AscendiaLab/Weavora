import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { createBackup, verifyBackup, restoreBackup } from "../src/backup.mjs";
import { draftContents, draftVersions, revision, saveDraft } from "../src/draft-store.mjs";

async function temp(t) {
  await fs.mkdir(".cache", { recursive: true });
  const dir = await fs.mkdtemp(path.resolve(".cache/reliability-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("同时保存会拒绝过期版本并保留修改前快照", async (t) => {
  const dir = await temp(t);
  await fs.writeFile(path.join(dir, "article.md"), "原始内容");
  const initial = revision(await draftContents(dir));
  const results = await Promise.allSettled([
    saveDraft(dir, { article: "窗口一" }, initial, "测试"),
    saveDraft(dir, { article: "窗口二" }, initial, "测试")
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.equal(rejected.reason.status, 409);
  const saved = await draftContents(dir);
  assert.equal(saved.article, "窗口一");
  const versions = await draftVersions(dir);
  const snapshots = await Promise.all(versions.map((v) => fs.readFile(path.join(dir, "versions", v.id + ".json"), "utf8").then(JSON.parse)));
  assert.ok(snapshots.some((v) => v.article === "原始内容"));
  assert.ok(snapshots.some((v) => v.article === "窗口一"));
  await assert.rejects(saveDraft(dir, { article: "无版本" }, "", "测试"), (error) => error.status === 428);
});

test("备份包含账号与内容，校验篡改并恢复到新目录", async (t) => {
  const dir = await temp(t), source = path.join(dir, "project"), backup = path.join(dir, "backup"), restored = path.join(dir, "restore");
  await fs.mkdir(path.join(source, "content"), { recursive: true });
  await fs.mkdir(path.join(source, ".cache", "auth"), { recursive: true });
  await fs.writeFile(path.join(source, "content", "article.md"), "测试正文");
  await fs.writeFile(path.join(source, ".cache", "auth", "users.json"), '{"users":[]}');
  await fs.writeFile(path.join(source, ".env"), "SECRET=example");
  assert.equal((await createBackup(source, backup)).count, 3);
  assert.equal((await verifyBackup(backup)).count, 3);
  await restoreBackup(backup, restored);
  assert.equal(await fs.readFile(path.join(restored, "content", "article.md"), "utf8"), "测试正文");
  assert.equal(await fs.readFile(path.join(restored, ".cache", "auth", "users.json"), "utf8"), '{"users":[]}');
  await assert.rejects(restoreBackup(backup, restored), { code: "EEXIST" });
  await fs.writeFile(path.join(backup, "content", "article.md"), "被修改");
  await assert.rejects(verifyBackup(backup), /校验失败/);
});

test("外部链接只接受 HTTP 和 HTTPS", async () => {
  const code = await fs.readFile(new URL("../ui/auth-client.js", import.meta.url), "utf8");
  const window = { fetch: async () => {}, };
  const document = { cookie: "", body: { appendChild() {} }, createElement: () => ({ style: {} }) };
  vm.runInNewContext(code, { window, document, location: { pathname: "/account.html" }, URL });
  assert.equal(window.safeExternalUrl("javascript:alert(1)"), "");
  assert.equal(window.safeExternalUrl("data:text/html,abc"), "");
  assert.equal(window.safeExternalUrl("//example.org"), "");
  assert.equal(window.safeExternalUrl("https://example.org/a"), "https://example.org/a");
});

test("编辑器切换草稿时保留只读角色限制", async () => {
  const source = await fs.readFile(new URL("../ui/editor.js", import.meta.url), "utf8");
  const start = source.indexOf("function setArchiveMode(");
  const end = source.indexOf("\nasync function manageArticle(", start);
  assert.ok(start >= 0 && end > start);
  const nodes = new Map();
  const state = { role: "viewer" };
  const context = { state, $: (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {});
    return nodes.get(selector);
  } };
  vm.runInNewContext(source.slice(start, end) + "\nsetArchiveMode(false)", context);
  assert.equal(nodes.get("#articleEditor").readOnly, true);
  assert.equal(nodes.get("#saveButton").disabled, true);
  state.role = "editor";
  vm.runInNewContext("setArchiveMode(false)", context);
  assert.equal(nodes.get("#articleEditor").readOnly, false);
  vm.runInNewContext("setArchiveMode(true)", context);
  assert.equal(nodes.get("#articleEditor").readOnly, true);
});
