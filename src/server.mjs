import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.mjs";
import { createHotspotRoutes } from "./hotspot-routes.mjs";
import { distributeDraft } from "./distribute.mjs";
import { createPublishingRoutes } from "./publishing-routes.mjs";
import { createDraft, createPrompt } from "./articles.mjs";
import { renderDraft, renderEditorialWechat, stripFrontmatter, usesEditorialWechat } from "./render.mjs";
import { marked } from "marked";
import { addWechatDraft, fetchWechatAccessToken, publicWechatSettings, testWechatConnection, uploadWechatThumb, uploadWechatArticleImage } from "./wechat.mjs";
import { generateDevtoImage, publicDevtoImageSettings } from "./devto-image.mjs";
import sharp from "sharp";
import { learnStyle, readStyleProfile, stylePrompt } from "./style.mjs";
import { atomicWrite } from "./fs.mjs";
import { draftContents, draftVersions, revision, saveDraft, withDraftLock } from "./draft-store.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const uiRoot = path.join(root, "ui");
const port = Number(process.env.WEAVORA_PORT || 4173);
const WORKFLOW_STATUSES = ["discovered", "triage", "draft", "verification", "ready", "published", "reviewed"];
const WORKFLOW_LABELS = {
  discovered: "发现",
  triage: "待评估",
  draft: "草稿",
  verification: "核验",
  ready: "待分发",
  published: "已发布",
  reviewed: "已复盘"
};
const PUBLISH_STATUSES = ["ready_for_review", "scheduled", "draft_uploaded", "published", "failed", "skipped"];
let imageCacheWritePromise = Promise.resolve();

// Keep generated covers focused on the article topic; brand assets are optional.
const WEAVORA_COVER_STYLE = [
  "生成一张完整的技术文章封面，比例 16:9。围绕文章的实际主题选择单一、清晰的主视觉，保留足够留白供后期排版。",
  "使用克制的编辑插画或可信的真实场景，颜色和构图跟随主题，不套用固定配色和装饰模板。",
  "除非用户明确选择了自己的品牌素材，否则不要生成头像、吉祥物、Logo、水印或品牌标签。不要让图片模型生成标题文字。"
].join(" ");

function weavoraCoverPrompt(title, excerpt, useCharacter = false) {
  const subject = useCharacter
  const brand = useCharacter ? "将素材库中选定的品牌角色自然融入场景，保留角色本身，不要重新绘制。" : "只呈现文章主题，不添加人物、头像、贴纸或 Logo。";
  return `${WEAVORA_COVER_STYLE} ${brand} 标题为《${title}》，文章主题与关键对象：${excerpt}。图片不生成文字。`;
}

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon"
};

function json(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(value));
}

function safeProjectPath(relativePath) {
  const resolved = path.resolve(root, relativePath || "");
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw new Error("路径不在项目目录内");
  return resolved;
}

async function saveRemoteImage(relativeFolder, url, kind = "article") {
  const folderPath = safeProjectPath(relativeFolder);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  let response;
  try {
    response = await fetch(url, { signal: controller.signal, headers: { "User-Agent": "Weavora-Media-Workbench/0.2" } });
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("图片结果下载超时，dev.to 已生成但本地保存失败，请稍后重试");
    throw error;
  } finally { clearTimeout(timer); }
  if (!response.ok) throw new Error("图片下载失败（HTTP " + response.status + "）");
  const contentType = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
  if (!contentType.startsWith("image/")) throw new Error("dev.to 返回的内容不是图片");
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > 15 * 1024 * 1024) throw new Error("图片超过 15 MB，已停止下载");
  const extension = ({ "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif" })[contentType] || ".png";
  const targetDir = path.join(folderPath, "assets", "generated");
  await fs.mkdir(targetDir, { recursive: true });
  const prefix = kind === "cover" ? "cover-devto-" : "inline-devto-";
  const filename = prefix + new Date().toISOString().replace(/[:.]/g, "-") + extension;
  const target = path.join(targetDir, filename);
  await fs.writeFile(target, Buffer.from(await response.arrayBuffer()));
  return { path: path.relative(root, target).replaceAll(path.sep, "/"), articlePath: path.relative(folderPath, target).replaceAll(path.sep, "/"), mimeType: contentType, url };
}

function imageCacheKey(prompt, kind, aspectRatio, brandAssetId = "") {
  return createHash("sha1").update([String(prompt || "").trim(), kind, aspectRatio || "", brandAssetId].join("\n")).digest("hex");
}

async function readImageCache(folderPath) {
  return readJson(path.join(folderPath, "image-cache.json"), {});
}

async function saveImageCache(folderPath, cache) {
  const file = path.join(folderPath, "image-cache.json");
  const write = imageCacheWritePromise.then(async () => {
    const current = await readJson(file, {});
    await writeJson(file, { ...current, ...cache });
  });
  imageCacheWritePromise = write.catch(() => {});
  await write;
}

async function mapLimit(items, limit, worker) {
  const output = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      output[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return output;
}

async function generateDraftImage(config, folder, payload) {
  const kind = payload.kind === "cover" ? "cover" : "article";
  const aspectRatio = String(payload.aspectRatio || (kind === "cover" ? "16:9" : "4:3"));
  const rawPrompt = String(payload.prompt || "").trim();
  const coverTitle = String(payload.coverTitle || payload.title || "").trim();
  if (!rawPrompt) throw new Error("图片描述不能为空");
  const requestedBrandAssetId = kind === "cover" ? String(payload.brandAssetId || "").trim() : "";
  const identityLock = Boolean(requestedBrandAssetId);
  const identityInstruction = identityLock
    ? "\nA selected user-owned brand asset will be composited afterward. Leave clear space for it and do not redraw the character."
    : "";
  const titleInstruction = kind === "cover" && coverTitle
    ? `\n封面必须使用这个准确主标题，不要改写、替换或另造标题：《${coverTitle}》。标题只放在左侧标题区，右侧不要出现额外文字。`
    : "";
  const prompt = kind === "cover" ? `${rawPrompt}\n${WEAVORA_COVER_STYLE}${titleInstruction}${identityInstruction}`.trim() : rawPrompt;
  const folderPath = draftFolderPath(folder);
  let brandAssetId = requestedBrandAssetId;
  if (brandAssetId) {
    const library = await readAssetLibrary();
    const asset = library.assets.find((item) => item.id === brandAssetId && ["brand-avatar", "sticker"].includes(item.type));
    if (!asset) throw new Error("Selected brand asset does not exist: " + brandAssetId);
  }
  const key = imageCacheKey(`${prompt}\n${kind === "cover" ? coverTitle : ""}`, kind, aspectRatio, brandAssetId);
  const cache = await readImageCache(folderPath);
  const hit = cache[key];
  if (hit?.path && await fs.stat(safeProjectPath(hit.path)).catch(() => null)) {
    return { ok: true, cached: true, provider: hit.provider || "dev.to", sourceUrl: hit.sourceUrl || "", kind, alt: String(payload.alt || hit.alt || "").trim().slice(0, 120), path: hit.path, articlePath: hit.articlePath, mimeType: hit.mimeType, imageUrl: "/api/image?path=" + encodeURIComponent(hit.path) };
  }
  const generated = await generateDevtoImage({ prompt, ...config.devto });
  let saved = await saveRemoteImage(folder, generated.url, kind);
  if (brandAssetId) {
    const library = await readAssetLibrary();
    const asset = library.assets.find((item) => item.id === brandAssetId && ["brand-avatar", "sticker"].includes(item.type));
    if (!asset) throw new Error("Selected brand asset does not exist: " + brandAssetId);
    const background = safeProjectPath(saved.path);
    const metadata = await sharp(background).metadata();
    if (!metadata.width || !metadata.height) throw new Error("无法读取封面图片尺寸");
    const width = Math.min(metadata.width, 1600);
    const height = Math.max(1, Math.round(metadata.height * width / metadata.width));
    const overlayWidth = Math.max(1, Math.min(680, Math.round(width * 0.36)));
    const overlayHeight = Math.max(1, Math.round(height * 0.48));
    const overlay = await sharp(safeProjectPath(asset.path)).resize({ width: overlayWidth, height: overlayHeight, fit: "inside" }).png().toBuffer();
    const overlaySize = await sharp(overlay).metadata();
    const inset = Math.max(0, Math.round(width * 0.035));
    const target = path.join(folderPath, "assets", "generated", "cover-devto-" + new Date().toISOString().replace(/[:.]/g, "-") + "-identity.png");
    await sharp(background).resize({ width }).composite([{ input: overlay, left: Math.max(0, width - overlaySize.width - inset), top: Math.max(0, height - overlaySize.height - inset) }]).png({ compressionLevel: 8 }).toFile(target);
    saved = { ...saved, path: path.relative(root, target).replaceAll(path.sep, "/"), articlePath: path.relative(folderPath, target).replaceAll(path.sep, "/"), mimeType: "image/png" };
  }
  cache[key] = { ...saved, provider: generated.provider, sourceUrl: generated.url, kind, aspectRatio, brandAssetId, alt: String(payload.alt || "").trim().slice(0, 120), promptPreview: prompt.slice(0, 160), createdAt: new Date().toISOString() };
  await saveImageCache(folderPath, cache);
  return { ok: true, cached: false, provider: generated.provider, sourceUrl: generated.url, kind, alt: String(payload.alt || "").trim().slice(0, 120), path: saved.path, articlePath: saved.articlePath, mimeType: saved.mimeType, imageUrl: "/api/image?path=" + encodeURIComponent(saved.path) };
}

async function latestFile(folder, extension) {
  const dir = path.join(root, folder);
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith(extension)).map((entry) => entry.name).sort().at(-1) || null;
}

async function latestDigest() {
  const dir = path.join(root, "content", "05-热点", "digests");
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const file = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => entry.name).sort().at(-1);
  return file ? readJson(path.join(dir, file), null) : null;
}

async function readJson(file, fallback) {
  return fs.readFile(file, "utf8").then((text) => JSON.parse(text.replace(/^\uFEFF/, ""))).catch(() => fallback);
}

async function writeJson(file, value) {
  await atomicWrite(file, JSON.stringify(value, null, 2) + "\n");
}

async function readEnvText() {
  return fs.readFile(path.join(root, ".env"), "utf8").catch(() => "");
}

function updateEnvValue(text, key, value) {
  const lines = String(text || "").split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith(key + "="));
  const line = key + "=" + value;
  if (index >= 0) lines[index] = line;
  else lines.push(line);
  return lines.filter((line, lineIndex) => line || lineIndex < lines.length - 1).join("\n").replace(/\n*$/, "\n");
}

async function saveSettings(payload) {
  const baseUrl = String(payload.baseUrl || "").trim().replace(/\/+$/, "");
  const model = String(payload.model || "").trim();
  const wireApi = payload.wireApi === "responses" ? "responses" : "chat_completions";
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) throw new Error("API Base URL 必须是 http:// 或 https:// 地址");
  if (!model) throw new Error("模型名称不能为空");
  let envText = await readEnvText();
  envText = updateEnvValue(envText, "OPENAI_BASE_URL", baseUrl);
  envText = updateEnvValue(envText, "OPENAI_MODEL", model);
  envText = updateEnvValue(envText, "OPENAI_WIRE_API", wireApi);
  if (payload.apiKey && String(payload.apiKey).trim()) {
    envText = updateEnvValue(envText, "OPENAI_API_KEY", String(payload.apiKey).trim());
    process.env.OPENAI_API_KEY = String(payload.apiKey).trim();
  } else if (payload.clearApiKey) {
    envText = updateEnvValue(envText, "OPENAI_API_KEY", "");
    process.env.OPENAI_API_KEY = "";
  }
  const lookbackHours = Math.max(1, Math.min(720, Number(payload.lookbackHours || 24)));
  const hotspotLimit = Math.max(1, Math.min(100, Number(payload.hotspotLimit || 20)));
  const aiLimit = Math.max(1, Math.min(50, Number(payload.aiLimit || 8)));
  envText = updateEnvValue(envText, "HOTSPOT_LOOKBACK_HOURS", String(lookbackHours));
  envText = updateEnvValue(envText, "HOTSPOT_LIMIT", String(hotspotLimit));
  envText = updateEnvValue(envText, "HOTSPOT_AI_LIMIT", String(aiLimit));
  const devtoEndpoint = String(payload.devtoEndpoint || process.env.DEVTO_IMAGE_ENDPOINT || "https://dev.to/ai_image_generations").trim().replace(/\/+$/, "");
  if (!/^https:\/\/dev\.to\//i.test(devtoEndpoint)) throw new Error("dev.to 图片接口必须使用 https://dev.to/ 地址");
  envText = updateEnvValue(envText, "DEVTO_IMAGE_ENDPOINT", devtoEndpoint);
  if (payload.devtoCookie && String(payload.devtoCookie).trim()) envText = updateEnvValue(envText, "DEVTO_SESSION_COOKIE", String(payload.devtoCookie).trim());
  else if (payload.clearDevtoCookie) envText = updateEnvValue(envText, "DEVTO_SESSION_COOKIE", "");
  if (payload.devtoCsrfToken && String(payload.devtoCsrfToken).trim()) envText = updateEnvValue(envText, "DEVTO_CSRF_TOKEN", String(payload.devtoCsrfToken).trim());
  else if (payload.clearDevtoCsrfToken) envText = updateEnvValue(envText, "DEVTO_CSRF_TOKEN", "");
  process.env.OPENAI_BASE_URL = baseUrl;
  process.env.OPENAI_MODEL = model;
  process.env.OPENAI_WIRE_API = wireApi;
  process.env.HOTSPOT_LOOKBACK_HOURS = String(lookbackHours);
  process.env.HOTSPOT_LIMIT = String(hotspotLimit);
  process.env.HOTSPOT_AI_LIMIT = String(aiLimit);
  process.env.DEVTO_IMAGE_ENDPOINT = devtoEndpoint;
  if (payload.devtoCookie || payload.clearDevtoCookie) process.env.DEVTO_SESSION_COOKIE = payload.clearDevtoCookie ? "" : String(payload.devtoCookie).trim();
  if (payload.devtoCsrfToken || payload.clearDevtoCsrfToken) process.env.DEVTO_CSRF_TOKEN = payload.clearDevtoCsrfToken ? "" : String(payload.devtoCsrfToken).trim();
  await fs.writeFile(path.join(root, ".env"), envText, "utf8");
  return { baseUrl, model, wireApi, lookbackHours, hotspotLimit, aiLimit, devto: publicDevtoImageSettings(await loadConfig(root)) };
}

async function saveWechatSettings(payload) {
  const appId = String(payload.appId || "").trim();
  const appSecret = String(payload.appSecret || "").trim();
  const author = String(payload.author || "").trim().slice(0, 8);
  const sourceUrl = String(payload.sourceUrl || "").trim().slice(0, 1024);
  const thumbMediaId = String(payload.thumbMediaId || "").trim();
  const thumbPath = String(payload.thumbPath || "").trim();
  if (appId && !/^[\w-]{6,64}$/.test(appId)) throw new Error("微信公众号 AppID 格式看起来不正确");
  if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) throw new Error("来源链接必须以 http:// 或 https:// 开头");
  let envText = await readEnvText();
  envText = updateEnvValue(envText, "WECHAT_APP_ID", appId);
  if (appSecret) envText = updateEnvValue(envText, "WECHAT_APP_SECRET", appSecret);
  else if (payload.clearAppSecret) envText = updateEnvValue(envText, "WECHAT_APP_SECRET", "");
  envText = updateEnvValue(envText, "WECHAT_AUTHOR", author);
  envText = updateEnvValue(envText, "WECHAT_SOURCE_URL", sourceUrl);
  envText = updateEnvValue(envText, "WECHAT_THUMB_MEDIA_ID", thumbMediaId);
  envText = updateEnvValue(envText, "WECHAT_THUMB_PATH", thumbPath);
  process.env.WECHAT_APP_ID = appId;
  if (appSecret || payload.clearAppSecret) process.env.WECHAT_APP_SECRET = appSecret;
  process.env.WECHAT_AUTHOR = author;
  process.env.WECHAT_SOURCE_URL = sourceUrl;
  process.env.WECHAT_THUMB_MEDIA_ID = thumbMediaId;
  process.env.WECHAT_THUMB_PATH = thumbPath;
  await fs.writeFile(path.join(root, ".env"), envText, "utf8");
  return publicWechatSettings(await loadConfig(root));
}

