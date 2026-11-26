import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

export async function atomicWrite(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), "." + path.basename(file) + "." + randomBytes(12).toString("hex") + ".tmp");
  try {
    await fs.writeFile(temp, data, { flag: "wx", mode: 0o600 });
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

export async function ensureProjectDirs(root) {
  const dirs = [
    "content/00-选题",
    "content/01-草稿",
    "content/02-已发布",
    "content/03-素材/inbox",
    "content/04-模板",
    "content/05-热点",
    "content/06-分发",
    "prompts",
    "logs"
  ];
  await Promise.all(dirs.map((dir) => fs.mkdir(path.join(root, dir), { recursive: true })));
}

export async function writeText(file, text) {
  await atomicWrite(file, text);
}

export async function writeJson(file, value) {
  await writeText(file, JSON.stringify(value, null, 2) + "\n");
}

export function dateStamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return get("year") + "-" + get("month") + "-" + get("day");
}

export function slugify(input) {
  const value = String(input || "未命名文章").trim().toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return value || "untitled";
}



