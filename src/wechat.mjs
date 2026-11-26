import fs from "node:fs/promises";
import path from "node:path";

function withTimeout(config, task) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.wechat.timeoutMs || 20000);
  return Promise.resolve().then(() => task(controller.signal)).finally(() => clearTimeout(timer));
}

function apiError(data, fallback = "微信公众号接口请求失败") {
  if (data?.errcode && Number(data.errcode) !== 0) return `${data.errmsg || fallback}（${data.errcode}）`;
  return null;
}

function requireCredentials(config) {
  if (!config.wechat.appId || !config.wechat.appSecret) throw new Error("请先配置微信公众号 AppID 和 AppSecret");
}

async function requestJson(config, url, options = {}) {
  let response;
  try {
    response = await withTimeout(config, (signal) => fetch(url, { ...options, signal }));
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("微信公众号接口请求超时");
    throw error;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`微信公众号接口返回 HTTP ${response.status}`);
  const error = apiError(data);
  if (error) throw new Error(error);
  return data;
}

export function publicWechatSettings(config) {
  const mask = (value) => value ? `${String(value).slice(0, 4)}…${String(value).slice(-4)}` : "";
  return {
    configured: Boolean(config.wechat.appId && config.wechat.appSecret),
    appId: mask(config.wechat.appId),
    hasAppSecret: Boolean(config.wechat.appSecret),
    author: config.wechat.author || "",
    sourceUrl: config.wechat.sourceUrl || "",
    thumbMediaId: mask(config.wechat.thumbMediaId),
    hasThumbPath: Boolean(config.wechat.thumbPath),
    thumbPath: config.wechat.thumbPath || "",
    apiBase: config.wechat.apiBase
  };
}

export async function fetchWechatAccessToken(config) {
  requireCredentials(config);
  const query = new URLSearchParams({ grant_type: "client_credential", appid: config.wechat.appId, secret: config.wechat.appSecret });
  const data = await requestJson(config, `${config.wechat.apiBase}/cgi-bin/token?${query}`);
  if (!data.access_token) throw new Error("微信公众号没有返回 access_token");
  return { accessToken: data.access_token, expiresIn: Number(data.expires_in || 7200) };
}

function imageMime(file) {
  const ext = path.extname(file).toLowerCase();
  return ({ ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp" })[ext] || "application/octet-stream";
}

export async function uploadWechatThumb(config, root, thumbPath, accessToken) {
  const relative = String(thumbPath || config.wechat.thumbPath || "").trim();
  if (!relative) throw new Error("请配置缩略图 media_id，或填写项目内缩略图路径");
  const file = path.resolve(root, relative);
  if (file !== root && !file.startsWith(root + path.sep)) throw new Error("缩略图路径必须位于项目目录内");
  const bytes = await fs.readFile(file).catch(() => null);
  if (!bytes) throw new Error("缩略图文件不存在：" + relative);
  const form = new FormData();
  form.append("media", new Blob([bytes], { type: imageMime(file) }), path.basename(file));
  const data = await requestJson(config, `${config.wechat.apiBase}/cgi-bin/material/add_material?access_token=${encodeURIComponent(accessToken)}&type=thumb`, { method: "POST", body: form });
  if (!data.media_id) throw new Error("微信公众号没有返回缩略图 media_id");
  return { mediaId: data.media_id, url: data.url || "" };
}

export async function uploadWechatArticleImage(config, root, imagePath, accessToken) {
  const file = path.resolve(root, imagePath);
  if (!file.startsWith(root + path.sep)) throw new Error("正文图片路径必须位于项目目录内");
  const bytes = await fs.readFile(file).catch(() => null);
  if (!bytes) throw new Error("正文图片不存在：" + imagePath);
  const mimeType = imageMime(file);
  if (!mimeType.startsWith("image/")) throw new Error("不支持的正文图片格式：" + imagePath);
  const form = new FormData();
  form.append("media", new Blob([bytes], { type: mimeType }), path.basename(file));
  const data = await requestJson(config, `${config.wechat.apiBase}/cgi-bin/media/uploadimg?access_token=${encodeURIComponent(accessToken)}`, { method: "POST", body: form });
  if (!data.url) throw new Error("微信公众号没有返回正文图片地址");
  return data.url;
}

export async function addWechatDraft(config, article, options = {}) {
  requireCredentials(config);
  const token = options.accessToken || (await fetchWechatAccessToken(config)).accessToken;
  const thumbMediaId = String(options.thumbMediaId || config.wechat.thumbMediaId || "").trim();
  if (!thumbMediaId) throw new Error("缺少缩略图 media_id；请在设置中填写，或配置项目内缩略图路径");
  const body = {
    articles: [{
      title: String(article.title || "未命名文章").slice(0, 64),
      author: String(options.author ?? config.wechat.author ?? "").slice(0, 8),
      digest: String(options.digest || article.digest || "").slice(0, 120),
      content: String(article.content || ""),
      content_source_url: String(options.sourceUrl ?? config.wechat.sourceUrl ?? "").slice(0, 1024),
      thumb_media_id: thumbMediaId,
      need_open_comment: Number(options.needOpenComment ?? 1),
      only_fans_can_comment: Number(options.onlyFansCanComment ?? 0)
    }]
  };
  const data = await requestJson(config, `${config.wechat.apiBase}/cgi-bin/draft/add?access_token=${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!data.media_id) throw new Error("微信公众号没有返回草稿 media_id");
  return { mediaId: data.media_id, expiresIn: 7200, title: body.articles[0].title };
}

export async function testWechatConnection(config) {
  const token = await fetchWechatAccessToken(config);
  return { ok: true, expiresIn: token.expiresIn, message: "微信公众号凭证有效，已获取 access_token" };
}