async function publicSettings() {
  const config = await loadConfig(root);
  return {
    aiConfigured: Boolean(config.ai.apiKey),
    baseUrl: config.ai.baseUrl,
    model: config.ai.model,
    wireApi: config.ai.wireApi,
    lookbackHours: config.hotspot.lookbackHours,
    hotspotLimit: config.hotspot.limit,
    aiLimit: config.ai.aiLimit,
    provider: config.ai.baseUrl.includes("goupiti.chendahuang.top") ? "sub2api" : "openai-compatible",
    devtoImage: publicDevtoImageSettings(config)
  };
}

async function modelDirectory() {
  const config = await loadConfig(root);
  if (!config.ai.apiKey) return { configured: false, models: [], message: "请先配置 API Key" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.min(config.ai.timeoutMs || 90000, 15000));
  try {
    const response = await fetch(config.ai.baseUrl + "/models", { headers: { "Authorization": "Bearer " + config.ai.apiKey }, signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error?.message || "模型目录请求失败（HTTP " + response.status + "）");
    const models = Array.isArray(data.data) ? data.data.map((item) => ({ id: String(item.id || item.name || ""), ownedBy: String(item.owned_by || item.ownedBy || "") })).filter((item) => item.id).slice(0, 200) : [];
    return { configured: true, models, fetchedAt: new Date().toISOString(), current: config.ai.model };
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("模型目录请求超时");
    throw error;
  } finally { clearTimeout(timeout); }
}

async function onboardingStatus() {
  const config = await loadConfig(root);
  const sources = config.sourceConfig.sources || [];
  const drafts = await readDrafts();
  const latest = await latestFile("content/05-热点", ".json");
  const profile = config.profile || {};
  const checks = [
    { id: "profile", label: "完成品牌档案", done: Boolean(profile.brandName && profile.positioning && profile.audience), action: "打开品牌档案" },
    { id: "sources", label: "至少启用一个热点来源", done: sources.some((item) => item.enabled), action: "检查来源" },
    { id: "ai", label: "配置并测试 AI 接口", done: Boolean(config.ai.apiKey && config.ai.baseUrl && config.ai.model), action: "打开设置" },
    { id: "scan", label: "完成一次热点扫描", done: Boolean(latest), action: "刷新来源" },
    { id: "draft", label: "创建第一篇草稿", done: drafts.length > 0, action: "新建文章" }
  ];
  const first = checks.find((item) => !item.done);
  return { complete: checks.every((item) => item.done), checks, next: first?.id || "done", nextAction: first?.action || "开始写作", draftCount: drafts.length, generatedAt: new Date().toISOString() };
}

async function publicProfile() {
  const config = await loadConfig(root);
  return config.profile;
}

function defaultWorkflow() {
  return { status: "draft", scheduledAt: "", publishedAt: "", notes: "", channels: {}, updatedAt: "" };
}

async function readWorkflow(folderPath) {
  const stored = await readJson(path.join(folderPath, "workflow.json"), {});
  const workflow = { ...defaultWorkflow(), ...stored };
  if (!WORKFLOW_STATUSES.includes(workflow.status)) workflow.status = "draft";
  if (!workflow.channels || typeof workflow.channels !== "object") workflow.channels = {};
  return workflow;
}

async function writeWorkflow(folderPath, workflow) {
  const next = { ...defaultWorkflow(), ...workflow, updatedAt: new Date().toISOString() };
  if (!WORKFLOW_STATUSES.includes(next.status)) throw new Error("不支持的内容状态");
  if (!next.channels || typeof next.channels !== "object") next.channels = {};
  await writeJson(path.join(folderPath, "workflow.json"), next);
  return next;
}

async function writePublishedRecord(folder, draft, workflow) {
  const file = path.join(root, "content", "02-已发布", path.basename(folder) + ".json");
  await writeJson(file, {
    title: draft.title,
    folder,
    publishedAt: workflow.publishedAt || new Date().toISOString(),
    channels: workflow.channels || {},
    notes: workflow.notes || "",
    updatedAt: workflow.updatedAt || new Date().toISOString()
  });
  return path.relative(root, file);
}

function previewDocument(markdown, folder = "") {
  const article = String(markdown || "");
  const editorial = usesEditorialWechat(article);
  let body = editorial ? renderEditorialWechat(article, { includeTitle: true }) : marked.parse(stripFrontmatter(article), { gfm: true, breaks: false });
  const previewFolder = String(folder || "").replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  body = body.replace(/(<img\b[^>]*\bsrc=")([^"]+)("[^>]*>)/gi, (full, prefix, src, suffix) => {
    const value = String(src || "").trim();
    if (!value || /^(?:https?:|data:|blob:|\/api\/image\?)/i.test(value) || !previewFolder) return full;
    const target = path.posix.normalize(path.posix.join(previewFolder, value));
    if (target.startsWith("../") || target.includes("/../") || !target.startsWith(previewFolder + "/")) return full;
    return prefix + "/api/image?path=" + encodeURIComponent(target) + suffix;
  });
  if (editorial)
    return "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Weavora · 本地预览</title></head><body style=\"margin:0\">" + body + "</body></html>";

  const head = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Weavora · 本地预览</title><style>" +
    ":root{color-scheme:light}*{box-sizing:border-box}body{margin:0;background:#f7f9f9;color:#222;font-family:-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"Microsoft YaHei\",sans-serif}" +
    ".preview-meta{max-width:677px;margin:0 auto;padding:18px 24px 0;color:#536471;font-size:12px}article{max-width:677px;margin:12px auto 48px;padding:34px 36px 48px;background:#fff;color:#222;font-size:16px;line-height:1.9}" +
    "article h1{margin:0 0 26px;padding-bottom:14px;border-bottom:3px solid #3d8ef7;font-size:30px;line-height:1.35;letter-spacing:-.04em;color:#07152f}article h2{margin:34px 0 14px;padding:9px 12px;border-left:4px solid #3d8ef7;background:#f2f7fc;font-size:22px;line-height:1.45;color:#102a43}article h3{margin:24px 0 10px;font-size:18px;color:#0d4e8f}article p{margin:0 0 18px;line-height:1.95;letter-spacing:.01em}article strong{color:#0d4e8f}article em{color:#d26035;font-style:normal}" +
    "article blockquote{margin:20px 0;padding:13px 16px;border-left:4px solid #3d8ef7;background:#f2f7fc;color:#40566b;font-size:15px;line-height:1.85}article pre{overflow:auto;padding:16px;background:#0b1f35;color:#e6f1ff;border-radius:8px;font:13px/1.7 ui-monospace,SFMono-Regular,Consolas,monospace}" +
    "article code{padding:2px 5px;border-radius:4px;background:#eef3f8;color:#0d4e8f;font:.9em ui-monospace,SFMono-Regular,Consolas,monospace}article pre code{padding:0;background:transparent;color:inherit}article a{color:#0878bd}article img{display:block;width:100%;max-width:100%;height:auto;margin:14px auto 24px;border-radius:8px}article ul,article ol{margin:8px 0 22px;padding:14px 18px 14px 34px;background:#fbf7f0;border:1px solid #eee2d1;border-radius:8px}article li{margin:7px 0;line-height:1.8}article hr{height:1px;margin:30px 0;border:0;background:linear-gradient(90deg,#3d8ef7,#dce8f4,transparent)}" +
    "@media(max-width:720px){article{margin:8px 12px 32px;padding:26px 22px 36px}.preview-meta{padding:12px 20px 0}}</style></head><body><div class=\"preview-meta\">Weavora · 本地公众号预览</div><article>";
  return head + body + "</article></body></html>";
}

function responseText(data) {
  if (typeof data?.output_text === "string" && data.output_text.trim()) return data.output_text.trim();
  if (typeof data?.response?.output_text === "string" && data.response.output_text.trim()) return data.response.output_text.trim();
  const output = data?.output || data?.response?.output;
  if (Array.isArray(output)) {
    const text = output.flatMap((item) => Array.isArray(item?.content) ? item.content : [item])
      .map((item) => typeof item === "string" ? item : item?.text || item?.content?.text || "")
      .filter(Boolean).join("\n").trim();
    if (text) return text;
  }
  const choiceContent = data?.choices?.[0]?.message?.content;
  if (Array.isArray(choiceContent)) return choiceContent.map((item) => item?.text || "").filter(Boolean).join("\n").trim();
  if (typeof choiceContent === "string" && choiceContent.trim()) return choiceContent.trim();
  return "";
}

async function requestAi(config, protocol, system, user, options = {}) {
  const isResponses = protocol === "responses";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.ai.timeoutMs || 90000);
  let response;
  try {
    response = await fetch(config.ai.baseUrl + (isResponses ? "/responses" : "/chat/completions"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + config.ai.apiKey },
      signal: controller.signal,
      body: JSON.stringify(isResponses ? {
        model: config.ai.model,
        temperature: options.temperature ?? 0.2,
        input: [
          { role: "system", content: [{ type: "input_text", text: system }] },
          { role: "user", content: [{ type: "input_text", text: user }] }
        ]
      } : {
        model: config.ai.model,
        temperature: options.temperature ?? 0.2,
        messages: [{ role: "system", content: system }, { role: "user", content: user }]
      })
    });
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("AI 请求超时，请检查网络或稍后重试");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data.error?.message || data.message || "AI 请求失败") + "（HTTP " + response.status + "）");
  const content = responseText(data);
  if (!content) throw new Error("AI 没有返回可读内容");
  return content;
}

async function aiChat(config, system, user, options = {}) {
  if (!config.ai.apiKey) throw new Error("未配置 OPENAI_API_KEY，暂时不能调用 AI");
  const preferred = config.ai.wireApi === "responses" ? ["responses", "chat_completions"] : ["chat_completions", "responses"];
  const errors = [];
  for (const protocol of preferred) {
    try { return await requestAi(config, protocol, system, user, options); }
    catch (error) { errors.push(protocol + "：" + error.message); }
  }
  throw new Error(errors.length ? errors.join("；") : "AI 请求失败");
}

function parseJsonContent(content) {
  const clean = String(content || "").replace(/^\s*\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60\s*$/i, "").trim();
  try { return JSON.parse(clean); } catch {}
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start >= 0 && end > start) return JSON.parse(clean.slice(start, end + 1));
  throw new Error("AI 返回的 JSON 无法解析");
}

