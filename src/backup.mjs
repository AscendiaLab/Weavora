import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { atomicWrite } from "./fs.mjs";

const included = ["src", "ui", "scripts", "config", "content", "assets", "prompts", "logs", "docs", "design-system", "tests", "package.json", "package-lock.json", "README.md", "LICENSE-NOTICES.md", ".gitignore", ".env", ".env.example", ".cache/auth/users.json"];
function inside(parent, child) { const relative = path.relative(parent, child); return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative)); }
function safePath(root, relative) {
  if (typeof relative !== "string" || !relative || relative.includes("\\") || relative.split("/").some((part) => !part || part === "." || part === "..") || /^[a-z]:/i.test(relative)) throw new Error("备份路径无效");
  const resolved = path.resolve(root, ...relative.split("/"));
  if (!inside(root, resolved) || resolved === root) throw new Error("备份路径越界");
  return resolved;
}
async function walk(root, relative, output) {
  const absolute = safePath(root, relative);
  let info;
  try {
    let current = root;
    for (const part of relative.split("/")) {
      current = path.join(current, part);
      info = await fs.lstat(current);
      if (info.isSymbolicLink()) throw new Error("备份不支持符号链接: " + relative);
    }
  } catch (error) { if (error.code === "ENOENT") return; throw error; }
  if (info.isSymbolicLink()) throw new Error("备份不支持符号链接: " + relative);
  if (info.isDirectory()) {
    for (const child of (await fs.readdir(absolute)).sort()) await walk(root, relative + "/" + child, output);
  } else if (info.isFile()) output.push(relative);
  else throw new Error("备份不支持特殊文件: " + relative);
}
async function hash(file) {
  const digest = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file)) { size += chunk.length; digest.update(chunk); }
  return { size, sha256: digest.digest("hex") };
}
function validEntry(item) {
  return item && typeof item.path === "string" && Number.isSafeInteger(item.size) && item.size >= 0 && /^[a-f0-9]{64}$/.test(item.sha256);
}
export async function createBackup(sourceRoot, destination) {
  const root = path.resolve(sourceRoot), dest = path.resolve(destination);
  if (inside(root, dest) || inside(dest, root)) throw new Error("备份目录必须位于项目目录之外");
  const files = [];
  for (const item of included) await walk(root, item, files);
  await fs.mkdir(dest, { recursive: false, mode: 0o700 });
  const entries = [];
  for (const name of files) {
    const from = safePath(root, name), to = safePath(dest, name);
    await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL);
    entries.push({ path: name, ...await hash(to) });
  }
  await atomicWrite(path.join(dest, "backup-manifest.json"), JSON.stringify({ version: 1, createdAt: new Date().toISOString(), files: entries }, null, 2) + "\n");
  await verifyBackup(dest);
  return { count: entries.length, destination: dest };
}
export async function verifyBackup(backupRoot) {
  const root = path.resolve(backupRoot);
  const manifest = JSON.parse(await fs.readFile(path.join(root, "backup-manifest.json"), "utf8"));
  if (manifest.version !== 1 || !Array.isArray(manifest.files)) throw new Error("备份清单格式无效");
  const seen = new Set();
  for (const item of manifest.files) {
    if (!validEntry(item) || seen.has(item.path)) throw new Error("备份清单包含无效或重复文件");
    seen.add(item.path);
    const file = safePath(root, item.path);
    let current = root;
    for (const part of item.path.split("/")) {
      current = path.join(current, part);
      if ((await fs.lstat(current)).isSymbolicLink()) throw new Error("备份包含符号链接: " + item.path);
    }
    const actual = await hash(file);
    if (actual.size !== item.size || actual.sha256 !== item.sha256) throw new Error("备份校验失败: " + item.path);
  }
  return { count: manifest.files.length, files: manifest.files };
}
export async function restoreBackup(backupRoot, destination) {
  const root = path.resolve(backupRoot), dest = path.resolve(destination);
  if (inside(root, dest) || inside(dest, root)) throw new Error("恢复目录必须与备份目录分开");
  const verified = await verifyBackup(root);
  await fs.mkdir(dest, { recursive: false, mode: 0o700 });
  for (const item of verified.files) {
    const to = safePath(dest, item.path);
    await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    await fs.copyFile(safePath(root, item.path), to, fs.constants.COPYFILE_EXCL);
    const actual = await hash(to);
    if (actual.size !== item.size || actual.sha256 !== item.sha256) throw new Error("恢复校验失败: " + item.path);
  }
  return { count: verified.count, destination: dest };
}
