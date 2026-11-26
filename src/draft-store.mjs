import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { atomicWrite } from "./fs.mjs";

const fields = ["brief", "article", "sources", "experiment"];
const locks = new Map();
export async function withDraftLock(folder, fn) {
  const previous = locks.get(folder) || Promise.resolve();
  const work = previous.catch(() => {}).then(fn);
  locks.set(folder, work);
  try { return await work; } finally { if (locks.get(folder) === work) locks.delete(folder); }
}
export async function draftContents(folder) {
  const values = await Promise.all(fields.map((name) => fs.readFile(path.join(folder, name + ".md"), "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  })));
  return Object.fromEntries(fields.map((name, index) => [name, values[index]]));
}
export function revision(contents) {
  return createHash("sha256").update(JSON.stringify(fields.map((name) => contents[name] || ""))).digest("hex");
}
export async function draftVersions(folder) {
  const directory = path.join(folder, "versions");
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const versions = [];
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".json")).sort((a, b) => b.name.localeCompare(a.name)).slice(0, 40)) {
    const snapshot = await fs.readFile(path.join(directory, entry.name), "utf8").then(JSON.parse).catch(() => null);
    if (snapshot) versions.push({ id: entry.name.replace(/\.json$/, ""), createdAt: snapshot.createdAt, reason: snapshot.reason || "手动保存", characters: String(snapshot.article || "").replace(/\s/g, "").length });
  }
  return versions;
}
export async function saveDraftVersion(folder, payload, reason = "手动保存") {
  const snapshot = Object.fromEntries(fields.map((name) => [name, String(payload[name] || "")]));
  const fingerprint = createHash("sha1").update(fields.map((name) => snapshot[name]).join("\n---\n")).digest("hex").slice(0, 10);
  const id = new Date().toISOString().replace(/[:.]/g, "-") + "-" + fingerprint;
  const directory = path.join(folder, "versions");
  await fs.mkdir(directory, { recursive: true });
  if ((await draftVersions(folder)).some((item) => item.id.endsWith(fingerprint))) return null;
  await atomicWrite(path.join(directory, id + ".json"), JSON.stringify({ id, createdAt: new Date().toISOString(), reason, ...snapshot }, null, 2) + "\n");
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = entries.filter((item) => item.isFile() && item.name.endsWith(".json")).sort((a, b) => b.name.localeCompare(a.name));
  for (const entry of files.slice(40)) await fs.rm(path.join(directory, entry.name), { force: true });
  return id;
}
export async function saveDraft(folder, payload, expectedRevision, reason) {
  return withDraftLock(folder, async () => {
    const before = await draftContents(folder);
    if (!expectedRevision || revision(before) !== expectedRevision) {
      const error = new Error(expectedRevision ? "草稿已被其他窗口修改，请复制当前内容后重新加载。" : "缺少草稿版本，请重新加载页面。");
      error.status = expectedRevision ? 409 : 428;
      throw error;
    }
    const next = { ...before };
    for (const name of fields) if (typeof payload[name] === "string") next[name] = payload[name];
    await saveDraftVersion(folder, before, "修改前备份");
    for (const name of fields) if (typeof payload[name] === "string") await atomicWrite(path.join(folder, name + ".md"), next[name]);
    const versionId = await saveDraftVersion(folder, next, reason);
    return { versionId, revision: revision(next) };
  });
}