function cleanMarkdownContent(content, original = "") {
  let clean = String(content || "")
    .replace(/^\s*\x60\x60\x60(?:markdown|md)?\s*/i, "")
    .replace(/\s*\x60\x60\x60\s*$/i, "")
    .trim();
  const scaffoldMarkers = ["用 2—3 段说明本文要回答的问题和结论。", "只写已核验的信息，并在 sources.md 中保留原始链接。", "记录环境、步骤、代码、结果和失败尝试。", "说明读者什么时候应该采用，什么时候不应该采用。", "给出明确判断，不用空泛的宣传语。"];
  if (scaffoldMarkers.some((marker) => clean.includes(marker))) {
    clean = clean
      .split(/\r?\n/)
      .filter((line) => !scaffoldMarkers.some((marker) => line.includes(marker)))
      .filter((line) => !/^##\s+(先说结论|背景与事实|我的实践|对开发者的影响|结论)\s*$/.test(line.trim()))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  const frontmatter = String(original || "").match(/^---\s*\n[\s\S]*?\n---\s*/)?.[0];
  return frontmatter && !/^---\s*\n/.test(clean) ? frontmatter + "\n" + clean : clean;
}

function fallbackHotspotDigest(items) {
  const list = items.slice(0, 8);
  const keywords = new Map();
  for (const item of items) for (const tag of item.matched || []) keywords.set(tag, (keywords.get(tag) || 0) + 1);
  const trends = [...keywords.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([tag, count]) => tag + "（" + count + " 条）");
  return {
    mode: "rules",
    overview: "当前窗口共收集 " + items.length + " 条技术信号，优先关注评分靠前且有原始链接的条目。",
    trends,
    angles: list.slice(0, 3).map((item) => item.title),
    watchlist: list.slice(0, 5).map((item) => item.sourceName + " · " + item.title)
  };
}

function checkArticle(article, sources, experiment, styleProfile = null) {
  const body = stripFrontmatter(String(article || ""));
  const sourceText = String(sources || "");
  const experimentText = String(experiment || "");
  const links = [...new Set(sourceText.match(/https?:\/\/[^\s)>]+/gi) || [])];
  const articleLinks = [...new Set(body.match(/https?:\/\/[^\s)>]+/gi) || [])];
  const numericClaims = body.match(/(?:\b\d+(?:\.\d+){1,3}\b|\b\d+(?:\.\d+)?%|\b\d+\s*(?:元|美元|ms|秒|GB|MB|kB)\b)/gi) || [];
  const templatePhrases = ["本文将", "一文看懂", "全面解析", "在当今", "随着人工智能不断发展", "综上所述", "值得注意的是", "首先，", "其次，", "最后，"].filter((phrase) => body.includes(phrase));
  const processNarrationPhrases = ["先记下我看到", "我看到这条", "写到这里", "下面这些不是", "如果作者本人在", "采集时间是", "手上也只有标题"].filter((phrase) => body.includes(phrase));
  const headings = body.match(/^##\s+\S+/gm) || [];
  const listItems = body.match(/^\s*[-*]\s+\S+/gm) || [];
  const editorialMarkers = body.match(/(?:^|\n)\s*[【\[](?:事实|观点|实践|待核验|编辑说明|阅读约定)[】\]]/g) || [];
  const consecutiveLists = body.match(/(?:^|\n)(?:\s*[-*]\s+\S+\s*\n){3,}/g) || [];
  const concreteDetails = [
    ...(body.match(/(?:\b\d+(?:\.\d+)?%?|\b\d+(?:\.\d+)?\s*(?:元|美元|ms|秒|分钟|小时|GB|MB|kB|次|条|个|人|天|年)\b)/gi) || []),
    ...(body.match(/```[\s\S]*?```|`[^`]+`/g) || []),
    ...(articleLinks || [])
  ];
  const gates = { maxHeadings: 4, maxListItems: 8, minConcreteDetails: 2, banProcessNarration: true, banEditorialDisclaimers: true, ...(styleProfile?.qualityGates || {}) };
  const paragraphs = body.split(/\n\s*\n/).filter((item) => item.trim() && !/^#{1,6}\s/.test(item.trim()));
  const averageParagraphLength = paragraphs.length ? Math.round(paragraphs.reduce((sum, item) => sum + item.replace(/\s/g, "").length, 0) / paragraphs.length) : 0;
  const checks = [
    { id: "title", label: "有明确标题", status: /^#\s+\S+/m.test(body) ? "pass" : "error", detail: /^#\s+\S+/m.test(body) ? "已找到一级标题" : "正文缺少一级标题" },
    { id: "structure", label: "结构服务于内容", status: headings.length <= Number(gates.maxHeadings) ? "pass" : "warn", detail: "检测到 " + headings.length + " 个小标题；小标题应由话题变化决定，不需要为了完整而凑齐" },
    { id: "sources", label: "保留原始资料", status: links.length ? "pass" : "error", detail: links.length ? "sources.md 中有 " + links.length + " 个链接" : "sources.md 没有可核验链接" },
    { id: "experiment", label: "记录实验边界", status: /环境|日期|结果|限制/.test(experimentText) ? "pass" : "warn", detail: /结果|限制/.test(experimentText) ? "已包含结果或限制" : "建议补充环境、结果和限制" },
    { id: "claims", label: "量化结论可追溯", status: numericClaims.length && !links.length ? "warn" : "pass", detail: numericClaims.length ? "发现 " + numericClaims.length + " 个数字或版本表达" : "没有检测到明显量化表达" },
    { id: "links", label: "正文链接可核验", status: articleLinks.length && !links.length ? "warn" : "pass", detail: articleLinks.length ? "正文包含 " + articleLinks.length + " 个外部链接" : "正文没有直接外链" },
    { id: "voice", label: "有作者声音", status: (gates.banProcessNarration && processNarrationPhrases.length) || (gates.banEditorialDisclaimers && editorialMarkers.length > 2) || templatePhrases.length >= 3 ? "warn" : "pass", detail: processNarrationPhrases.length ? "发现过程播报或审稿备注式表达，建议直接写观察和判断" : editorialMarkers.length > 2 ? "发现过多编辑标签，建议把证据边界写进自然句子" : templatePhrases.length ? "发现 " + templatePhrases.length + " 个常见套话，建议改成具体观察、动作或判断" : "没有发现明显的模板化表达" },
    { id: "density", label: "段落节奏自然", status: listItems.length > Number(gates.maxListItems) || consecutiveLists.length || averageParagraphLength < 25 ? "warn" : "pass", detail: "平均段落约 " + averageParagraphLength + " 字，列表项 " + listItems.length + " 个；可保留长短变化和必要的叙述" },
    { id: "specificity", label: "有具体落点", status: concreteDetails.length >= Number(gates.minConcreteDetails) ? "pass" : "warn", detail: concreteDetails.length >= Number(gates.minConcreteDetails) ? "发现 " + concreteDetails.length + " 个数字、代码或来源细节" : "具体细节偏少，建议补充版本、环境、动作、结果或原始链接" }
  ];
  const errors = checks.filter((check) => check.status === "error").length;
  const warnings = checks.filter((check) => check.status === "warn").length;
  return { status: errors ? "attention" : warnings ? "review" : "ready", score: Math.round(((checks.length - errors - warnings * 0.5) / checks.length) * 100), checks, stats: { sourceLinks: links.length, articleLinks: articleLinks.length, numericClaims: numericClaims.length, characters: body.replace(/\s/g, "").length } };
}

function contentFingerprint(article, sources, experiment) {
  const normalize = (value) => String(value || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return createHash("sha1").update([normalize(article), normalize(sources), normalize(experiment)].join("\n---\n")).digest("hex");
}

function preflightDraft(draft, report, manifest) {
  const brief = String(draft.brief || "");
  const article = String(draft.article || "");
  const sources = String(draft.sources || "");
  const experiment = String(draft.experiment || "");
  const briefText = brief.replace(/<!--[\s\S]*?-->/gi, "").replace(/^#+\s+/gm, "").replace(/[-*]\s*/g, "").replace(/\s/g, "");
  const hasBriefSignal = briefText.length >= 24 && !/待补充|写下你为什么现在想写/.test(brief);
  const checks = [
    { id: "brief", label: "选题笔记已确认", status: hasBriefSignal ? "pass" : "error", detail: "写作前需要留下真实的写作动机、问题或判断；不要求固定字段" },
    { id: "article", label: "正文达到可审阅长度", status: article.replace(/\s/g, "").length >= 120 ? "pass" : "error", detail: "正文至少需要 120 个非空白字符" },
    { id: "sources", label: "原始来源可追溯", status: (sources.match(/https?:\/\/[^\s)>]+/gi) || []).length ? "pass" : "error", detail: "至少保留一个可打开的原始链接" },
    { id: "experiment", label: "实践边界已记录", status: /环境|日期|结果|限制/.test(experiment) ? "pass" : "warn", detail: "没有实验时需要明确说明文章只做资料解读" },
    { id: "report", label: "文章核验已完成", status: report ? (report.status === "ready" ? "pass" : report.status === "attention" ? "error" : "warn") : "warn", detail: report ? `核验得分 ${report.score}` : "请先运行事实核验" },
    { id: "reasoning", label: "AI 编辑判断已留档", status: draft.reasoning ? "pass" : "warn", detail: draft.reasoning ? "已保存推理结果" : "建议先运行 AI 深度推理" },
    { id: "package", label: "多平台发布包已生成", status: manifest?.outputs?.length ? "pass" : "warn", detail: manifest?.outputs?.length ? `已生成 ${manifest.outputs.length} 个出口` : "完成核验后生成发布包" }
  ];
  const errors = checks.filter((item) => item.status === "error").length;
  const warnings = checks.filter((item) => item.status === "warn").length;
  return { status: errors ? "blocked" : warnings ? "review" : "ready", score: Math.round(((checks.length - errors - warnings * 0.35) / checks.length) * 100), checks };
}

function articleImageSources(markdown) {
  return [...String(markdown || "").matchAll(/!\[[^\]]*\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^)]*["'])?\s*\)/g)]
    .map((match) => String(match[1] || "").trim())
    .filter((source) => source && !/^(?:https?:|data:|blob:)/i.test(source));
}

async function findLocalArticleCover(folder, article) {
  const folderPath = draftFolderPath(folder);
  const body = stripFrontmatter(String(article || "")).trimStart();
  const leadingImage = body.match(/^!\[[^\]]*\]\([^\n]*\)/)?.[0] || body.match(/^#\s+[^\n]+\n\s*(!\[[^\]]*\]\([^\n]*\))/)?.[1] || "";
  const candidates = articleImageSources(leadingImage);
  for (const candidate of candidates) {
    let clean;
    try { clean = decodeURIComponent(candidate.split(/[?#]/, 1)[0]).replace(/^\.\//, ""); } catch { continue; }
    const file = path.resolve(folderPath, clean);
    if (file !== root && !file.startsWith(root + path.sep)) continue;
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile()) return path.relative(root, file).replaceAll(path.sep, "/");
  }
  const generatedDir = path.join(folderPath, "assets", "generated");
  const entries = await fs.readdir(generatedDir, { withFileTypes: true }).catch(() => []);
  const cover = entries.filter((entry) => entry.isFile() && /^cover-/i.test(entry.name)).map((entry) => entry.name).sort().at(-1);
  return cover ? path.relative(root, path.join(generatedDir, cover)).replaceAll(path.sep, "/") : "";
}

async function prepareAutomaticWechatThumbnail(config, folder, draft, accessToken) {
  let thumbMediaId = "";
  let thumbPath = await findLocalArticleCover(folder, draft.article);
  let source = "article-cover";
  let generated = false;
  let articleChanged = false;
  let article = draft.article;

  if (!thumbPath && config.devto?.cookie && config.devto?.csrfToken) {
    const folderPath = draftFolderPath(folder);
    const assetPlan = draft.assetPlan || await createAssetPlan(config, draft);
    if (!draft.assetPlan) await writeJson(path.join(folderPath, "asset-plan.json"), { ...assetPlan, generatedAt: new Date().toISOString(), generatedFor: "wechat-upload" });
    const plan = draft.imagePlan || await createImagePlan(config, { ...draft, assetPlan });
    if (!draft.imagePlan) await writeJson(path.join(folderPath, "image-plan.json"), { ...plan, generatedAt: new Date().toISOString(), generatedFor: "wechat-upload" });
    const useCharacter = Boolean(assetPlan.cover.useCharacter && assetPlan.cover.avatarAssetId);
    const brandPrompt = useCharacter ? "为用户配置的品牌角色留出自然位置，不要重新绘制角色。" : "封面只呈现文章主题，不加入人物或品牌角色。";
    const generatedImage = await generateDraftImage(config, folder, {
      kind: "cover",
      aspectRatio: "16:9",
      prompt: [plan.cover.prompt, brandPrompt].filter(Boolean).join("\n"),
      coverTitle: draft.title,
      brandAssetId: useCharacter ? assetPlan.cover.avatarAssetId : "",
      alt: plan.cover.alt || "文章封面"
    });
    thumbPath = generatedImage.path;
    source = "ai-generated-cover";
    generated = true;
  }

  if (!thumbPath && config.wechat.thumbMediaId) return { thumbMediaId: String(config.wechat.thumbMediaId).trim(), source: "configured-media-id", path: "", generated: false, articleChanged: false };
  if (!thumbPath && config.wechat.thumbPath) { thumbPath = String(config.wechat.thumbPath).trim(); source = "configured-path"; }

  if (!thumbPath) throw new Error("当前文章没有封面。请在写作台生成文章封面，或配置 dev.to 图片凭证后让系统自动生成。");
  const uploaded = await uploadWechatThumb(config, root, thumbPath, accessToken);
  thumbMediaId = uploaded.mediaId;
  return { thumbMediaId, source, path: thumbPath, generated, articleChanged };
}

async function prepareWechatContentImages(config, folder, html, accessToken) {
  const matches = [...String(html).matchAll(/<img\b[^>]*\bsrc\s*=\s*(["'])(.*?)\1[^>]*>/gi)];
  const urls = new Map();
  for (const match of matches) {
    const source = match[2].replace(/&amp;/g, "&");
    if (/^https?:\/\//i.test(source)) continue;
    if (/^(?:data:|blob:|\/\/)/i.test(source)) throw new Error("正文包含不支持的图片地址，请先替换为本地图片或 HTTPS 图片");
    let file;
    if (source.startsWith("/api/image?")) {
      const relative = new URL(source, "http://localhost").searchParams.get("path");
      file = safeProjectPath(relative);
    } else {
      const relative = decodeURIComponent(source.split(/[?#]/, 1)[0]);
      file = path.resolve(draftFolderPath(folder), "dist", relative);
    }
    if (!file.startsWith(root + path.sep)) throw new Error("正文图片路径不在项目内");
    if (!urls.has(source)) urls.set(source, await uploadWechatArticleImage(config, root, path.relative(root, file), accessToken));
  }
  return String(html).replace(/(<img\b[^>]*\bsrc\s*=\s*)(["'])(.*?)\2/gi, (whole, prefix, quote, value) => {
    const uploaded = urls.get(value.replace(/&amp;/g, "&"));
    return uploaded ? prefix + quote + uploaded.replace(/&/g, "&amp;") + quote : whole;
  });
}

async function uploadWechatDraftForFolder(folder, payload = {}) {
  const folderPath = draftFolderPath(folder);
  let draft = await readDraft(folder);
  const config = await loadConfig(root);
  let existingOutput = (draft.manifest?.outputs || []).find((item) => item.channel === "wechat");
  if (!existingOutput) {
    await distributeDraft(root, ["--folder", folder, "--channels", "wechat"]);
    draft = await readDraft(folder);
    existingOutput = (draft.manifest?.outputs || []).find((item) => item.channel === "wechat");
  }
  const gate = preflightDraft(draft, draft.factCheck?.fingerprint === contentFingerprint(draft.article, draft.sources, draft.experiment) ? draft.factCheck : null, draft.manifest);
  if (gate.status === "blocked") {
    const error = new Error("发布前门禁未通过，请先补齐来源、核验或正文");
    error.gate = gate;
    throw error;
  }
  if (!existingOutput) throw new Error("请先生成微信公众号发布包");
  const accessToken = (await fetchWechatAccessToken(config)).accessToken;
  let thumbMediaId = String(payload.thumbMediaId || "").trim();
  let thumbnail;
  if (thumbMediaId) thumbnail = { thumbMediaId, source: "request-media-id", path: "", generated: false, articleChanged: false };
  else thumbnail = await prepareAutomaticWechatThumbnail(config, folder, draft, accessToken);
  if (thumbnail.articleChanged) draft = await readDraft(folder);
  const wechatOutput = (draft.manifest?.outputs || []).find((item) => item.channel === "wechat");
  if (!wechatOutput) throw new Error("请先生成微信公众号发布包");
  let content = draft.channelContent?.wechat || await fs.readFile(path.join(root, wechatOutput.path), "utf8").catch(() => "");
  if (!content.trim()) throw new Error("微信公众号发布内容为空");
  content = await prepareWechatContentImages(config, folder, content, accessToken);
  const result = await addWechatDraft(config, { title: draft.title, content, digest: payload.digest || content.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 120) }, { accessToken, thumbMediaId: thumbnail.thumbMediaId, author: payload.author, sourceUrl: payload.sourceUrl });
  const manifestPath = path.join(folderPath, "dist", "manifest.json");
  const manifest = await readJson(manifestPath, null);
  const output = (manifest?.outputs || []).find((item) => item.channel === "wechat");
  if (output) { output.status = "draft_uploaded"; output.externalId = result.mediaId; output.uploadedAt = new Date().toISOString(); output.error = ""; }
  if (manifest) { manifest.status = "ready_for_review"; manifest.generatedAt = new Date().toISOString(); await writeJson(manifestPath, manifest); }
  const current = await readWorkflow(folderPath);
  await writeWorkflow(folderPath, { ...current, channels: { ...(current.channels || {}), wechat: { status: "draft_uploaded", mediaId: result.mediaId, uploadedAt: new Date().toISOString(), error: "" } } });
  await writeJson(path.join(folderPath, "wechat-upload.json"), { mediaId: result.mediaId, thumbMediaId: thumbnail.thumbMediaId, thumbnail: { source: thumbnail.source, path: thumbnail.path, generated: thumbnail.generated }, uploadedAt: new Date().toISOString(), title: draft.title });
  await recordActivity("wechat-draft", "上传微信公众号草稿：" + draft.title, { folder, mediaId: result.mediaId });
  return { result, manifest, title: draft.title, thumbnail };
}

function fallbackReasoning(draft) {
  const sourceLines = String(draft.sources || "").split(/\r?\n/).map((line) => line.replace(/^[-*]\s*/, "").trim()).filter(Boolean).slice(0, 8);
  const hasExperiment = /环境|结果|限制/.test(draft.experiment || "");
  return {
    mode: "rules",
    thesis: "先用原始资料确定事实边界，再用实验记录支撑实践结论，最后给出作者自己的取舍判断。",
    facts: sourceLines.length ? sourceLines : ["当前 sources.md 还没有足够的原始资料条目"],
    assumptions: ["需要确认资料中的版本、时间和适用范围", hasExperiment ? "实验记录已存在，但仍需检查结果是否可复现" : "当前缺少完整实验记录"],
    counterpoints: ["这个方案解决了什么问题？", "它的成本、限制和失败条件是什么？", "有没有更简单或更成熟的替代方案？"],
    outline: ["先说结论：读者看完能得到什么判断", "背景与事实：只写有来源的内容", "实践与验证：环境、步骤、结果、限制", "反方与边界：什么时候不应该采用", "结论：给出可执行的选择建议"],
    questions: ["哪些结论需要回到官方文档核验？", "哪些体验来自个人环境，不能泛化？", "文章是否清楚区分事实、体验和观点？"],
    risks: ["没有来源的数字、版本号和价格", "把厂商宣传当成独立验证结果", "用单次实验推断普遍结论"],
    recommendation: "补齐来源和实验边界后，再生成初稿；发布前逐条回答核验问题。",
    note: "AI 不可用，当前显示规则推理结果。"
  };
}

function reasoningText(value) {
  if (Array.isArray(value)) return value.map(reasoningText).filter(Boolean).join(" · ");
  if (value && typeof value === "object") return Object.entries(value).map(([key, item]) => key + "：" + reasoningText(item)).join("；");
  const text = String(value ?? "");
  return text === "[object Object]" ? "结构化条目（原始字段未展开，请人工核验）" : text;
}

async function reasonDraft(config, draft) {
  const fallback = fallbackReasoning(draft);
  if (!config.ai.apiKey) return fallback;
  const profile = config.profile || {};
  const prompt = [
    "请对下面这篇技术文章做严谨的编辑推理，返回 JSON 对象，不要写成泛泛的文章。",
    "字段必须包含 thesis（核心判断）、facts（已知事实数组）、assumptions（待验证假设数组）、counterpoints（反方观点数组）、outline（文章结构数组）、questions（发布前必须回答的问题数组）、risks（事实和表达风险数组）、recommendation（下一步建议）。",
    "只能使用输入资料；无法确认的内容放入 assumptions 或 questions，不要编造事实。",
    "作者画像：\n" + JSON.stringify(profile),
    "标题：" + draft.title,
    "选题简报：\n" + String(draft.brief || "").slice(0, 10000),
    "正文：\n" + draft.article.slice(0, 16000),
    "原始资料：\n" + draft.sources.slice(0, 12000),
    "实验记录：\n" + draft.experiment.slice(0, 12000)
  ].join("\n\n");
  try {
    const raw = await aiChat(config, "你是技术编辑、事实核验员和反方审稿人。先拆事实，再找假设、反例和风险。", prompt);
    const parsed = parseJsonContent(raw);
    const array = (value, fallbackValue) => Array.isArray(value) && value.length ? value.slice(0, 8).map(reasoningText) : fallbackValue;
    return {
      mode: "ai",
      thesis: String(parsed.thesis || fallback.thesis),
      facts: array(parsed.facts, fallback.facts),
      assumptions: array(parsed.assumptions, fallback.assumptions),
      counterpoints: array(parsed.counterpoints, fallback.counterpoints),
      outline: array(parsed.outline, fallback.outline),
      questions: array(parsed.questions, fallback.questions),
      risks: array(parsed.risks, fallback.risks),
      recommendation: String(parsed.recommendation || fallback.recommendation)
    };
  } catch (error) {
    return { ...fallback, note: "AI 推理暂不可用，已使用规则推理：" + error.message };
  }
}

function styleInstruction(style) {
  return ({
    story: "自由叙事：由材料决定结构，可以从一个场景、细节、意外结果或作者判断切入，不强行安排背景、意义、总结。",
    analysis: "热点解读：围绕一个具体事件或主张写出作者判断，让事实、影响和疑问自然跟着证据展开。",
    practice: "技术实践：写清楚为什么做、怎么做、哪里卡住、结果怎样和最后留下的限制；只有实验记录存在时才写成亲自实测。",
    review: "工具评测：从真实使用问题出发，写体验、取舍、成本和适用边界，允许有明确喜欢或不喜欢的判断。",
    opinion: "技术观点：围绕一个具体问题形成长期判断，用例子和反例推进，不写口号式结论。",
    tutorial: "教程：从一个明确问题和读者要完成的动作开始，给出必要步骤与关键解释，保留作者在实践中的取舍。"
  }[String(style || "story")] || "自由叙事：由材料决定结构，可以从一个场景、细节、意外结果或作者判断切入，不强行安排背景、意义、总结。");
}

function styleTextureInstruction(style) {
  return ({
    story: "选择一个能让人立刻进入现场的开头：一个细节、一个意外结果或一句带判断的话。中段允许叙述和解释交替，少用小标题；结尾停在故事留下的限制或余味。",
    analysis: "先给出一个可争论的判断，再用两到三个证据把它掰开。不要按‘背景—影响—总结’机械排队，至少加入一次对判断的修正或反例。",
    practice: "从动机、环境或第一次失败切入。步骤只保留读者必须执行的部分，过程中的取舍、卡点和结果要比完整清单更重要。",
    review: "从一个真实使用瞬间或不满意的地方切入。把喜欢、不喜欢、成本和边界写成连续判断，避免做成产品参数表。",
    opinion: "从一个具体争议或长期困惑切入。先承认问题的复杂处，再逐步收紧自己的判断，结尾保留一个仍然成立的疑问。",
    tutorial: "从读者要完成的动作开始，先让他知道第一步为什么值得做。步骤和解释交替出现，避免每一步都用同样句式。"
  }[String(style || "story")] || "从一个具体瞬间或问题切入，让叙述、解释和判断交替出现，不使用固定栏目顺序。" );
}

function humanWritingBrief(styleProfile = null) {
  return [
    "这不是套模板的技术说明，也不是把资料改写成新闻稿。请把文章写成一个真实开发者在经历、观察和判断之后留下的记录。",
    "优先从一个具体瞬间、反常结果、实际问题、价格/时间/版本等细节，或者作者真正想说的一句话开始；开头不要先解释行业背景，也不要播报‘我看到这条’‘先记下现场’‘采集时间是’。",
    "让叙事跟着材料走：哪里有证据就写哪里，哪里只有猜测就承认不确定。可以穿插第一人称、口语化转折、自我修正、轻微情绪和具体比喻，但不能凭空制造经历、测试、数字或观点。",
    "幽默要从现场长出来：误判、反差、失败后的自嘲、一个不合时宜的日志或‘本来以为—结果’都可以成为轻微笑点。整篇控制在 2—4 个节点，笑点之后要继续推进技术判断；不要连续玩梗、不要营销号段子、不要模仿某位作者的固定口头禅。",
    "文章要像一个人在回忆一件刚处理完的事，而不是模型在完成栏目：允许一句话说得不完整，允许先承认自己判断错了，再补上后来找到的证据。把幽默、情绪和事实绑在同一个具体场景里。",
    "文章的价值来自作者的取舍：为什么关注它，实际看到了什么，哪些地方出乎意料，什么结论只在当前环境成立，最后会不会推荐别人采用。不要把这些内容拆成‘事实/观点/风险’标签。",
    "来源只有标题、链接和平台元数据时，直接讨论其中最值得追问的事实或数字；证据边界只用一句自然的话交代，然后继续写。不要写‘我没有跑过这个评测’‘手上也只有……’‘下面这些不是……’‘如果作者本人在，欢迎纠正’这类审稿备注。不要把 Hacker News 的分数、评论数或采集时间写成事件本身，也不要把讨论热度当成事实强度。",
    "不要把正文写成审计报告或课程讲义。不要在每个段落前反复加【事实】【观点】【实践】【待核验】标签，把证据边界自然写进句子；只有读者确实需要区分来源时，才保留极少量标签。",
    "Markdown 表格和编号清单只在比较或执行步骤确实更清楚时使用，不要让表格、清单和固定章节成为文章骨架。",
    "段落长短要有变化，允许一两句短句、插入解释或括号；小标题只在读者确实需要换话题时使用，通常 0—4 个，不要强行凑齐。",
    "为了避免文章单调：本篇只选择一种开头纹理和一种结尾纹理；让短句、长句、事实段和判断段交替出现，避免连续三段使用同一个句式，也不要每段都用‘这意味着’‘问题在于’开头。",
    "不要把风格统计直接写进文章，不要为了满足平均句长而改写自然语言。允许某一段只有一句话，也允许某一段较长，只要它推进了新的信息。",
    "交稿前自己删掉所有像提纲、课程目录、宣传稿和 AI 套话的句子。尤其不要出现‘本文将’、‘在当今快速发展的时代’、‘随着……不断发展’、‘一文看懂’、‘全面解析’、‘综上所述’、‘值得注意的是’等表达。",
    "不要为了显得完整而补一个公式化总结。结尾可以停在一个具体判断、限制、下一步实验，或者留给读者的问题。",
    stylePrompt(styleProfile || {})
  ].join("\n");
}

async function assistDraft(config, draft, mode, selection = "", style = "analysis") {
  const profile = config.profile || {};
  const article = String(draft.article || "").slice(0, 18000);
  const brief = String(draft.brief || "").slice(0, 10000);
  const sources = String(draft.sources || "").slice(0, 10000);
  const experiment = String(draft.experiment || "").slice(0, 10000);
  const prompts = {
    brief: [
      "请为下面这篇技术内容建立一份可执行的选题简报，返回 JSON，不要编造输入之外的事实。",
      "字段必须包含 premise（内容母题）、question（文章要回答的问题）、thesis（核心判断）、audience（目标读者）、promise（读者看完能做什么）、angle（差异化角度）、evidencePlan（需要核验的事实数组）、experimentPlan（计划验证的案例或实验数组）、boundaries（不准备讨论的范围数组）、closingAction（结尾行动）。",
      "简报要具体到一篇文章，拒绝‘介绍背景、分析影响’这类空话。若资料不足，请明确写待补充。",
      "文章写法：" + styleInstruction(style), styleTextureInstruction(style), "作者画像：\n" + JSON.stringify(profile),
      "标题：" + draft.title, "已有简报：\n" + brief, "正文：\n" + article, "资料：\n" + sources, "实验：\n" + experiment
    ].join("\n\n"),
    title_summary: [
      "请为这篇已经写好的技术文章做编辑包装，返回 JSON，不要编造输入之外的事实。",
      "标题候选必须来自文章里的具体事实、冲突或作者判断，给出 3 个不同角度，禁止使用‘究竟是什么’、‘你需要知道’、‘全面解析’、‘一文看懂’等模板化标题。",
      "summary 是 60—100 字的真实摘要，只说文章实际写了什么，不堆关键词、不写营销口号。opening 是可以直接放进正文的 1—2 个自然段，要从具体观察、场景或判断开始，不要写‘本文将’。",
      "字段必须包含 title（3个标题候选数组）、summary（120字以内摘要）、audience（目标读者）、keywords（关键词数组）、opening（开头导语）。",
      "文章写法：" + styleInstruction(style), styleTextureInstruction(style), "作者画像：\n" + JSON.stringify(profile), "文章：\n" + article, "选题简报：\n" + brief, "资料：\n" + sources, "实验记录：\n" + experiment
    ].join("\n\n"),
    rewrite: [
      "请改写下面的技术文章片段，使其更像真实开发者写作：具体、克制、有判断，保留所有事实、条件和不确定性。只返回改写后的 Markdown，不要解释。",
      humanWritingBrief(config.style), "文章写法：" + styleInstruction(style), styleTextureInstruction(style), "作者画像：\n" + JSON.stringify(profile), "片段：\n" + String(selection || article).slice(0, 12000), "资料边界：\n" + sources
    ].join("\n\n"),
    humanize: [
      "请把下面这篇技术文章整理成一篇可以直接交给编辑审阅的成品文章，只返回 Markdown 正文。",
      humanWritingBrief(config.style),
      "保留输入中的专有名词、数字、时间、版本和限制；没有实验记录时，不得写成‘我测试了’或虚构体验。资料只用于支撑文章，不能把厂商宣传当成结论。对不确定内容用自然语言说明范围和证据边界，不要留下‘待补充’、‘这里可以填写’等占位符。",
      "根据内容决定是否使用小标题，最多 4 个有信息量的小标题；段落要有长短变化，避免每段都以结论句开头。不要把每一段都写成观点—解释—结论的同一种节奏。",
      "文章写法：" + styleInstruction(style), styleTextureInstruction(style), "作者画像：\n" + JSON.stringify(profile), "标题：" + draft.title, "正文：\n" + article, "选题简报：\n" + brief, "原始资料：\n" + sources, "实验记录：\n" + experiment
    ].join("\n\n"),
    check: [
      "请做一次 AI 文章体检，返回 JSON。只根据输入检查，不要补充外部事实。",
      "字段必须包含 score（0-100）、summary、checks（数组，每项含 label、status=pass|warn|error、detail）、missing（缺失材料数组）、suggestions（修改建议数组）。",
      "重点检查文章是否像真实作者写成：是否从具体观察或问题开始，是否有可核验细节和个人取舍，是否存在统一模板、新闻稿腔、连续列表、反复出现的【事实】【观点】【实践】【待核验】标签、过度规整的小标题和空泛结尾。不要因为文章没有三段式结构或小标题少而扣分。",
      "作者画像：\n" + JSON.stringify(profile), "正文：\n" + article, "选题简报：\n" + brief, "原始资料：\n" + sources, "实验记录：\n" + experiment
    ].join("\n\n")
  };
  if (!prompts[mode]) throw new Error("不支持的 AI 辅助类型");
  const raw = await aiChat(config, "你是当前工作区作者的编辑与写作合作者。保护事实边界，保留作者真实的语气、犹豫和判断，不要把文章改成标准答案。", prompts[mode], { temperature: mode === "humanize" || mode === "rewrite" ? 0.78 : 0.2 });
  if (mode === "rewrite") return { mode: "ai", content: cleanMarkdownContent(raw) };
  if (mode === "humanize") return { mode: "ai", content: cleanMarkdownContent(raw, draft.article) };
  const parsed = parseJsonContent(raw);
  return { mode: "ai", ...parsed };
}

function imagePromptSource(text, limit = 700) {
  return String(text || "")
    .replace(/^---[\s\S]*?---\s*/m, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/[`*_>#-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function fallbackImagePlan(draft) {
  const title = String(draft.title || "这篇技术文章").trim();
  const excerpt = imagePromptSource(draft.article || draft.brief || title, 520) || title;
  const headings = [...String(draft.article || "").matchAll(/^#{2,3}\s+(.+)$/gm)].map((match) => match[1].trim()).filter(Boolean).slice(0, 3);
  const cover = {
    id: "cover",
    kind: "cover",
    label: "文章封面",
    alt: title + "封面",
    ratio: "16:9",
    reason: "用文章的核心对象和冲突做一张克制的主视觉，适合作为封面。",
    prompt: weavoraCoverPrompt(title, excerpt, Boolean(draft.assetPlan?.cover?.useCharacter))
  };
  const topics = headings.length ? headings : ["文章中的核心问题", "实际过程与结果", "限制与下一步"];
  const illustrations = topics.map((topic, index) => ({
    id: "illustration-" + (index + 1),
    kind: "article",
    label: "正文插图 " + (index + 1),
    anchor: topic,
    alt: topic + "配图",
    ratio: "4:3",
    reason: `围绕“${topic}”提供一张可以插入正文的解释性画面。`,
    prompt: `为技术文章《${title}》的“${topic}”段落制作一张正文插图。文章相关内容：${excerpt}。把这个概念转成具体、易懂的场景或图示，不要做信息图，不要出现任何文字、Logo、水印或品牌标识，保持克制的技术编辑视觉风格，4:3。`
  }));
  return { mode: "rule", cover, illustrations, note: "未调用 AI，已按文章标题和正文生成基础提示词。" };
}

async function readAssetLibrary() {
  const fallback = { version: 1, brand: { name: "Weavora", character: "" }, assets: [] };
  const library = await readJson(path.join(root, "assets", "brand", "asset-library.json"), fallback);
  return { ...fallback, ...library, assets: Array.isArray(library.assets) ? library.assets : [] };
}

function fallbackAssetPlan(draft, library) {
  const text = `${draft.title || ""}\n${draft.article || ""}\n${draft.brief || ""}`.toLowerCase();
  const personal = /(?:^|[\s，。、“”])(?:我|我的|我们|亲自|实测|实践记录|开发过程中|个人选择|为什么我)/.test(text);
  const lightEditorial = /(?:经验|观点|工具体验|工具评测|教程|日常|选择)/.test(text);
  const hardEditorial = /(?:公告|发布|漏洞|安全|攻击|基准|benchmark|论文|研究报告|新闻快讯|政策|架构原理)/.test(text);
  const avatar = library.assets.find((asset) => asset.type === "brand-avatar");
  const useCharacter = Boolean(avatar) && !hardEditorial && (personal || lightEditorial);
  const moodRules = [
    [/bug|失败|报错|崩溃|问题|坑|调试|不工作/, ["frustrated", "bug", "debug"]],
    [/疑问|为什么|区别|是否|争议|未知|不确定/, ["question", "confused", "uncertain", "skeptical"]],
    [/成功|完成|推荐|好用|发布|上线|突破/, ["success", "recommend", "progress", "breakthrough"]],
    [/开始|实践|教程|步骤|实现|代码/, ["start", "coding", "focus", "working"]],
    [/结尾|最后|下班|复盘|总结|休息/, ["closing", "off-work", "night"]]
  ];
  const moods = moodRules.find(([pattern]) => pattern.test(text))?.[1] || [];
  const stickers = library.assets.filter((asset) => asset.type === "sticker");
  const selected = moods.length ? stickers.find((asset) => moods.some((mood) => (asset.moods || []).includes(mood))) : null;
  const headings = [...String(draft.article || "").matchAll(/^#{2,3}\s+(.+)$/gm)].map((match) => match[1].trim()).filter(Boolean);
  const inline = selected && headings.length ? [{ assetId: selected.id, anchor: headings[0], mood: moods[0] || "editorial", reason: `文章情绪偏向${selected.caption}，只在一个自然转折处使用，避免把正文变成表情包合集。` }] : [];
  return {
    mode: "rule",
    cover: { useCharacter, referenceAssetId: "", avatarAssetId: useCharacter ? avatar.id : "", stickerAssetId: "", reason: useCharacter ? "本篇适合加入用户配置的品牌角色。" : "封面以文章主题为主，不额外添加品牌角色。" },
    inline,
    note: "未调用 AI；按文章内容和可用品牌素材生成了建议。"
  };
}

function normalizeAssetPlan(value, fallback, library) {
  const valid = new Set(library.assets.map((asset) => asset.id));
  const cover = value?.cover && typeof value.cover === "object" ? value.cover : {};
  const inline = Array.isArray(value?.inline) ? value.inline : [];
  const avatar = library.assets.find((asset) => asset.id === String(cover.avatarAssetId || "") && asset.type === "brand-avatar");
  return {
    mode: "ai",
    cover: {
      useCharacter: cover.useCharacter === true && Boolean(avatar),
      referenceAssetId: valid.has(String(cover.referenceAssetId || "")) ? String(cover.referenceAssetId) : "",
      avatarAssetId: avatar?.id || "",
      stickerAssetId: library.assets.some((asset) => asset.id === cover.stickerAssetId && asset.type === "sticker") ? String(cover.stickerAssetId) : "",
      reason: String(cover.reason || fallback.cover.reason).trim().slice(0, 240)
    },
    inline: inline.map((item) => ({
      assetId: String(item?.assetId || ""),
      anchor: String(item?.anchor || "").trim().slice(0, 120),
      mood: String(item?.mood || "editorial").trim().slice(0, 40),
      reason: String(item?.reason || "根据文章内容选择").trim().slice(0, 240)
    })).filter((item) => valid.has(item.assetId) && library.assets.find((asset) => asset.id === item.assetId)?.type === "sticker").slice(0, 3)
  };
}

async function createAssetPlan(config, draft) {
  const library = await readAssetLibrary();
  const fallback = fallbackAssetPlan(draft, library);
  if (!config.ai.apiKey) return fallback;
  const stickers = library.assets.filter((asset) => asset.type === "sticker").map((asset) => ({ id: asset.id, caption: asset.caption, moods: asset.moods, tags: asset.tags }));
  const brandAvatars = library.assets.filter((asset) => asset.type === "brand-avatar").map((asset) => ({ id: asset.id, caption: asset.caption, tags: asset.tags }));
  const prompt = [
    "请为文章选择可用的品牌素材，只返回 JSON，不要 Markdown 代码块。",
    "返回字段：cover（useCharacter、referenceAssetId、avatarAssetId、reason）和 inline（数组，最多 3 个，每项包含 assetId、anchor、mood、reason）。只能使用素材库里已有的 ID，不能编造。",
    "只有素材库存在合适的 brand-avatar 时才可令 useCharacter 为 true；否则 useCharacter 为 false，avatarAssetId 和 referenceAssetId 为空。",
    "正文表情包要克制：只有在语气确实有转折、困惑、失败、成功或收尾情绪时才选择；最多 3 个，不能为了装饰硬插。anchor 必须对应文章里已有的小标题；没有合适位置就返回空数组。",
    `品牌形象：\n${JSON.stringify(brandAvatars)}\n\n贴纸：\n${JSON.stringify(stickers)}`,
    `标题：${draft.title || "未命名文章"}`,
    `正文：\n${String(draft.article || "").slice(0, 16000)}`,
    `选题简报：\n${String(draft.brief || "").slice(0, 6000)}`
  ].join("\n\n");
  try {
    const raw = await aiChat(config, "You are a visual editor. Keep visuals restrained and use only assets supplied by the workspace owner.", prompt, { temperature: 0.35 });
    const planned = normalizeAssetPlan(parseJsonContent(raw), fallback, library);
    return planned;
  } catch (error) {
    return { ...fallback, note: "AI 素材选择暂不可用，已使用规则选择：" + error.message };
  }
}

function normalizeImagePlan(value, fallback) {
  const normalize = (item, kind, index) => {
    if (!item || typeof item !== "object" || !String(item.prompt || "").trim()) return null;
    return {
      id: kind === "cover" ? "cover" : "illustration-" + (index + 1),
      kind,
      label: String(item.label || (kind === "cover" ? "文章封面" : "正文插图 " + (index + 1))).trim().slice(0, 80),
      anchor: String(item.anchor || "").trim().slice(0, 120),
      alt: String(item.alt || item.label || (kind === "cover" ? "文章封面" : "正文配图")).trim().slice(0, 120),
      ratio: ["16:9", "1:1", "4:3"].includes(String(item.ratio)) ? String(item.ratio) : (kind === "cover" ? "16:9" : "4:3"),
      reason: String(item.reason || "").trim().slice(0, 240),
      prompt: String(item.prompt).trim().slice(0, 1400)
    };
  };
  const cover = normalize(value?.cover, "cover", 0) || fallback.cover;
  const rawIllustrations = Array.isArray(value?.illustrations) ? value.illustrations : [];
  const illustrations = rawIllustrations.map((item, index) => normalize(item, "article", index)).filter(Boolean).slice(0, 5);
  return { mode: "ai", cover, illustrations: illustrations.length ? illustrations : fallback.illustrations };
}

async function createImagePlan(config, draft) {
  const fallback = fallbackImagePlan(draft);
  const useCharacter = Boolean(draft.assetPlan?.cover?.useCharacter && draft.assetPlan.cover.avatarAssetId);
  fallback.cover.prompt += useCharacter ? " 为已选择的品牌角色保留清晰空间；不要重新绘制角色。" : " 不要加入人物、头像、贴纸或 Logo。";
  if (!config.ai.apiKey) return fallback;
  const article = String(draft.article || "").slice(0, 18000);
  const brief = String(draft.brief || "").slice(0, 8000);
  const sources = String(draft.sources || "").slice(0, 8000);
  const assetPlan = draft.assetPlan || null;
  const brandDirection = useCharacter
    ? "封面为用户选定的品牌角色预留合适位置。图片模型不要重画角色；后续会合成用户自己的素材。"
    : "封面只围绕文章主题，不添加人物、头像、贴纸、Logo 或水印。";
  const prompt = [
    "请根据这篇技术文章制定一套真实可用的配图方案，只返回 JSON，不要 Markdown 代码块。",
    "返回字段：cover（对象）和 illustrations（数组，最多 5 个）。每个对象必须包含 label、alt、ratio、reason、prompt；正文插图额外包含 anchor。",
    "cover 用于文章封面，比例固定为 16:9；正文 illustrations 用于插入具体段落，比例优先 4:3 或 1:1。",
    "提示词必须真正引用文章中的技术对象、场景、冲突、过程或结果，不能写成‘科技感背景’这种空泛描述。每条提示词要包含主体、构图、光线、材质或画面气质，并明确禁止文字、Logo、水印和品牌标识。",
    "封面和正文插图都要服务于具体内容；正文插图不套用封面排版、不放标题文字。",
    "不要把截图、代码、密集文字和信息图当作默认方案；优先给出能帮助读者理解文章的具体视觉隐喻或真实场景。不要编造文章中不存在的实验结果。",
    brandDirection,
    `标题：${draft.title || "未命名文章"}`,
    `正文：\n${article || "（正文为空，请根据简报提供保守方案）"}`,
    `选题简报：\n${brief || "（无）"}`,
    `来源与实验记录：\n${sources || "（无）"}\n${String(draft.experiment || "").slice(0, 8000)}`
  ].join("\n\n");
  try {
    const raw = await aiChat(config, "You are a visual editor. Turn specific article details into restrained, usable image prompts.", prompt, { temperature: 0.45 });
    return normalizeImagePlan(parseJsonContent(raw), fallback);
  } catch (error) {
    return { ...fallback, note: "AI 配图方案暂不可用，已使用规则方案：" + error.message };
  }
}

async function summarizeHotspots(config, items) {
  const fallback = fallbackHotspotDigest(items);
  if (!config.ai.apiKey || !items.length) return fallback;
  const payload = items.slice(0, 12).map((item) => ({
    title: item.title,
    source: item.sourceName,
    summary: item.summary,
    tags: item.matched,
    score: item.score,
    link: item.link
  }));
  const prompt = [
    "请把下面的技术热点整理成一个中文编辑简报，只能基于输入内容，不要补充未给出的事实。",
    "返回 JSON 对象，字段必须是 overview（100字以内）、trends（最多5条趋势）、angles（最多5个适合技术作者继续研究的选题角度）、watchlist（最多5条需要打开原文核验的条目）。",
    JSON.stringify(payload)
  ].join("\n");
  try {
    const content = await aiChat(config, "你是严谨的技术情报编辑，事实和观点要分开。", prompt);
    const parsed = parseJsonContent(content);
    return { mode: "ai", overview: String(parsed.overview || fallback.overview), trends: Array.isArray(parsed.trends) ? parsed.trends.slice(0, 5) : fallback.trends, angles: Array.isArray(parsed.angles) ? parsed.angles.slice(0, 5) : fallback.angles, watchlist: Array.isArray(parsed.watchlist) ? parsed.watchlist.slice(0, 5) : fallback.watchlist };
  } catch (error) {
    return { ...fallback, note: "AI 简报暂不可用，已使用规则摘要：" + error.message };
  }
}

async function recordActivity(type, message, details = {}) {
  const file = path.join(root, "logs", "activity.json");
  const current = await readJson(file, []);
  current.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type, message, details, at: new Date().toISOString() });
  await writeJson(file, current.slice(0, 80));
}

async function activities() {
  return readJson(path.join(root, "logs", "activity.json"), []);
}

async function filesUnder(folder, allowed = []) {
  const base = path.join(root, folder);
  const result = [];
  async function walk(current) {
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (!allowed.length || allowed.some((extension) => entry.name.endsWith(extension))) {
        const stat = await fs.stat(full).catch(() => null);
        result.push({ path: path.relative(root, full), name: entry.name, bytes: stat?.size || 0, modifiedAt: stat?.mtime?.toISOString() || null });
      }
    }
  }
  await walk(base);
  return result.sort((a, b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)));
}

async function library() {
  const topics = await filesUnder("content/00-选题", [".md", ".json"]);
  const materials = await filesUnder("content/03-素材", [".md", ".json", ".txt", ".html"]);
  const published = await filesUnder("content/02-已发布", [".md", ".json", ".html"]);
  const drafts = (await readDrafts()).map((draft) => ({ path: draft.folder, name: draft.title, bytes: 0, modifiedAt: null, folder: draft.folder, workflow: draft.workflow }));
  return { topics, materials, published, drafts };
}

async function topicItems() {
  const file = path.join(root, "content", "00-选题", "待评估.md");
  const text = await fs.readFile(file, "utf8").catch(() => "");
  const items = [];
  const pattern = /^- \[([ xX-])\] \*\*(.+?)\*\*\s*\n\s+- 来源：(.*?)\s*\n\s+- 原文：(.*?)\s*\n\s+- 记录：(.*?)\s*$/gm;
  for (const match of text.matchAll(pattern)) {
    items.push({ title: match[2].trim(), status: match[1].toLowerCase() === "x" ? "accepted" : match[1] === "-" ? "archived" : "triage", sourceName: match[3].trim(), link: match[4].trim(), recordedAt: match[5].trim() });
  }
  return items;
}

async function calendar() {
  const drafts = await readDrafts();
  const published = await filesUnder("content/02-已发布", [".md", ".html", ".json"]);
  return {
    days: drafts.map((draft) => ({
      date: (draft.workflow.scheduledAt || draft.workflow.publishedAt || draft.name.slice(0, 10)).slice(0, 10),
      title: draft.title,
      status: draft.workflow.status === "ready" ? "ready" : draft.workflow.status,
      statusLabel: WORKFLOW_LABELS[draft.workflow.status] || draft.workflow.status,
      folder: draft.folder,
      hasPackage: draft.hasPackage,
      channels: draft.workflow.channels || {}
    }))
      .concat(published.map((item) => ({ date: item.modifiedAt?.slice(0, 10), title: item.name, status: "published", path: item.path })))
      .filter((item) => item.date)
      .sort((a, b) => b.date.localeCompare(a.date))
  };
}

async function packageInfo(folder) {
  const folderPath = draftFolderPath(folder);
  const dist = path.join(folderPath, "dist");
  const entries = await fs.readdir(dist, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries.filter((item) => item.isFile())) {
    const file = path.join(dist, entry.name);
    const stat = await fs.stat(file).catch(() => null);
    files.push({ name: entry.name, path: path.relative(root, file), bytes: stat?.size || 0, content: await fs.readFile(file, "utf8").catch(() => "") });
  }
  return { folder, files, manifest: await readJson(path.join(dist, "manifest.json"), null) };
}

async function publishedRecords(period = new Date().toISOString().slice(0, 7)) {
  const dir = path.join(root, "content", "02-已发布");
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const records = [];
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".json"))) {
    const record = await readJson(path.join(dir, entry.name), null);
    if (record && String(record.publishedAt || "").slice(0, 7) === period) records.push(record);
  }
  return records;
}

