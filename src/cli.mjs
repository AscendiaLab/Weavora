import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.mjs";
import { ensureProjectDirs, dateStamp, writeText } from "./fs.mjs";
import { collectFeeds } from "./feeds.mjs";
import { runHotspotScan } from "./hotspots.mjs";
import { createDraft, createPrompt } from "./articles.mjs";
import { renderDraft } from "./render.mjs";
import { distributeDraft } from "./distribute.mjs";
import { learnStyle } from "./style.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = await loadConfig(root);
const [command, ...args] = process.argv.slice(2);

function usage() {
  console.log([
    "Weavora 内容工作台",
    "",
    "命令：",
    "  init                              创建目录和示例配置",
    "  collect                           采集 RSS/公众号适配器输入",
    "  hotspots                          采集、排序并生成每日 AI 热点简报",
    "  watch                             执行一次热点扫描，适合计划任务",
    "  style                             抓取公开样本并更新工作区风格档案",
    "  draft --title <标题>               创建文章草稿目录",
    "  prompt --title <标题> --folder <目录> 生成 AI 写作提示",
    "  render --folder <目录>             Markdown 转公众号 HTML",
    "  distribute --folder <目录>         生成多平台发布包",
    "",
    "示例：",
    "  npm run hotspots",
    "  npm run draft -- --title \"MCP 究竟解决了什么问题？\"",
    "  npm run render -- --folder \"content/01-草稿/2026-11-16-mcp\""
  ].join("\n"));
}

try {
  if (command === "init") {
    await ensureProjectDirs(root);
    const profilePath = path.join(root, "config", "profile.json");
    if (!(await fs.stat(profilePath).then(() => true).catch(() => false))) {
      await writeText(profilePath, await fs.readFile(path.join(root, "config", "profile.example.json"), "utf8"));
    }
    const assetLibraryPath = path.join(root, "assets", "brand", "asset-library.json");
    if (!(await fs.stat(assetLibraryPath).then(() => true).catch(() => false))) {
      await writeText(assetLibraryPath, await fs.readFile(path.join(root, "assets", "brand", "asset-library.example.json"), "utf8"));
    }
    await writeText(path.join(root, "content", "00-选题", "待评估.md"), "# 待评估选题\n\n每日热点扫描结果会提供候选选题。\n");
    console.log("Weavora 已初始化。请编辑 config/profile.json 和 config/sources.json 完成个性化设置。");
  } else if (command === "collect") {
    const result = await collectFeeds(config);
    const file = path.join(root, "content", "03-素材", "inbox", dateStamp() + ".json");
    const { writeJson } = await import("./fs.mjs");
    await writeJson(file, result);
    console.log("已采集 " + result.items.length + " 条素材：" + file);
    if (result.failures.length) console.log("失败来源：" + result.failures.length);
    if (result.notices?.length) console.log("采集提示：" + result.notices.map((notice) => notice.message).join("；"));
  } else if (command === "hotspots" || command === "watch") {
    const result = await runHotspotScan(config);
    console.log("已生成热点简报：" + result.mdPath);
    console.log("条目：" + result.items.length + "；失败来源：" + result.failures.length);
  } else if (command === "style") {
    const result = await learnStyle(config, { maxPublic: 240, includeAuthor: true });
    console.log("已更新工作区风格档案：" + result.profilePath);
    console.log("样本：" + result.profile.corpus.total + "（作者 " + result.profile.corpus.author + "，公开参考 " + result.profile.corpus.publicReference + "）");
    console.log("正文候选：" + (result.feedReport.fetched || 0) + "；通过质量门槛：" + (result.feedReport.accepted || 0) + "；过滤：" + (result.feedReport.rejected || 0));
    if (result.feedReport.failures?.length) console.log("来源失败：" + result.feedReport.failures.length + "；已使用可用样本继续分析");
  } else if (command === "draft") {
    console.log("已创建草稿：" + await createDraft(root, args));
  } else if (command === "prompt") {
    console.log("已生成提示：" + await createPrompt(root, args));
  } else if (command === "render") {
    console.log("已生成公众号 HTML：" + await renderDraft(root, args));
  } else if (command === "distribute") {
    const result = await distributeDraft(root, args);
    console.log("已生成多平台发布包：" + result.outputDir);
    for (const output of result.outputs) console.log("- " + output.label + "：" + output.path);
  } else {
    usage();
  }
} catch (error) {
  console.error("执行失败：" + error.message);
  process.exitCode = 1;
}



