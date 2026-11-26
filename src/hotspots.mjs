import path from "node:path";
import { collectFeeds } from "./feeds.mjs";
import { dateStamp, writeJson, writeText } from "./fs.mjs";

function textFor(item) {
  return [item.title, item.summary, ...(item.tags || [])].join(" ").toLowerCase();
}

function matchesKeyword(haystack, word) {
  const normalized = String(word).toLowerCase();
  if (/^[a-z0-9]+$/.test(normalized)) {
    return new RegExp("(^|[^a-z0-9])" + normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z0-9]|$)", "i").test(haystack);
  }
  return haystack.includes(normalized);
}

function scoreItem(item, keywords, lookbackHours) {
  const now = Date.now();
  const published = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
  const collected = item.collectedAt ? Date.parse(item.collectedAt) : NaN;
  const referenceTime = Number.isFinite(published) ? published : collected;
  const ageHours = Number.isFinite(referenceTime) ? Math.max(0, (now - referenceTime) / 3600000) : lookbackHours * 0.5;
  const freshness = Math.max(0, 5 - Math.min(5, ageHours / Math.max(1, lookbackHours) * 5));
  const haystack = textFor(item);
  let keywordScore = 0;
  const matched = [];
  for (const [group, words] of Object.entries(keywords)) {
    for (const word of words) {
      if (matchesKeyword(haystack, word)) {
        keywordScore += group === "ai" ? 2 : 1;
        matched.push(word);
      }
    }
  }
  const trustScore = Math.min(5, Number(item.trust || 3));
  const score = Number((freshness + keywordScore + trustScore).toFixed(2));
  return { ...item, ageHours: Number(ageHours.toFixed(1)), matched: [...new Set(matched)], score };
}

function withinWindow(item, lookbackHours) {
  if (!item.publishedAt) return true;
  const timestamp = Date.parse(item.publishedAt);
  return !Number.isFinite(timestamp) || Date.now() - timestamp <= lookbackHours * 3600000;
}

async function aiEnrich(items, ai) {
  if (!ai.apiKey || items.length === 0) return items.map((item) => ({ ...item, ai: null }));
  const selected = items.slice(0, ai.aiLimit);
  const payload = selected.map((item, index) => ({
    id: index,
    title: item.title,
    summary: item.summary,
    source: item.sourceName,
    link: item.link,
    matched: item.matched
  }));
  const prompt = [
    "你是内容工作区的编辑。请只基于给出的条目生成 JSON 数组。",
    "每项必须包含 id、summary、impact、angle、confidence。",
    "summary 是不超过80字的事实摘要；impact 说明对软件开发者的影响；angle 给出一个适合公众号的选题角度；confidence 只能是 high、medium 或 low。",
    "不要补充输入中没有的事实，不要编造测试结果。",
    JSON.stringify(payload)
  ].join("\n");
  try {
    const protocols = ai.wireApi === "responses" ? ["responses", "chat_completions"] : ["chat_completions", "responses"];
    let data = null;
    let lastError = null;
    for (const protocol of protocols) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), ai.timeoutMs || 90000);
      let response;
      try {
        response = await fetch(ai.baseUrl + (protocol === "responses" ? "/responses" : "/chat/completions"), {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + ai.apiKey },
          signal: controller.signal,
          body: JSON.stringify(protocol === "responses" ? {
            model: ai.model,
            temperature: 0.2,
            input: [
              { role: "system", content: [{ type: "input_text", text: "你是严谨的中文技术编辑。" }] },
              { role: "user", content: [{ type: "input_text", text: prompt }] }
            ]
          } : {
            model: ai.model,
            temperature: 0.2,
            response_format: { type: "json_object" },
            messages: [{ role: "system", content: "你是严谨的中文技术编辑。" }, { role: "user", content: prompt }]
          })
        });
      } catch (error) {
        if (error?.name === "AbortError") throw new Error("AI 热点整理超时，请稍后重试");
        throw error;
      } finally { clearTimeout(timeout); }
      data = await response.json().catch(() => ({}));
      if (response.ok) break;
      lastError = new Error((data.error?.message || data.message || "AI HTTP " + response.status));
      data = null;
    }
    if (!data) throw lastError || new Error("AI 请求失败");
    const content = data.output_text || data.output?.flatMap((item) => item.content || []).map((item) => item.text || "").filter(Boolean).join("\n") || data.choices?.[0]?.message?.content || "{}";
    const parsed = JSON.parse(content);
    const enrichments = Array.isArray(parsed) ? parsed : (parsed.items || parsed.results || []);
    const byId = new Map(enrichments.map((entry) => [Number(entry.id), entry]));
    return items.map((item, index) => ({ ...item, ai: byId.get(index) || null }));
  } catch (error) {
    return items.map((item) => ({ ...item, ai: { error: error.message } }));
  }
}

function digestMarkdown(items, failures, notices, config) {
  const lines = [
    "# Weavora · 每日技术热点",
    "",
    "> 采集时间：" + new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }),
    "> 时间窗口：最近 " + config.hotspot.lookbackHours + " 小时",
    "",
    "## 热点列表",
    ""
  ];
  if (!items.length) lines.push("当前时间窗口没有抓到新条目。", "");
  for (const [index, item] of items.entries()) {
    lines.push(
      (index + 1) + ". **" + item.title + "**",
      "   - 来源：" + item.sourceName + "；评分：" + item.score + "；匹配：" + (item.matched.join("、") || "无"),
      "   - 链接：" + item.link
    );
    if (item.ai && !item.ai.error) {
      lines.push("   - AI 摘要：" + item.ai.summary, "   - 对开发者的影响：" + item.ai.impact, "   - 可写角度：" + item.ai.angle, "   - 可信度：" + item.ai.confidence);
    } else if (item.ai?.error) {
      lines.push("   - AI 摘要：暂不可用，已保留规则排序结果");
    }
    lines.push("");
  }
  if (failures.length) {
    lines.push("## 采集失败", "", ...failures.map((failure) => "- " + failure.source + "：" + failure.error), "");
  }
  if (notices.length) {
    lines.push("## 采集提示", "", ...notices.map((notice) => "- " + notice.source + "：" + notice.message), "");
  }
  lines.push("## 编辑提示", "", "AI 摘要只用于筛选和提纲，发布前必须打开原始链接核验事实。", "");
  return lines.join("\n");
}

export async function runHotspotScan(config) {
  const collected = await collectFeeds(config);
  const items = collected.items
    .filter((item) => withinWindow(item, config.hotspot.lookbackHours))
    .map((item) => scoreItem(item, config.sourceConfig.keywords, config.hotspot.lookbackHours))
    .sort((a, b) => b.score - a.score || String(b.publishedAt).localeCompare(String(a.publishedAt)))
    .slice(0, config.hotspot.limit);
  const enriched = await aiEnrich(items, config.ai);
  const stamp = dateStamp();
  const jsonPath = path.join(config.root, "content", "05-热点", stamp + ".json");
  const mdPath = path.join(config.root, "content", "05-热点", stamp + ".md");
  await writeJson(jsonPath, { generatedAt: new Date().toISOString(), items: enriched, failures: collected.failures, notices: collected.notices, health: collected.health || [] });
  await writeText(mdPath, digestMarkdown(enriched, collected.failures, collected.notices, config));
  return { jsonPath, mdPath, items: enriched, failures: collected.failures, notices: collected.notices, health: collected.health || [] };
}