const REVIEW_SNAPSHOT_STAGES = [
  { id: "t1", label: "T+1", days: 1 },
  { id: "t3", label: "T+3", days: 3 },
  { id: "t7", label: "T+7", days: 7 }
];

function reviewSnapshotFile(folderPath) {
  return path.join(folderPath, "review-snapshots.json");
}

function snapshotTargetAt(publishedAt, days) {
  const base = new Date(publishedAt);
  if (Number.isNaN(base.getTime())) return "";
  base.setDate(base.getDate() + days);
  return base.toISOString();
}

function emptySnapshot(stage, publishedAt) {
  return {
    id: stage.id,
    label: stage.label,
    targetAt: snapshotTargetAt(publishedAt, stage.days),
    status: "pending",
    capturedAt: "",
    reads: 0,
    likes: 0,
    saves: 0,
    shares: 0,
    comments: 0,
    newFollowers: 0,
    notes: "",
    updatedAt: ""
  };
}

function publishedAtForDraft(draft) {
  const workflowAt = draft.workflow?.publishedAt;
  if (workflowAt) return workflowAt;
  const channelDates = Object.values(draft.workflow?.channels || {})
    .filter((item) => item?.status === "published" && item.publishedAt)
    .map((item) => item.publishedAt)
    .sort();
  return channelDates[0] || "";
}

