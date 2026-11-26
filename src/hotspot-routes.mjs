import path from "node:path";
import { loadConfig } from "./config.mjs";
import { runHotspotScan } from "./hotspots.mjs";

export function createHotspotRoutes({ root, json, allHotspots, latestFile, readJson, writeJson, summarizeHotspots, recordActivity }) {
  let scanPromise = null;
  return async function hotspotRoutes(request, response, url) {
    if (url.pathname === "/api/hotspots" && request.method === "GET") {
      const reports = await allHotspots();
      const query = (url.searchParams.get("q") || "").trim().toLowerCase();
      const items = reports.flatMap((report) => (report.items || []).map((item) => ({ ...item, report: report.file })));
      json(response, 200, { reports, items: query ? items.filter((item) => `${item.title} ${item.sourceName} ${(item.matched || []).join(" ")}`.toLowerCase().includes(query)) : items });
      return true;
    }
    if (url.pathname === "/api/hotspots/summarize" && request.method === "POST") {
      const latestName = await latestFile("content/05-热点", ".json");
      const latestPath = latestName ? path.join(root, "content", "05-热点", latestName) : null;
      const latest = latestPath ? await readJson(latestPath, { items: [] }) : { items: [] };
      const digest = await summarizeHotspots(await loadConfig(root), latest.items || []);
      const digestFile = path.join(root, "content", "05-热点", "digests", new Date().toISOString().slice(0, 10) + ".json");
      await writeJson(digestFile, { ...digest, generatedAt: new Date().toISOString(), sourceReport: latestName, count: (latest.items || []).length });
      await recordActivity("digest", "生成今日技术热点简报", { mode: digest.mode, count: (latest.items || []).length });
      json(response, 200, { ok: true, digest, generatedAt: new Date().toISOString() });
      return true;
    }
    if (url.pathname === "/api/hotspots/scan" && request.method === "POST") {
      if (!scanPromise) scanPromise = (async () => runHotspotScan(await loadConfig(root)))().finally(() => { scanPromise = null; });
      const result = await scanPromise;
      await recordActivity("scan", `刷新来源，发现 ${result.items.length} 条热点`, { count: result.items.length, failures: result.failures.length });
      json(response, 200, { ok: true, path: path.relative(root, result.mdPath), count: result.items.length, failures: result.failures.length });
      return true;
    }
    return false;
  };
}
