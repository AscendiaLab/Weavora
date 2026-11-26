const DEFAULT_ENDPOINT = "https://dev.to/ai_image_generations";

function timeoutSignal(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return { controller, clear: () => clearTimeout(timer) };
}

export async function generateDevtoImage({ prompt, cookie, csrfToken, endpoint = DEFAULT_ENDPOINT, timeoutMs = 60000 }) {
  const cleanPrompt = String(prompt || "").trim();
  if (!cleanPrompt) throw new Error("图片描述不能为空");
  if (!String(cookie || "").trim()) throw new Error("未配置 DEVTO_SESSION_COOKIE，请先粘贴 dev.to 会话 Cookie");
  if (!String(csrfToken || "").trim()) throw new Error("未配置 DEVTO_CSRF_TOKEN，请从 dev.to 页面获取 CSRF Token");

  const signal = timeoutSignal(timeoutMs);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-CSRF-Token": String(csrfToken).trim(),
        Cookie: String(cookie).trim(),
        Origin: "https://dev.to",
        Referer: "https://dev.to/new",
        "User-Agent": "Weavora-Media-Workbench/0.1"
      },
      body: JSON.stringify({ prompt: cleanPrompt }),
      signal: signal.controller.signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = typeof data.error === "string" ? data.error : `dev.to 图片接口返回 HTTP ${response.status}`;
      throw new Error(message);
    }
    if (data.error) throw new Error(String(data.error));
    if (!data.url) throw new Error("dev.to 没有返回图片地址");
    return { url: new URL(String(data.url), "https://dev.to").toString(), provider: "dev.to" };
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("dev.to 图片生成超时，请稍后重试");
    throw error;
  } finally {
    signal.clear();
  }
}

export function publicDevtoImageSettings(config) {
  const devto = config.devto || {};
  return {
    configured: Boolean(devto.cookie && devto.csrfToken),
    endpoint: devto.endpoint || DEFAULT_ENDPOINT
  };
}