async function readReviewSnapshots(folderPath, publishedAt = "") {
  const stored = await readJson(reviewSnapshotFile(folderPath), null);
  const existing = Array.isArray(stored?.snapshots) ? stored.snapshots : [];
  const base = publishedAt || stored?.publishedAt || "";
  const byId = new Map(existing.map((item) => [String(item.id), item]));
  const snapshots = REVIEW_SNAPSHOT_STAGES.map((stage) => ({
    ...emptySnapshot(stage, base),
    ...(byId.get(stage.id) || {})
  }));
  return { publishedAt: base, snapshots };
}

async function ensureReviewSnapshots(folderPath, publishedAt) {
  if (!publishedAt) return { publishedAt: "", snapshots: [] };
  const current = await readReviewSnapshots(folderPath, publishedAt);
  const changed = !current.publishedAt || current.publishedAt !== publishedAt || !(await fs.stat(reviewSnapshotFile(folderPath)).catch(() => null));
  if (changed) await writeJson(reviewSnapshotFile(folderPath), { publishedAt, snapshots: current.snapshots, updatedAt: new Date().toISOString() });
  return current;
}

async function allReviewSnapshots() {
  const drafts = await readDrafts();
  const items = [];
  for (const draft of drafts) {
    const folderPath = draftFolderPath(draft.folder);
    const publishedAt = publishedAtForDraft(draft);
    const result = await readReviewSnapshots(folderPath, publishedAt);
    if (!result.publishedAt) continue;
    for (const snapshot of result.snapshots) items.push({ folder: draft.folder, title: draft.title, ...snapshot });
  }
  return items.sort((a, b) => String(a.targetAt).localeCompare(String(b.targetAt)));
}

function reviewSnapshotStats(items) {
  const now = Date.now();
  return {
    total: items.length,
    captured: items.filter((item) => item.status === "captured").length,
    due: items.filter((item) => item.status === "pending" && item.targetAt && new Date(item.targetAt).getTime() <= now).length,
    upcoming: items.filter((item) => item.status === "pending" && item.targetAt && new Date(item.targetAt).getTime() > now).length
  };
}

async function reviewData(period = new Date().toISOString().slice(0, 7)) {
  const stored = await readJson(path.join(root, "logs", "review.json"), { period, published: 0, reads: 0, saves: 0, shares: 0, newFollowers: 0, notes: "" });
  const records = await publishedRecords(String(stored.period || period));
  const snapshots = await allReviewSnapshots();
  const periodSnapshots = snapshots.filter((item) => String(item.capturedAt || item.targetAt || item.updatedAt).slice(0, 7) === String(stored.period || period));
  return { ...stored, autoPublished: records.length, publishedRecords: records, snapshots: periodSnapshots, snapshotStats: reviewSnapshotStats(snapshots) };
}

const DRAFT_COLLECTION = "content/01-草稿";
const ARCHIVE_COLLECTION = "content/04-归档";

function articleFolderPath(folder, collection = "any") {
  const normalized = String(folder || "").replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const allowed = collection === "draft" ? [DRAFT_COLLECTION] : collection === "archive" ? [ARCHIVE_COLLECTION] : [DRAFT_COLLECTION, ARCHIVE_COLLECTION];
  const prefix = allowed.find((item) => normalized === item || normalized.startsWith(item + "/"));
  if (!prefix) throw new Error(collection === "archive" ? "归档目录无效" : collection === "draft" ? "草稿目录无效" : "文章目录无效");
  const relativeName = normalized.slice(prefix.length + 1);
  if (!relativeName || relativeName.includes("/")) throw new Error("文章目录无效");
  return safeProjectPath(normalized);
}

function draftFolderPath(folder) {
  return articleFolderPath(folder, "draft");
}

function archiveFolderPath(folder) {
  return articleFolderPath(folder, "archive");
}

