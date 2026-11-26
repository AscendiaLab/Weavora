import Parser from "rss-parser";
import { collectAgentReach } from "./agentReach.mjs";
import fs from "node:fs/promises";
import path from "node:path";

const parser = new Parser({
  headers: {
    "User-Agent": "Weavora/0.1 (+https://github.com/AscendiaLab/Weavora)",
    Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1"
  }
});

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_ATTEMPTS = 3;
const MAX_FEED_BYTES = 6 * 1024 * 1024;
const DEFAULT_MAX_ITEMS = 50;
const MAX_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function clean(value) {
  return String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function canonicalLink(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|ref$|source$|campaign$)/i.test(key)) url.searchParams.delete(key);
    }
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
    return url.toString();
  } catch {
    return raw.replace(/\s+/g, " ").replace(/\/$/, "").toLowerCase();
  }
}

function titleKey(value) { return clean(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""); }

function cachePath(root, sourceId) {
  const safeId = String(sourceId || "source").replace(/[^a-z0-9_-]+/gi, "-").slice(0, 80) || "source";
  return path.join(root, ".cache", "feeds", safeId + ".json");
}

async function readCache(file) {
  return fs.readFile(file, "utf8").then((value) => JSON.parse(value)).catch(() => null);
}

async function writeCache(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value), "utf8");
}

function mergeItem(existing, incoming) {
  const summary = String(incoming.summary || "").length > String(existing.summary || "").length ? incoming.summary : existing.summary;
  return {
    ...existing,
    ...incoming,
    summary,
    trust: Math.max(Number(existing.trust || 0), Number(incoming.trust || 0)),
    tags: [...new Set([...(existing.tags || []), ...(incoming.tags || [])])],
    sourceNames: [...new Set([...(existing.sourceNames || [existing.sourceName]), ...(incoming.sourceNames || [incoming.sourceName])].filter(Boolean))],
    raw: existing.raw || incoming.raw
  };
}

function isRetryable(error) {
  return /HTTP (408|425|429|500|502|503|504)|timed out|timeout|aborted|network|fetch failed|socket/i.test(String(error?.message || error || ""));
}

