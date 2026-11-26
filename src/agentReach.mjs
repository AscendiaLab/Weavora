import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function clean(value) {
  return String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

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

function parsePayload(stdout) {
  const text = String(stdout || "").trim();
  try { return JSON.parse(text); } catch {}
  const start = Math.min(...[text.indexOf("{"), text.indexOf("[")].filter((value) => value >= 0));
  if (!Number.isFinite(start)) throw new Error("Agent Reach 没有返回 JSON");
  try { return JSON.parse(text.slice(start)); } catch { throw new Error("Agent Reach 返回的 JSON 无法解析"); }
}

function toItem(source, item) {
  const link = item.url || item.link || item.target || item.guid || "";
  if (!link) return null;
  return {
    sourceId: source.id,
    sourceName: source.name,
    provider: "agent-reach",
    channel: source.channel,
    trust: source.trust || 4,
    tags: source.tags || [],
    title: clean(item.title || item.name || link),
    link,
    summary: clean(item.text || item.summary || item.description || item.content),
    publishedAt: item.published_at || item.publishedAt || item.created_at || null,
    collectedAt: new Date().toISOString(),
    raw: item
  };
}

async function hasAgentReach() {
  try {
    await execFileAsync("agent-reach", ["version"], { timeout: 15000, maxBuffer: 1024 * 1024 });
    return true;
  } catch (error) {
    return error.code !== "ENOENT";
  }
}

export async function collectAgentReach(sources) {
  const enabled = sources.filter((source) => source.enabled && source.channel && (source.query || source.action === "hot"));
  if (!enabled.length) return { items: [], failures: [], notices: [] };
  if (!(await hasAgentReach())) {
    return {
      items: [],
      failures: [],
      notices: [{ source: "Agent Reach", message: "未检测到 agent-reach，已跳过；运行 scripts/install-agent-reach.ps1 后自动启用。" }],
      health: enabled.map((source) => ({ id: source.id, name: source.name, provider: "agent-reach", channel: source.channel, status: "unavailable", attempts: 0, count: 0, error: "未安装 agent-reach" }))
    };
  }

  const results = await mapLimit(enabled, 3, async (source) => {
    const args = [source.channel, source.action || "search"];
    if (source.query) args.push(source.query);
    if (source.limit) args.push("--limit", String(source.limit));
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const result = await execFileAsync("agent-reach", args, {
          timeout: source.timeoutMs || 60000,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true
        });
        const payload = parsePayload(result.stdout);
        if (!payload.ok) throw new Error(payload.error?.message || "Agent Reach 返回失败");
        const items = [];
        for (const entry of payload.items || []) {
          const item = toItem(source, entry);
          if (item) items.push(item);
        }
        return { source, args, items, attempts: attempt, status: "ok" };
      } catch (error) {
        lastError = error;
        if (attempt === 2 || !/timeout|timed out|network|fetch failed|socket|busy|temporar/i.test(String(error.message || error))) break;
        await sleep(800);
      }
    }
    return { source, args, items: [], attempts: 2, status: "failed", error: lastError?.message || "Agent Reach 执行失败" };
  });
  const items = results.flatMap((result) => result.items || []);
  const failures = results.filter((result) => result.status === "failed").map((result) => ({ source: result.source.name, url: "agent-reach " + result.args.join(" "), error: result.error }));
  const health = results.map((result) => ({ id: result.source.id, name: result.source.name, provider: "agent-reach", channel: result.source.channel, status: result.status, attempts: result.attempts, count: (result.items || []).length, error: result.error || "" }));
  return { items, failures, notices: [], health };
}