async function readDraft(folder) {
  const folderPath = articleFolderPath(folder, "any");
  const contents = await withDraftLock(folderPath, () => draftContents(folderPath));
  const { article, sources, experiment } = contents;
  const brief = contents.brief || "# 选题简报\n\n- 内容母题：\n- 这篇文章要回答的问题：\n- 核心判断：\n- 目标读者：\n- 读者看完能做什么：\n- 差异化角度：\n- 必须核验的事实：\n- 计划使用的案例或实验：\n- 不准备讨论的范围：\n- 结尾行动：\n";
  const prompt = await fs.readFile(path.join(folderPath, "ai-prompt.md"), "utf8").catch(() => "");
  const manifest = await readJson(path.join(folderPath, "dist", "manifest.json"), null);
  const reasoningRaw = await readJson(path.join(folderPath, "ai-reasoning.json"), null);
  const reasoning = reasoningRaw && typeof reasoningRaw === "object" ? {
    ...reasoningRaw,
    facts: Array.isArray(reasoningRaw.facts) ? reasoningRaw.facts.map(reasoningText) : reasoningRaw.facts,
    assumptions: Array.isArray(reasoningRaw.assumptions) ? reasoningRaw.assumptions.map(reasoningText) : reasoningRaw.assumptions,
    counterpoints: Array.isArray(reasoningRaw.counterpoints) ? reasoningRaw.counterpoints.map(reasoningText) : reasoningRaw.counterpoints,
    outline: Array.isArray(reasoningRaw.outline) ? reasoningRaw.outline.map(reasoningText) : reasoningRaw.outline,
    questions: Array.isArray(reasoningRaw.questions) ? reasoningRaw.questions.map(reasoningText) : reasoningRaw.questions,
    risks: Array.isArray(reasoningRaw.risks) ? reasoningRaw.risks.map(reasoningText) : reasoningRaw.risks
  } : reasoningRaw;
  const factCheck = await readJson(path.join(folderPath, "fact-check.json"), null);
  const aiCheck = await readJson(path.join(folderPath, "ai-check.json"), null);
  const candidates = await readJson(path.join(folderPath, "ai-candidates.json"), []);
  const imagePlan = await readJson(path.join(folderPath, "image-plan.json"), null);
  const assetPlan = await readJson(path.join(folderPath, "asset-plan.json"), null);
  const channelEdits = await readJson(path.join(folderPath, "dist", "edits.json"), {});
  const channelContent = {};
  if (manifest?.outputs?.length) {
    for (const output of manifest.outputs) {
      const generated = await fs.readFile(path.join(root, output.path), "utf8").catch(() => "");
      channelContent[output.channel] = channelEdits?.[output.channel]?.content || generated;
    }
  }
  const workflow = await readWorkflow(folderPath);
  const reviewSnapshots = await readReviewSnapshots(folderPath, publishedAtForDraft({ workflow }));
  const title = article.match(/^title:\s*(.+)$/m)?.[1] || article.match(/^#\s+(.+)$/m)?.[1] || path.basename(folderPath);
  return { folder, title, article, brief, sources, experiment, revision: revision(contents), channelContent, channelEdits, prompt, reasoning, factCheck, aiCheck, candidates, imagePlan, assetPlan, manifest, versions: await draftVersions(folderPath), workflow, reviewSnapshots: reviewSnapshots.snapshots, workflowLabels: WORKFLOW_LABELS };
}

async function saveCandidate(folder, candidate) {
  const folderPath = draftFolderPath(folder);
  const file = path.join(folderPath, "ai-candidates.json");
  const current = await readJson(file, []);
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type: String(candidate.type || "draft"),
    content: String(candidate.content || ""),
    model: String(candidate.model || ""),
    mode: String(candidate.mode || "ai"),
    createdAt: new Date().toISOString(),
    sourceFingerprint: String(candidate.sourceFingerprint || "")
  };
  current.unshift(item);
  await writeJson(file, current.slice(0, 30));
  return item;
}

async function saveChannelEdit(folder, channel, content) {
  const folderPath = draftFolderPath(folder);
  const file = path.join(folderPath, "dist", "edits.json");
  const current = await readJson(file, {});
  current[channel] = { content: String(content || ""), updatedAt: new Date().toISOString() };
  await writeJson(file, current);
  return current[channel];
}

async function allHotspots() {
  const dir = path.join(root, "content", "05-热点");
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => entry.name).sort().reverse();
  const reports = [];
  for (const name of files.slice(0, 14)) {
    const data = await readJson(path.join(dir, name), { items: [], failures: [], notices: [], generatedAt: null });
    reports.push({ file: name, ...data });
  }
  return reports;
}

async function readArticleCollection(collection) {
  const collectionPath = collection === "archive" ? ARCHIVE_COLLECTION : DRAFT_COLLECTION;
  const dir = path.join(root, ...collectionPath.split("/"));
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const drafts = [];
  for (const entry of entries.filter((item) => item.isDirectory()).sort((a, b) => b.name.localeCompare(a.name))) {
    const folder = path.join(...collectionPath.split("/"), entry.name);
    const article = await fs.readFile(path.join(root, folder, "article.md"), "utf8").catch(() => "");
    const title = article.match(/^title:\s*(.+)$/m)?.[1] || article.match(/^#\s+(.+)$/m)?.[1] || entry.name;
    const manifest = await fs.readFile(path.join(root, folder, "dist", "manifest.json"), "utf8").then(JSON.parse).catch(() => null);
    const workflow = await readWorkflow(path.join(root, folder));
    drafts.push({ folder, name: entry.name, title, hasPackage: Boolean(manifest), outputs: manifest?.outputs || [], workflow, archived: collection === "archive" });
  }
  return drafts;
}

async function readDrafts() {
  return readArticleCollection("draft");
}

async function readArchivedDrafts() {
  return readArticleCollection("archive");
}

async function moveArticleFolder(folder, fromCollection, toCollection) {
  const sourcePath = articleFolderPath(folder, fromCollection);
  if (!(await fs.stat(sourcePath).catch(() => null))?.isDirectory()) throw new Error("文章不存在或已被移动");
  const targetCollection = toCollection === "archive" ? ARCHIVE_COLLECTION : DRAFT_COLLECTION;
  const targetRoot = path.join(root, ...targetCollection.split("/"));
  await fs.mkdir(targetRoot, { recursive: true });
  const sourceName = path.basename(sourcePath);
  let targetName = sourceName;
  let targetPath = path.join(targetRoot, targetName);
  if (await fs.stat(targetPath).catch(() => null)) {
    targetName = `${sourceName}-${Date.now()}`;
    targetPath = path.join(targetRoot, targetName);
  }
  await fs.rename(sourcePath, targetPath);
  return path.relative(root, targetPath).replaceAll(path.sep, "/");
}

async function overview() {
  const config = await loadConfig(root);
  const latestName = await latestFile("content/05-热点", ".json");
  const latestPath = latestName ? path.join(root, "content", "05-热点", latestName) : null;
  const latest = latestPath ? await fs.readFile(latestPath, "utf8").then(JSON.parse).catch(() => ({ items: [], failures: [], notices: [], health: [] })) : { items: [], failures: [], notices: [], health: [] };
  const drafts = await readDrafts();
  const archived = await readArchivedDrafts();
  const sources = config.sourceConfig.sources;
  const channels = JSON.parse(await fs.readFile(path.join(root, "config", "channels.json"), "utf8"));
  const contentLibrary = await library();
  const schedule = await calendar();
  return {
    generatedAt: latest.generatedAt || null,
    hotspots: latest.items || [],
    failures: latest.failures || [],
    notices: latest.notices || [],
    health: latest.health || [],
    hotspotDigest: await latestDigest(),
    drafts,
    archived,
    sources: sources.map((source) => ({ id: source.id, name: source.name, enabled: source.enabled, provider: source.provider })),
    channels: Object.entries(channels.channels).map(([id, value]) => ({ id, ...value })),
    activity: (await activities()).slice(0, 12),
    library: {
      topics: contentLibrary.topics,
      materials: contentLibrary.materials,
      published: contentLibrary.published,
      drafts: contentLibrary.drafts,
      counts: { topics: contentLibrary.topics.length, materials: contentLibrary.materials.length, published: contentLibrary.published.length, drafts: contentLibrary.drafts.length }
    },
    topicItems: await topicItems(),
    calendar: schedule.days.slice(0, 31),
    review: await reviewData(),
    settings: {
      aiConfigured: Boolean(config.ai.apiKey),
      lookbackHours: config.hotspot.lookbackHours,
      hotspotLimit: config.hotspot.limit,
      agentReach: sources.some((source) => source.provider === "agent-reach" && source.enabled)
    },
    stats: {
      hotspots: (latest.items || []).length,
      drafts: drafts.length,
      triage: drafts.filter((draft) => draft.workflow.status === "triage").length,
      verification: drafts.filter((draft) => draft.workflow.status === "verification").length,
      ready: drafts.filter((draft) => draft.workflow.status === "ready").length,
      published: drafts.filter((draft) => draft.workflow.status === "published").length,
      activeSources: sources.filter((source) => source.enabled).length,
      outputChannels: Object.values(channels.channels).filter((channel) => channel.enabled).length
    }
  };
}

async function body(request) {
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw new Error("请求内容过大");
  }
  return raw ? JSON.parse(raw) : {};
}

async function serveStatic(request, response) {
  const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\//, "");
  const file = safeProjectPath(path.join("ui", relative));
  if (!file.startsWith(uiRoot + path.sep)) return json(response, 403, { error: "forbidden" });
  const data = await fs.readFile(file).catch(() => null);
  if (!data) return json(response, 404, { error: "not_found" });
  response.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store, max-age=0" });
  response.end(data);
}