async function fetchFeed(source, root) {
  const timeoutMs = Math.max(3000, Number(source.timeoutMs || DEFAULT_TIMEOUT_MS));
  const cacheFile = cachePath(root, source.id);
  const cached = await readCache(cacheFile);
  const cachedAt = cached?.fetchedAt ? Date.parse(cached.fetchedAt) : NaN;
  const cacheAgeMs = Number.isFinite(cachedAt) ? Math.max(0, Date.now() - cachedAt) : null;
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
      const headers = { "User-Agent": source.userAgent || "Weavora/0.1", Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1" };
      if (cached?.etag) headers["If-None-Match"] = cached.etag;
      if (cached?.lastModified) headers["If-Modified-Since"] = cached.lastModified;
      const response = await fetch(source.url, {
        headers,
        signal: controller.signal,
        redirect: "follow"
      });
      if (response.status === 304 && cached?.xml) {
        return { feed: await parser.parseString(cached.xml), attempts: attempt, latencyMs: Date.now() - startedAt, notModified: true, cacheAgeMs: cacheAgeMs || 0, cachedAt: cached.fetchedAt };
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentLength = Number(response.headers.get("content-length") || 0);
      if (contentLength > MAX_FEED_BYTES) throw new Error(`Feed 内容超过 ${Math.round(MAX_FEED_BYTES / 1024 / 1024)} MB 限制`);
      const xml = await response.text();
      if (Buffer.byteLength(xml, "utf8") > MAX_FEED_BYTES) throw new Error(`Feed 内容超过 ${Math.round(MAX_FEED_BYTES / 1024 / 1024)} MB 限制`);
      const metadata = {
        version: 1,
        sourceId: source.id,
        fetchedAt: new Date().toISOString(),
        etag: response.headers.get("etag") || "",
        lastModified: response.headers.get("last-modified") || "",
        xml
      };
      await writeCache(cacheFile, metadata).catch(() => {});
      return { feed: await parser.parseString(xml), attempts: attempt, latencyMs: Date.now() - startedAt, cachedAt: metadata.fetchedAt };
    } catch (error) {
      lastError = error?.name === "AbortError" ? new Error(`请求超时（${timeoutMs}ms）`) : error;
      if (attempt >= MAX_ATTEMPTS || !isRetryable(lastError)) break;
      await sleep(500 * attempt);
    } finally { clearTimeout(timer); }
  }
  if (cached?.xml && Number.isFinite(cacheAgeMs) && cacheAgeMs <= MAX_CACHE_AGE_MS) {
    return {
      feed: await parser.parseString(cached.xml),
      attempts: MAX_ATTEMPTS,
      latencyMs: null,
      fromCache: true,
      stale: true,
      cacheAgeMs,
      cachedAt: cached.fetchedAt,
      error: lastError?.message || "Feed 请求失败"
    };
  }
  throw lastError || new Error("Feed 请求失败");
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

function normalizeFeedItems(source, feed) {
  const items = (feed.items || []).map((item) => {
    const link = item.link || item.guid || "";
    if (!link) return null;
    return {
      sourceId: source.id,
      sourceName: source.name,
      provider: source.provider,
      styleEligible: source.styleEligible !== false,
      trust: source.trust || 3,
      tags: source.tags || [],
      title: clean(item.title),
      link: String(link).trim(),
      canonicalLink: canonicalLink(link),
      summary: clean(item.contentSnippet || item.content || item.summary || item.description),
      publishedAt: item.isoDate || item.pubDate || item.published || item.updated || null,
      collectedAt: new Date().toISOString()
    };
  }).filter((item) => item && item.title);
  const maxItems = Math.max(1, Number(source.maxItems || DEFAULT_MAX_ITEMS));
  return items.sort((a, b) => {
    const aTime = Date.parse(a.publishedAt || "") || 0;
    const bTime = Date.parse(b.publishedAt || "") || 0;
    return bTime - aTime;
  }).slice(0, maxItems);
}

export async function collectFeeds(config) {
  const enabled = config.sourceConfig.sources.filter((source) => source.enabled && source.url && source.provider !== "agent-reach");
  const agentSources = config.sourceConfig.sources.filter((source) => source.provider === "agent-reach");
  const failures = [];
  const notices = [];
  const health = [];
  const feedResults = await mapLimit(enabled, 4, async (source) => {
    try {
      const result = await fetchFeed(source, config.root);
      const items = normalizeFeedItems(source, result.feed);
      const status = result.stale ? "stale" : "ok";
      health.push({ id: source.id, name: source.name, provider: source.provider, status, attempts: result.attempts, count: items.length, latencyMs: result.latencyMs, notModified: Boolean(result.notModified), fromCache: Boolean(result.fromCache), cacheAgeMs: result.cacheAgeMs ?? 0, fetchedAt: result.cachedAt || new Date().toISOString(), error: result.error || "" });
      if (result.stale && result.error) failures.push({ source: source.name, url: source.url, error: `${result.error}；已使用 ${Math.round((result.cacheAgeMs || 0) / 3600000)} 小时前缓存` });
      return items;
    } catch (error) {
      failures.push({ source: source.name, url: source.url, error: error.message });
      health.push({ id: source.id, name: source.name, provider: source.provider, status: "failed", attempts: MAX_ATTEMPTS, count: 0, error: error.message });
      return [];
    }
  });
  const agent = await collectAgentReach(agentSources);
  failures.push(...agent.failures);
  notices.push(...agent.notices);
  health.push(...(agent.health || []));
  const merged = new Map();
  const titleIndex = new Map();
  for (const rawItem of [...feedResults.flat(), ...agent.items]) {
    const item = { ...rawItem, canonicalLink: rawItem.canonicalLink || canonicalLink(rawItem.link) };
    const linkKey = item.canonicalLink || canonicalLink(item.link);
    const key = linkKey || `title:${titleKey(item.title)}`;
    const duplicateKey = titleKey(item.title);
    const existingKey = merged.has(key) ? key : (!linkKey && duplicateKey && titleIndex.get(duplicateKey));
    if (existingKey && merged.has(existingKey)) merged.set(existingKey, mergeItem(merged.get(existingKey), item));
    else {
      merged.set(key, item);
      if (duplicateKey) titleIndex.set(duplicateKey, key);
    }
  }
  return { items: [...merged.values()], failures, notices, health };
}
