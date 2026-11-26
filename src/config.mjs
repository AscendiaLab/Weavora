import fs from "node:fs/promises";
import path from "node:path";
import dotenv from "dotenv";

export async function loadConfig(root) {
  // 项目级设置是工作台的单一来源，避免 Codex/终端残留环境变量覆盖界面保存的配置。
  dotenv.config({ path: path.join(root, ".env"), override: true });
  const raw = await fs.readFile(path.join(root, "config", "sources.json"), "utf8");
  const sourceConfig = JSON.parse(raw);
  const profile = await fs.readFile(path.join(root, "config", "profile.json"), "utf8").then(JSON.parse).catch(() => ({
    brandName: "Weavora",
    authorName: "",
    positioning: "A workspace for researching, creating, and publishing useful content across platforms.",
    audience: "Set the audience for this workspace.",
    tone: "Clear, specific, evidence-aware, and free of exaggerated claims.",
    pillars: ["Research", "Technology", "Open Source", "Practical Guides"],
    forbidden: ["Do not invent test results.", "Do not present vendor claims as verified facts.", "Do not use numbers without a source."],
    defaultCta: "Invite readers to add their own experience or a different view."
  }));
  const style = await fs.readFile(path.join(root, "config", "style-profile.json"), "utf8").then((text) => JSON.parse(text.replace(/^\uFEFF/, ""))).catch(() => null);
  const lookbackHours = Number(process.env.HOTSPOT_LOOKBACK_HOURS || 24);
  const limit = Number(process.env.HOTSPOT_LIMIT || 20);
  const aiLimit = Number(process.env.HOTSPOT_AI_LIMIT || 8);
  return {
    root,
    sourceConfig,
    profile,
    style,
    ai: {
      apiKey: process.env.OPENAI_API_KEY || process.env.SUB2API_API_KEY || "",
      baseUrl: (process.env.OPENAI_BASE_URL || process.env.SUB2API_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
      model: process.env.OPENAI_MODEL || process.env.SUB2API_MODEL || "gpt-4o-mini",
      wireApi: process.env.OPENAI_WIRE_API || process.env.SUB2API_WIRE_API || "chat_completions",
      aiLimit,
      timeoutMs: Math.max(5000, Math.min(180000, Number(process.env.AI_TIMEOUT_MS || 90000)))
    },
    wechat: {
      appId: process.env.WECHAT_APP_ID || "",
      appSecret: process.env.WECHAT_APP_SECRET || "",
      author: process.env.WECHAT_AUTHOR || profile.authorName || "",
      sourceUrl: process.env.WECHAT_SOURCE_URL || "",
      thumbMediaId: process.env.WECHAT_THUMB_MEDIA_ID || "",
      thumbPath: process.env.WECHAT_THUMB_PATH || "",
      apiBase: (process.env.WECHAT_API_BASE || "https://api.weixin.qq.com").replace(/\/$/, ""),
      timeoutMs: Math.max(5000, Math.min(60000, Number(process.env.WECHAT_TIMEOUT_MS || 20000)))
    },
    devto: {
      endpoint: process.env.DEVTO_IMAGE_ENDPOINT || "https://dev.to/ai_image_generations",
      cookie: process.env.DEVTO_SESSION_COOKIE || "",
      csrfToken: process.env.DEVTO_CSRF_TOKEN || "",
      timeoutMs: Math.max(10000, Math.min(120000, Number(process.env.DEVTO_IMAGE_TIMEOUT_MS || 60000)))
    },
    hotspot: { lookbackHours, limit }
  };
}