const hotspotRoutes = createHotspotRoutes({ root, json, allHotspots, latestFile, readJson, writeJson, summarizeHotspots, recordActivity });
const publishingRoutes = createPublishingRoutes({ root, json, body, draftFolderPath, uploadWechatDraftForFolder, readWorkflow, writeWorkflow, recordActivity });
const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    const host = request.headers.host;
    if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) return json(response, 403, { error: "invalid_host" });
    if (request.headers.origin && request.headers.origin !== "http://" + host) return json(response, 403, { error: "invalid_origin" });
    if (!["GET", "POST"].includes(request.method)) return json(response, 405, { error: "method_not_allowed" });
    if (request.method === "POST" && (request.headers.origin !== "http://" + host || !/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || ""))) return json(response, 403, { error: "invalid_request" });
    if (request.method === "GET" && ["/login.html", "/account.html"].includes(url.pathname)) {
      response.writeHead(302, { Location: "/", "Cache-Control": "no-store" });
      return response.end();
    }
    if (await hotspotRoutes(request, response, url)) return;
    if (await publishingRoutes(request, response, url)) return;
    if (url.pathname === "/api/overview" && request.method === "GET") return json(response, 200, await overview());
    if (url.pathname === "/api/settings" && request.method === "GET") return json(response, 200, { ok: true, settings: await publicSettings() });
    if (url.pathname === "/api/settings" && request.method === "POST") {
      const payload = await body(request);
      const saved = await saveSettings(payload);
      await recordActivity("settings", "更新 AI 与热点追踪配置", { baseUrl: saved.baseUrl, model: saved.model, lookbackHours: saved.lookbackHours, hotspotLimit: saved.hotspotLimit, aiLimit: saved.aiLimit });
      return json(response, 200, { ok: true, settings: await publicSettings() });
    }
    if (url.pathname === "/api/wechat/settings" && request.method === "GET") {
      return json(response, 200, { ok: true, settings: publicWechatSettings(await loadConfig(root)) });
    }
    if (url.pathname === "/api/wechat/settings" && request.method === "POST") {
      const payload = await body(request);
      const settings = await saveWechatSettings(payload);
      await recordActivity("wechat-settings", "更新微信公众号发布配置", { configured: settings.configured, hasThumbPath: settings.hasThumbPath });
      return json(response, 200, { ok: true, settings });
    }
    if (url.pathname === "/api/wechat/test" && request.method === "POST") {
      try { return json(response, 200, await testWechatConnection(await loadConfig(root))); }
      catch (error) { return json(response, 502, { ok: false, error: error.message }); }
    }
    if (url.pathname === "/api/models" && request.method === "GET") {
      try { return json(response, 200, { ok: true, ...(await modelDirectory()) }); }
      catch (error) { return json(response, 502, { ok: false, error: error.message }); }
    }
    if (url.pathname === "/api/onboarding" && request.method === "GET") return json(response, 200, { ok: true, ...(await onboardingStatus()) });
    if (url.pathname === "/api/profile" && request.method === "GET") return json(response, 200, { ok: true, profile: await publicProfile() });
    if (url.pathname === "/api/style/status" && request.method === "GET") {
      const profile = await readStyleProfile(root);
      const corpus = await readJson(path.join(root, "content", "07-风格", "style-corpus.json"), null);
      return json(response, 200, { ok: true, profile, corpus: corpus ? { collectedAt: corpus.collectedAt, samples: corpus.samples?.length || 0, feedReport: corpus.feedReport || {} } : null });
    }
    if (url.pathname === "/api/style/learn" && request.method === "POST") {
      const payload = await body(request);
      try {
        const result = await learnStyle(await loadConfig(root), { maxPublic: payload.maxPublic, includeAuthor: payload.includeAuthor !== false });
        await recordActivity("style", `更新Weavora写作风格：${result.profile.corpus.total} 份样本`, { samples: result.profile.corpus.total, publicReference: result.profile.corpus.publicReference, author: result.profile.corpus.author, failures: result.feedReport.failures?.length || 0 });
        return json(response, 200, { ok: true, profile: result.profile, corpus: { collectedAt: result.profile.generatedAt, samples: result.profile.corpus.total, feedReport: result.feedReport }, message: "已抓取公开技术样本并更新Weavora风格档案" });
      } catch (error) {
        return json(response, 502, { ok: false, error: "风格学习失败：" + error.message });
      }
    }
    if (url.pathname === "/api/profile" && request.method === "POST") {
      const payload = await body(request);
      const current = await publicProfile();
      const profile = {
        brandName: String(payload.brandName ?? current.brandName).trim().slice(0, 120),
        authorName: String(payload.authorName ?? current.authorName).trim().slice(0, 80),
        positioning: String(payload.positioning ?? current.positioning).trim().slice(0, 500),
        audience: String(payload.audience ?? current.audience).trim().slice(0, 300),
        tone: String(payload.tone ?? current.tone).trim().slice(0, 500),
        pillars: Array.isArray(payload.pillars) ? payload.pillars.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 8) : current.pillars,
        forbidden: Array.isArray(payload.forbidden) ? payload.forbidden.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 8) : current.forbidden,
        defaultCta: String(payload.defaultCta ?? current.defaultCta).trim().slice(0, 300)
      };
      if (!profile.brandName || !profile.positioning || !profile.audience) return json(response, 400, { ok: false, error: "品牌名、定位和目标读者不能为空" });
      await writeJson(path.join(root, "config", "profile.json"), profile);
      await recordActivity("profile", "更新品牌与作者画像");
      return json(response, 200, { ok: true, profile });
    }
    if (url.pathname === "/api/settings/test" && request.method === "POST") {
      const config = await loadConfig(root);
      if (!config.ai.apiKey) return json(response, 400, { ok: false, error: "请先保存 API Key" });
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), config.ai.timeoutMs || 90000);
        let result;
        try {
          result = await fetch(config.ai.baseUrl + "/models", { headers: { "Authorization": "Bearer " + config.ai.apiKey }, signal: controller.signal });
        } catch (error) {
          if (error?.name === "AbortError") return json(response, 504, { ok: false, error: "连接测试超时，请检查网络或稍后重试" });
          throw error;
        } finally { clearTimeout(timeout); }
        const data = await result.json().catch(() => ({}));
        if (!result.ok) return json(response, 502, { ok: false, error: data.error?.message || "API 返回 HTTP " + result.status });
        await aiChat(config, "你是连接测试助手。只回复 OK。", "请回复 OK");
        return json(response, 200, { ok: true, modelCount: Array.isArray(data.data) ? data.data.length : null, protocol: config.ai.wireApi, message: "连接成功，AI 生成接口可用" });
      } catch (error) {
        return json(response, 502, { ok: false, error: "连接失败：" + error.message });
      }
    }
    if (url.pathname === "/api/images/plan" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "").trim();
      if (!folder) return json(response, 400, { ok: false, error: "缺少草稿目录" });
      try {
        const draft = await readDraft(folder);
        const config = await loadConfig(root);
        const assetPlan = await createAssetPlan(config, {
          ...draft,
          title: typeof payload.title === "string" ? payload.title : draft.title,
          article: typeof payload.article === "string" ? payload.article : draft.article,
          brief: typeof payload.brief === "string" ? payload.brief : draft.brief
        });
        const imageDraft = {
          ...draft,
          title: typeof payload.title === "string" ? payload.title : draft.title,
          article: typeof payload.article === "string" ? payload.article : draft.article,
          brief: typeof payload.brief === "string" ? payload.brief : draft.brief,
          sources: typeof payload.sources === "string" ? payload.sources : draft.sources,
          experiment: typeof payload.experiment === "string" ? payload.experiment : draft.experiment,
          assetPlan
        };
        const plan = await createImagePlan(config, imageDraft);
        await writeJson(path.join(draftFolderPath(folder), "image-plan.json"), { ...plan, generatedAt: new Date().toISOString() });
        await writeJson(path.join(draftFolderPath(folder), "asset-plan.json"), { ...assetPlan, generatedAt: new Date().toISOString() });
        await recordActivity("image-plan", "生成文章配图方案：" + draft.title, { folder, mode: plan.mode, illustrations: plan.illustrations.length });
        return json(response, 200, { ok: true, plan, assetPlan });
      } catch (error) {
        return json(response, 502, { ok: false, error: error.message });
      }
    }
    if (url.pathname === "/api/assets/library" && request.method === "GET") {
      return json(response, 200, { ok: true, library: await readAssetLibrary() });
    }
    if (url.pathname === "/api/assets/plan" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "").trim();
      if (!folder) return json(response, 400, { ok: false, error: "缺少草稿目录" });
      try {
        const draft = await readDraft(folder);
        const config = await loadConfig(root);
        const assetPlan = await createAssetPlan(config, {
          ...draft,
          title: typeof payload.title === "string" ? payload.title : draft.title,
          article: typeof payload.article === "string" ? payload.article : draft.article,
          brief: typeof payload.brief === "string" ? payload.brief : draft.brief
        });
        await writeJson(path.join(draftFolderPath(folder), "asset-plan.json"), { ...assetPlan, generatedAt: new Date().toISOString() });
        await recordActivity("asset-plan", "AI 选择Weavora品牌素材：" + draft.title, { folder, mode: assetPlan.mode, inline: assetPlan.inline.length, useCharacter: assetPlan.cover.useCharacter });
        return json(response, 200, { ok: true, assetPlan, library: await readAssetLibrary() });
      } catch (error) {
        return json(response, 502, { ok: false, error: error.message });
      }
    }
    if (url.pathname === "/api/assets/copy" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "").trim();
      try {
        const folderPath = draftFolderPath(folder);
        const library = await readAssetLibrary();
        const ids = [...new Set(Array.isArray(payload.ids) ? payload.ids.map(String) : [])].slice(0, 3);
        const results = [];
        for (const id of ids) {
          const asset = library.assets.find((item) => item.id === id && item.type === "sticker");
          if (!asset) throw new Error("素材不存在：" + id);
          const source = safeProjectPath(asset.path);
          const targetDir = path.join(folderPath, "assets", "brand");
          await fs.mkdir(targetDir, { recursive: true });
          const target = path.join(targetDir, path.basename(source));
          await fs.copyFile(source, target);
          results.push({ id, alt: `Weavora表情：${asset.caption}`, articlePath: path.relative(folderPath, target).replaceAll(path.sep, "/"), path: path.relative(root, target).replaceAll(path.sep, "/") });
        }
        return json(response, 200, { ok: true, results });
      } catch (error) {
        return json(response, 400, { ok: false, error: error.message });
      }
    }
    if (url.pathname === "/api/images/devto/batch" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "").trim();
      if (!folder) return json(response, 400, { ok: false, error: "缺少草稿目录" });
      if (!Array.isArray(payload.items) || !payload.items.length) return json(response, 400, { ok: false, error: "没有可生成的配图方案" });
      const config = await loadConfig(root);
      try {
        draftFolderPath(folder);
        const items = payload.items.slice(0, 6).map((item) => ({
          id: String(item?.id || "").trim(),
          anchor: String(item?.anchor || "").trim().slice(0, 120),
          kind: item?.kind === "cover" ? "cover" : "article",
          coverTitle: String(item?.coverTitle || "").trim().slice(0, 180),
          referenceStyle: item?.referenceStyle === true,
          brandAssetId: String(item?.brandAssetId || "").trim(),
          aspectRatio: String(item?.aspectRatio || item?.ratio || (item?.kind === "cover" ? "16:9" : "4:3")),
          prompt: String(item?.prompt || "").trim(),
          alt: String(item?.alt || item?.label || "文章配图").trim().slice(0, 120)
        })).filter((item) => item.prompt);
        const results = await mapLimit(items, 2, async (item) => {
          try { return { ...await generateDraftImage(config, folder, item), id: item.id, anchor: item.anchor }; }
          catch (error) { return { ok: false, error: error.message, id: item.id, anchor: item.anchor, kind: item.kind, alt: item.alt }; }
        });
        const success = results.filter((item) => item.ok);
        await recordActivity("image", `批量生成文章配图：${success.length}/${results.length}`, { folder, count: success.length, requested: results.length });
        return json(response, 200, { ok: true, results, count: success.length, total: results.length });
      } catch (error) {
        return json(response, 502, { ok: false, error: error.message });
      }
    }
    if (url.pathname === "/api/images/devto" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "").trim();
      const config = await loadConfig(root);
      if (!folder) return json(response, 400, { ok: false, error: "缺少草稿目录" });
      try {
        const result = await generateDraftImage(config, folder, payload);
        const kind = result.kind;
        const saved = result;
        if (result.cached) return json(response, 200, result);
        await recordActivity("image", "生成 dev.to 文章配图", { folder, provider: "dev.to", kind, path: saved.path });
        return json(response, 200, result);
      } catch (error) {
        return json(response, 502, { ok: false, error: error.message });
      }
    }
    if (url.pathname === "/api/image" && request.method === "GET") {
      const relativePath = url.searchParams.get("path") || "";
      try {
        const file = safeProjectPath(relativePath);
        const extension = path.extname(file).toLowerCase();
        if (!mime[extension]?.startsWith("image/")) return json(response, 415, { ok: false, error: "只允许预览图片文件" });
        const data = await fs.readFile(file);
        response.writeHead(200, { "Content-Type": mime[extension], "Cache-Control": "no-store", "Content-Security-Policy": "sandbox; default-src 'none'" });
        return response.end(data);
      } catch (error) {
        return json(response, 404, { ok: false, error: "图片不存在" });
      }
    }
    if (url.pathname === "/api/topics" && request.method === "GET") return json(response, 200, { ok: true, items: await topicItems() });
    if (url.pathname === "/api/topics/status" && request.method === "POST") {
      const payload = await body(request);
      const title = String(payload.title || "").trim();
      const status = String(payload.status || "triage");
      if (!title || !["triage", "accepted", "archived"].includes(status)) return json(response, 400, { ok: false, error: "选题标题或状态无效" });
      const file = path.join(root, "content", "00-选题", "待评估.md");
      const current = await fs.readFile(file, "utf8").catch(() => "");
      const marker = status === "accepted" ? "x" : status === "archived" ? "-" : " ";
      const lines = current.split(/\r?\n/);
      const lineIndex = lines.findIndex((line) => line.includes("**" + title + "**"));
      if (lineIndex < 0) return json(response, 404, { ok: false, error: "未找到该选题" });
      lines[lineIndex] = lines[lineIndex].replace(/^- \[[ xX-]\]/, "- [" + marker + "]");
      await fs.writeFile(file, lines.join("\n"), "utf8");
      await recordActivity("topic", "更新选题状态：" + title, { status });
      return json(response, 200, { ok: true, items: await topicItems() });
    }
    if (url.pathname === "/api/library" && request.method === "GET") return json(response, 200, await library());
    if (url.pathname === "/api/library/file" && request.method === "GET") {
      const relative = String(url.searchParams.get("path") || "");
      const file = safeProjectPath(relative);
      if (!file.startsWith(path.join(root, "content") + path.sep)) return json(response, 403, { ok: false, error: "只允许查看内容目录文件" });
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile()) return json(response, 404, { ok: false, error: "文件不存在" });
      const content = await fs.readFile(file, "utf8");
      return json(response, 200, { ok: true, path: relative, content });
    }
    if (url.pathname === "/api/calendar" && request.method === "GET") return json(response, 200, await calendar());
    if (url.pathname === "/api/package" && request.method === "GET") {
      const folder = url.searchParams.get("folder") || "";
      if (!folder) return json(response, 400, { ok: false, error: "缺少草稿目录" });
      return json(response, 200, await packageInfo(folder));
    }
    if (url.pathname === "/api/review" && request.method === "GET") return json(response, 200, await reviewData());
    if (url.pathname === "/api/review/snapshots" && request.method === "GET") {
      const folder = String(url.searchParams.get("folder") || "");
      if (folder) {
        const draft = await readDraft(folder);
        const snapshots = await ensureReviewSnapshots(draftFolderPath(folder), publishedAtForDraft(draft));
        return json(response, 200, { ok: true, folder, title: draft.title, publishedAt: snapshots.publishedAt, snapshots: snapshots.snapshots });
      }
      const snapshots = await allReviewSnapshots();
      return json(response, 200, { ok: true, snapshots, stats: reviewSnapshotStats(snapshots) });
    }
    if (url.pathname === "/api/review/snapshots" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const stageId = String(payload.stage || "").toLowerCase().replace(/\+/g, "");
      const stage = REVIEW_SNAPSHOT_STAGES.find((item) => item.id === stageId);
      if (!stage) return json(response, 400, { ok: false, error: "复盘节点必须是 T+1、T+3 或 T+7" });
      const draft = await readDraft(folder);
      const folderPath = draftFolderPath(folder);
      const publishedAt = publishedAtForDraft(draft);
      if (!publishedAt) return json(response, 409, { ok: false, error: "这篇文章还没有登记为已发布，暂时不能录入文章级复盘" });
      const current = await ensureReviewSnapshots(folderPath, publishedAt);
      const snapshot = current.snapshots.find((item) => item.id === stage.id);
      const integer = (value) => {
        const number = Number(value ?? 0);
        if (!Number.isFinite(number) || number < 0) throw new Error("复盘指标必须是大于等于 0 的数字");
        return Math.min(Math.floor(number), 1000000000);
      };
      try {
        snapshot.reads = integer(payload.reads);
        snapshot.likes = integer(payload.likes);
        snapshot.saves = integer(payload.saves);
        snapshot.shares = integer(payload.shares);
        snapshot.comments = integer(payload.comments);
        snapshot.newFollowers = integer(payload.newFollowers);
      } catch (error) {
        return json(response, 400, { ok: false, error: error.message });
      }
      snapshot.notes = String(payload.notes || "").trim().slice(0, 2000);
      snapshot.capturedAt = String(payload.capturedAt || new Date().toISOString());
      if (Number.isNaN(new Date(snapshot.capturedAt).getTime())) snapshot.capturedAt = new Date().toISOString();
      snapshot.status = "captured";
      snapshot.updatedAt = new Date().toISOString();
      await writeJson(reviewSnapshotFile(folderPath), { publishedAt, snapshots: current.snapshots, updatedAt: new Date().toISOString() });
      await recordActivity("review-snapshot", `记录 ${stage.label} 复盘：${draft.title}`, { folder, stage: stage.id, reads: snapshot.reads });
      return json(response, 200, { ok: true, folder, title: draft.title, publishedAt, snapshot, snapshots: current.snapshots });
    }
    if (url.pathname === "/api/review/export" && request.method === "GET") {
      const review = await reviewData(url.searchParams.get("period") || undefined);
      const rows = [["period", "published", "reads", "saves", "shares", "newFollowers", "notes"], [review.period, review.published, review.reads, review.saves, review.shares, review.newFollowers, String(review.notes || "").replace(/\r?\n/g, " ")]];
      rows.push([]);
      rows.push(["title", "stage", "targetAt", "capturedAt", "reads", "likes", "saves", "shares", "comments", "newFollowers", "notes"]);
      for (const snapshot of review.snapshots || []) rows.push([snapshot.title, snapshot.label, snapshot.targetAt, snapshot.capturedAt, snapshot.reads, snapshot.likes, snapshot.saves, snapshot.shares, snapshot.comments, snapshot.newFollowers, String(snapshot.notes || "").replace(/\r?\n/g, " ")]);
      for (const record of review.publishedRecords || []) rows.push([review.period, 1, "", "", "", "", record.title]);
      const csv = rows.map((row) => row.map((value) => '"' + String(value ?? "").replace(/"/g, '""') + '"').join(",")).join("\r\n") + "\r\n";
      response.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": "attachment; filename=weavora-review-" + review.period + ".csv", "Cache-Control": "no-store" });
      response.end("\ufeff" + csv);
      return;
    }
    if (url.pathname === "/api/review" && request.method === "POST") {
      const payload = await body(request);
      const current = { ...(await reviewData()), ...payload, period: String(payload.period || new Date().toISOString().slice(0, 7)) };
      for (const key of ["published", "reads", "saves", "shares", "newFollowers"]) current[key] = Math.max(0, Number(current[key] || 0));
      await writeJson(path.join(root, "logs", "review.json"), current);
      await recordActivity("review", `更新 ${current.period} 数据复盘`);
      return json(response, 200, { ok: true, review: current });
    }
    if (url.pathname === "/api/draft/preview" && request.method === "POST") {
      const payload = await body(request);
      if (typeof payload.article !== "string") return json(response, 400, { ok: false, error: "缺少文章内容" });
      const folder = String(payload.folder || "").trim();
      if (folder) articleFolderPath(folder, "any");
      return json(response, 200, { ok: true, html: previewDocument(payload.article, folder) });
    }
    if (url.pathname === "/preview" && request.method === "GET") {
      const folder = url.searchParams.get("folder") || "";
      const folderPath = articleFolderPath(folder, "any");
      const article = await fs.readFile(path.join(folderPath, "article.md"), "utf8").catch(() => "");
      if (!article) return json(response, 404, { ok: false, error: "文章不存在" });
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, max-age=0", "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data: https:; style-src 'unsafe-inline'" });
      response.end(previewDocument(article, folder));
      return;
    }
    if (url.pathname === "/api/draft" && request.method === "GET") {
      const folder = url.searchParams.get("folder") || "";
      if (!folder) return json(response, 400, { ok: false, error: "缺少草稿目录" });
      return json(response, 200, await readDraft(folder));
    }
    if (url.pathname === "/api/drafts/ai-write" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const draft = await readDraft(folder);
      const config = await loadConfig(root);
      const prompt = [
        "请依据当前工作区的作者资料和核验材料，写出可以直接交给编辑审阅的完整文章，不是提纲、模板或写作计划。",
        "文章写法：" + styleInstruction(payload.style),
        styleTextureInstruction(payload.style),
        "作者画像：\n" + JSON.stringify(config.profile || {}),
        "文章标题：" + draft.title,
        "请输出完整 Markdown，保留一个一级标题；小标题只在内容确实需要时使用，最多 4 个，不要机械套用‘背景、影响、总结’。",
      humanWritingBrief(config.style),
        "没有实验记录时，不得写成‘我测试了’或虚构体验；不要编造版本、数据、代码执行结果或来源。对无法确认的地方只用一句自然语言说明证据边界，不要留下‘待补充’、‘这里可以填写’等占位符。文章开头禁止使用‘先记下我看到这条的现场’‘我看到这条……’‘写到这里……’等过程播报，也不要把平台分数、评论数、采集时间写成故事主角。",
        "选题简报：\n" + draft.brief.slice(0, 10000),
        "原始资料：\n" + draft.sources.slice(0, 12000),
        "实验记录：\n" + draft.experiment.slice(0, 12000),
        "AI 推理结果（如果存在，必须重新核对，不可当作事实）：\n" + JSON.stringify(draft.reasoning || {}),
        "当前草稿（可作为结构参考）：\n" + draft.article.slice(0, 16000)
      ].join("\n\n");
      const rawContent = await aiChat(config, "你是严谨的内容编辑。只使用输入中的事实，保留作者的语气和实际经历；写作完成后主动删除模板句。", prompt, { temperature: 0.78 });
      const content = cleanMarkdownContent(rawContent, draft.article);
      const configModel = (await loadConfig(root)).ai.model;
      const candidate = await saveCandidate(folder, { type: "draft", content, model: configModel, sourceFingerprint: contentFingerprint(draft.article, draft.sources, draft.experiment) });
      await recordActivity("ai-write", "生成 AI 初稿候选：" + draft.title, { folder });
      return json(response, 200, { ok: true, content, candidate, title: draft.title, folder });
    }
    if (url.pathname === "/api/drafts/check" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const draft = await readDraft(folder);
      const config = await loadConfig(root);
      const article = typeof payload.article === "string" ? payload.article : draft.article;
      const sources = typeof payload.sources === "string" ? payload.sources : draft.sources;
      const experiment = typeof payload.experiment === "string" ? payload.experiment : draft.experiment;
      const report = checkArticle(article, sources, experiment, config.style);
      await writeJson(path.join(draftFolderPath(folder), "fact-check.json"), { ...report, fingerprint: contentFingerprint(article, sources, experiment), checkedAt: new Date().toISOString() });
      await writeWorkflow(draftFolderPath(folder), { ...(draft.workflow || defaultWorkflow()), lastCheckedAt: new Date().toISOString() });
      await recordActivity("check", "完成文章核验：" + draft.title, { folder, status: report.status, score: report.score });
      return json(response, 200, { ok: true, report });
    }
    if (url.pathname === "/api/drafts/preflight" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const draft = await readDraft(folder);
      const article = typeof payload.article === "string" ? payload.article : draft.article;
      const sources = typeof payload.sources === "string" ? payload.sources : draft.sources;
      const experiment = typeof payload.experiment === "string" ? payload.experiment : draft.experiment;
      const brief = typeof payload.brief === "string" ? payload.brief : draft.brief;
      const report = draft.factCheck?.fingerprint === contentFingerprint(article, sources, experiment) ? draft.factCheck : null;
      const gate = preflightDraft({ ...draft, article, sources, experiment, brief }, report, draft.manifest);
      await recordActivity("preflight", "完成发布前门禁检查：" + draft.title, { folder, status: gate.status, score: gate.score });
      return json(response, 200, { ok: true, gate });
    }
    if (url.pathname === "/api/drafts/reason" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const folderPath = draftFolderPath(folder);
      const draft = await readDraft(folder);
      const reasoning = await reasonDraft(await loadConfig(root), {
        ...draft,
        article: typeof payload.article === "string" ? payload.article : draft.article,
        sources: typeof payload.sources === "string" ? payload.sources : draft.sources,
        experiment: typeof payload.experiment === "string" ? payload.experiment : draft.experiment
      });
      await writeJson(path.join(folderPath, "ai-reasoning.json"), { ...reasoning, generatedAt: new Date().toISOString() });
      await recordActivity("reason", "完成 AI 编辑推理：" + draft.title, { folder, mode: reasoning.mode });
      return json(response, 200, { ok: true, reasoning });
    }
    if (url.pathname === "/api/drafts/assist" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const draft = await readDraft(folder);
      const result = await assistDraft(await loadConfig(root), {
        ...draft,
        brief: typeof payload.brief === "string" ? payload.brief : draft.brief,
        article: typeof payload.article === "string" ? payload.article : draft.article,
        sources: typeof payload.sources === "string" ? payload.sources : draft.sources,
        experiment: typeof payload.experiment === "string" ? payload.experiment : draft.experiment
        }, String(payload.mode || ""), String(payload.selection || ""), String(payload.style || "analysis"));
      if (String(payload.mode || "") === "check") await writeJson(path.join(draftFolderPath(folder), "ai-check.json"), { ...result, checkedAt: new Date().toISOString() });
      if (["brief", "title_summary", "rewrite", "humanize"].includes(String(payload.mode || ""))) {
        const config = await loadConfig(root);
        const candidateContent = payload.mode === "rewrite" ? result.content : JSON.stringify(result, null, 2);
        result.candidate = await saveCandidate(folder, { type: payload.mode, content: candidateContent, model: config.ai.model, sourceFingerprint: contentFingerprint(draft.article, draft.sources, draft.experiment) });
      }
      await recordActivity("ai-assist", "完成 AI 编辑辅助：" + draft.title, { folder, mode: payload.mode });
      return json(response, 200, { ok: true, result });
    }
    if (url.pathname === "/api/drafts/candidate" && request.method === "POST") {
      const payload = await body(request);
      const candidate = await saveCandidate(String(payload.folder || ""), payload);
      await recordActivity("candidate", "保存 AI 候选记录", { folder: payload.folder, type: candidate.type });
      return json(response, 200, { ok: true, candidate });
    }
    if (url.pathname === "/api/drafts/create" && request.method === "POST") {
      const payload = await body(request);
      const title = String(payload.title || "").trim();
      if (!title) return json(response, 400, { ok: false, error: "请输入文章标题" });
      const folder = await createDraft(root, ["--title", title]);
      if (payload.link || payload.sourceName || payload.summary) {
        const sourceLines = [
          "# 原始资料",
          "",
          "- 来源：" + String(payload.sourceName || "热点来源").replace(/[\r\n]/g, " "),
          "- 原文：" + String(payload.link || "").replace(/[\r\n]/g, " "),
          "- 摘要：" + String(payload.summary || "").replace(/[\r\n]/g, " "),
          "- 采集时间：" + new Date().toISOString(),
          ""
        ].join("\n");
        await fs.writeFile(path.join(folder, "sources.md"), sourceLines, "utf8");
      }
      await recordActivity("draft", `创建草稿：${title}`, { folder: path.relative(root, folder) });
      return json(response, 200, { ok: true, folder: path.relative(root, folder), draft: await readDraft(path.relative(root, folder)) });
    }
    if (url.pathname === "/api/drafts/archive" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const action = String(payload.action || "");
      if (!folder) return json(response, 400, { ok: false, error: "缺少文章目录" });
      if (action === "archive") {
        const targetFolder = await moveArticleFolder(folder, "draft", "archive");
        await recordActivity("archive", `归档文章：${path.basename(targetFolder)}`, { folder, targetFolder });
        return json(response, 200, { ok: true, action, folder: targetFolder });
      }
      if (action === "restore") {
        const targetFolder = await moveArticleFolder(folder, "archive", "draft");
        await recordActivity("restore-archive", `恢复归档文章：${path.basename(targetFolder)}`, { folder, targetFolder });
        return json(response, 200, { ok: true, action, folder: targetFolder });
      }
      if (action === "delete") {
        const folderPath = articleFolderPath(folder, "any");
        await fs.rm(folderPath, { recursive: true, force: true });
        await recordActivity("delete", `删除文章：${path.basename(folderPath)}`, { folder });
        return json(response, 200, { ok: true, action, folder });
      }
      return json(response, 400, { ok: false, error: "不支持的文章操作" });
    }
    if (url.pathname === "/api/topics/triage" && request.method === "POST") {
      const payload = await body(request);
      const title = String(payload.title || "").trim();
      const link = String(payload.link || "").trim();
      const sourceName = String(payload.sourceName || "未知来源").trim();
      if (!title) return json(response, 400, { ok: false, error: "选题标题不能为空" });
      const file = path.join(root, "content", "00-选题", "待评估.md");
      const current = await fs.readFile(file, "utf8").catch(() => "# 待评估选题\n");
      const entry = `\n- [ ] **${title.replace(/[\r\n]/g, " ")}**\n  - 来源：${sourceName.replace(/[\r\n]/g, " ")}\n  - 原文：${link}\n  - 记录：${new Date().toISOString()}\n`;
      if (!current.includes(`**${title}**`)) await fs.writeFile(file, current.trimEnd() + "\n" + entry, "utf8");
      await recordActivity("triage", `加入待评估选题：${title}`, { link, sourceName });
      return json(response, 200, { ok: true, path: path.relative(root, file) });
    }
    if (url.pathname === "/api/drafts/save" && request.method === "POST") {
      const payload = await body(request);
      const folderPath = draftFolderPath(String(payload.folder || ""));
      const { versionId } = await saveDraft(folderPath, payload, payload.revision, String(payload.reason || "手动保存"));
      await recordActivity("save", `保存草稿：${path.basename(folderPath)}`, { folder: path.relative(root, folderPath) });
      return json(response, 200, { ok: true, versionId, draft: await readDraft(path.relative(root, folderPath)) });
    }
    if (url.pathname === "/api/drafts/restore" && request.method === "POST") {
      const payload = await body(request);
      const folderPath = draftFolderPath(String(payload.folder || ""));
      const id = String(payload.versionId || "").replace(/[^0-9a-fTZ-]/gi, "");
      if (!id) return json(response, 400, { ok: false, error: "版本编号无效" });
      const snapshot = await readJson(path.join(folderPath, "versions", id + ".json"), null);
      if (!snapshot) return json(response, 404, { ok: false, error: "版本不存在" });
      await saveDraft(folderPath, snapshot, payload.revision, "恢复版本 " + id);
      await recordActivity("restore", `恢复草稿版本：${path.basename(folderPath)}`, { folder: path.relative(root, folderPath), versionId: id });
      return json(response, 200, { ok: true, draft: await readDraft(path.relative(root, folderPath)) });
    }
    if (url.pathname === "/api/drafts/status" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const folderPath = draftFolderPath(folder);
      const current = await readWorkflow(folderPath);
      const status = String(payload.status || current.status);
      if (!WORKFLOW_STATUSES.includes(status)) return json(response, 400, { ok: false, error: "不支持的内容状态" });
      const workflow = await writeWorkflow(folderPath, {
        ...current,
        status,
        scheduledAt: typeof payload.scheduledAt === "string" ? payload.scheduledAt : current.scheduledAt,
        publishedAt: typeof payload.publishedAt === "string" && payload.publishedAt ? payload.publishedAt : ((status === "published" || status === "reviewed") ? (current.publishedAt || new Date().toISOString()) : current.publishedAt),
        notes: typeof payload.notes === "string" ? payload.notes : current.notes
      });
      const draft = await readDraft(folder);
      let publishedRecord = null;
      if (status === "published" || status === "reviewed") {
        publishedRecord = await writePublishedRecord(folder, draft, workflow);
        await ensureReviewSnapshots(folderPath, publishedAtForDraft({ ...draft, workflow }));
      }
      await recordActivity("status", WORKFLOW_LABELS[status] + "：" + draft.title, { folder, status, publishedRecord });
      return json(response, 200, { ok: true, workflow, draft: await readDraft(folder), publishedRecord });
    }
    if (url.pathname === "/api/drafts/action" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const folderPath = draftFolderPath(folder);
      const action = String(payload.action || "");
      const draft = await readDraft(folder);
      if (action === "prompt") {
        const file = await createPrompt(root, ["--title", draft.title, "--folder", folder]);
        await recordActivity("prompt", `生成写作提示：${draft.title}`, { folder });
        return json(response, 200, { ok: true, path: path.relative(root, file), draft: await readDraft(folder) });
      }
      if (action === "render") {
        const file = await renderDraft(root, ["--folder", folder]);
        await recordActivity("render", `生成公众号预览：${draft.title}`, { folder });
        return json(response, 200, { ok: true, path: path.relative(root, file), draft: await readDraft(folder) });
      }
      if (action === "open") return json(response, 200, { ok: true, draft });
      return json(response, 400, { ok: false, error: "不支持的草稿操作" });
    }
    if (url.pathname === "/api/publish-record" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const channel = String(payload.channel || "");
      const folderPath = draftFolderPath(folder);
      const draft = await readDraft(folder);
      const manifestPath = path.join(folderPath, "dist", "manifest.json");
      const manifest = await readJson(manifestPath, null);
      if (!manifest) return json(response, 400, { ok: false, error: "请先生成发布包" });
      const output = (manifest.outputs || []).find((item) => item.channel === channel);
      if (!output) return json(response, 404, { ok: false, error: "发布渠道不存在" });
      const channelStatus = String(payload.status || "published");
      if (!PUBLISH_STATUSES.includes(channelStatus)) return json(response, 400, { ok: false, error: "不支持的平台状态" });
      output.status = channelStatus;
      output.url = String(payload.url || "");
      output.publishedAt = String(payload.publishedAt || (channelStatus === "published" ? new Date().toISOString() : ""));
      output.error = String(payload.error || "");
      manifest.generatedAt = new Date().toISOString();
      manifest.status = (manifest.outputs || []).some((item) => item.status === "failed") ? "attention" : ((manifest.outputs || []).every((item) => item.status === "published" || item.status === "skipped") ? "published" : "ready_for_review");
      await writeJson(manifestPath, manifest);
      const current = await readWorkflow(folderPath);
      const channels = { ...(current.channels || {}), [channel]: { status: output.status, url: output.url, publishedAt: output.publishedAt, error: output.error } };
      const publishedCount = Object.values(channels).filter((item) => item.status === "published").length;
      const workflow = await writeWorkflow(folderPath, { ...current, channels, status: publishedCount ? (publishedCount === manifest.outputs.length ? "published" : "ready") : current.status, publishedAt: publishedCount ? (current.publishedAt || new Date().toISOString()) : current.publishedAt });
      let publishedRecord = null;
      if (channelStatus === "published") await ensureReviewSnapshots(folderPath, publishedAtForDraft({ ...draft, workflow }));
      if (workflow.status === "published") publishedRecord = await writePublishedRecord(folder, draft, workflow);
      const actionText = channelStatus === "published" ? "已发布" : channelStatus === "failed" ? "发布失败" : "已更新状态";
      await recordActivity("publish", output.label + "：" + actionText + " · " + draft.title, { folder, channel, status: channelStatus, url: output.url });
      return json(response, 200, { ok: true, manifest, workflow, publishedRecord });
    }
    if (url.pathname === "/api/publish-edit" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const channel = String(payload.channel || "");
      if (!channel) return json(response, 400, { ok: false, error: "缺少发布渠道" });
      const edit = await saveChannelEdit(folder, channel, payload.content);
      await recordActivity("publish-edit", "保存平台独立内容", { folder, channel });
      return json(response, 200, { ok: true, edit });
    }
    if (url.pathname === "/api/publish-retry" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      const channel = String(payload.channel || "");
      const folderPath = draftFolderPath(folder);
      const manifestPath = path.join(folderPath, "dist", "manifest.json");
      const manifest = await readJson(manifestPath, null);
      const output = (manifest?.outputs || []).find((item) => item.channel === channel);
      if (!output) return json(response, 404, { ok: false, error: "发布渠道不存在" });
      output.status = "ready_for_review"; output.error = ""; output.retryCount = Number(output.retryCount || 0) + 1; output.lastRetryAt = new Date().toISOString();
      manifest.status = "ready_for_review"; manifest.generatedAt = new Date().toISOString();
      await writeJson(manifestPath, manifest);
      await recordActivity("publish-retry", "重置平台发布任务", { folder, channel, retryCount: output.retryCount });
      return json(response, 200, { ok: true, manifest });
    }
    if (url.pathname === "/api/sources" && request.method === "POST") {
      const payload = await body(request);
      const sourceConfigPath = path.join(root, "config", "sources.json");
      const sourceConfig = await readJson(sourceConfigPath, { sources: [] });
      if (payload.action === "add") {
        const name = String(payload.name || "").trim();
        const sourceUrl = String(payload.url || "").trim();
        if (!name || !sourceUrl) return json(response, 400, { ok: false, error: "来源名称和 RSS 地址不能为空" });
        if (!/^https?:\/\//i.test(sourceUrl)) return json(response, 400, { ok: false, error: "RSS 地址必须以 http:// 或 https:// 开头" });
        const baseId = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom-source";
        let id = baseId;
        let suffix = 2;
        while (sourceConfig.sources.some((item) => item.id === id)) id = baseId + "-" + suffix++;
        const source = {
          id,
          name,
          provider: String(payload.provider || "rss"),
          url: sourceUrl,
          enabled: true,
          trust: Math.max(1, Math.min(5, Number(payload.trust || 3))),
          maxItems: Math.max(1, Math.min(200, Number(payload.maxItems || 50))),
          tags: String(payload.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean)
        };
        sourceConfig.sources.push(source);
        await writeJson(sourceConfigPath, sourceConfig);
        await recordActivity("source", "添加来源：" + source.name, { id: source.id, url: source.url });
        return json(response, 200, { ok: true, source });
      }
      const source = sourceConfig.sources.find((item) => item.id === payload.id);
      if (!source) return json(response, 404, { ok: false, error: "来源不存在" });
      source.enabled = Boolean(payload.enabled);
      await writeJson(sourceConfigPath, sourceConfig);
      await recordActivity("source", `${source.enabled ? "启用" : "停用"}来源：${source.name}`, { id: source.id });
      return json(response, 200, { ok: true, source: { id: source.id, name: source.name, enabled: source.enabled } });
    }
    if (url.pathname.startsWith("/api/")) return json(response, 404, { error: "not_found" });
    return serveStatic(request, response);
  } catch (error) {
    return json(response, error.status || 500, { ok: false, error: error.message });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Weavora 内容工作台 UI：http://127.0.0.1:${port}`);
});

export { server };

