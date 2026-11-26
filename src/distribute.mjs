import fs from "node:fs/promises";
import path from "node:path";
import { marked, Renderer } from "marked";
import { renderEditorialWechat, usesEditorialWechat } from "./render.mjs";
import { dateStamp, writeJson, writeText } from "./fs.mjs";

function option(args, name, fallback = "") {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] || fallback : fallback;
}

function stripFrontmatter(markdown) {
  return markdown.replace(/^---\n[\s\S]*?\n---\n/, "");
}

function metadata(markdown, fallbackTitle) {
  const frontmatter = markdown.match(/^---\n([\s\S]*?)\n---\n/);
  const values = {};
  for (const line of (frontmatter?.[1] || "").split("\n")) {
    const match = line.match(/^([\w-]+):\s*(.*)$/);
    if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
  const heading = stripFrontmatter(markdown).match(/^#\s+(.+)$/m)?.[1];
  return { title: values.title || heading || fallbackTitle || "未命名文章", date: values.date || dateStamp() };
}

function plainText(markdown) {
  return stripFrontmatter(markdown)
    .replace(/```[\s\S]*?```/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/[*_>`~-]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function paragraphs(markdown) {
  return stripFrontmatter(markdown)
    .split(/\n\s*\n/)
    .filter((block) => !/^\s*#{1,6}\s+/.test(block))
    .map((block) => plainText(block).trim())
    .filter(Boolean);
}

function sections(markdown) {
  const body = stripFrontmatter(markdown);
  const matches = [...body.matchAll(/^##\s+(.+)$/gm)];
  if (!matches.length) return [{ title: "正文", body: plainText(body) }];
  return matches.map((match, index) => {
    const start = match.index + match[0].length;
    const end = matches[index + 1]?.index ?? body.length;
    return { title: match[1].trim(), body: plainText(body.slice(start, end)).trim() };
  }).filter((section) => section.body);
}

function wechatHtml(markdown) {
  if (usesEditorialWechat(markdown))
    return renderEditorialWechat(markdown).replace(/(<img\b[^>]*\bsrc=")\.?\/?(assets\/)/gi, "$1../$2");

  const renderer = new Renderer();
  renderer.link = ({ href, title, text }) => `<a href="${href}"${title ? ` title="${title}"` : ""}>${text}</a>`;
  renderer.image = ({ href, title, text }) => {
    const source = String(href || "");
    const localSource = /^(?:assets\/|\.\/assets\/)/i.test(source) ? "../" + source.replace(/^\.\//, "") : source;
    return `<img src="${localSource}" alt="${String(text || "").replace(/"/g, "&quot;")}"${title ? ` title="${String(title).replace(/"/g, "&quot;")}"` : ""} style="max-width:100%;height:auto;display:block;margin:18px auto">`;
  };
  const body = marked.parse(stripFrontmatter(markdown), { renderer });
  return `<section style="max-width:677px;margin:0 auto;color:#222;font-size:16px;line-height:1.9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif">\n${body}\n</section>\n`;
}

function makeThread(article, meta) {
  const max = 240;
  const chunks = [];
  for (const paragraph of paragraphs(article)) {
    let rest = paragraph;
    while (rest.length > max) {
      let cut = rest.lastIndexOf("。", max);
      if (cut < 80) cut = rest.lastIndexOf(" ", max);
      if (cut < 80) cut = max;
      chunks.push(rest.slice(0, cut + (rest[cut] === "。" ? 1 : 0)).trim());
      rest = rest.slice(cut + (rest[cut] === "。" ? 1 : 0)).trim();
    }
    if (rest) chunks.push(rest);
  }
  return [meta.title, ...chunks].map((chunk, index, all) => `${index + 1}/${all.length} ${chunk}`).join("\n\n");
}

function makeXiaohongshu(article, meta) {
  const points = sections(article).slice(0, 6).map((section) => `• ${section.title}：${section.body.slice(0, 90)}`);
  return [`# ${meta.title}`, "", "这篇内容解决什么问题？", "", ...points, "", "适合：软件开发者、AI 工具使用者、开源项目关注者。", "", "#软件开发 #人工智能 #开源项目 #技术分享"].join("\n");
}

function makeBilibili(article, meta) {
  const sectionList = sections(article);
  return [
    `# 视频标题：${meta.title}`,
    "",
    "## 开场（0:00—0:20）",
    `大家好，这期我们来聊：${meta.title}。看完之后，你会知道它解决什么问题、怎么验证，以及什么时候值得使用。`,
    "",
    "## 内容提纲",
    ...sectionList.map((section, index) => `${index + 1}. ${section.title}`),
    "",
    "## 讲解稿",
    ...sectionList.map((section) => `### ${section.title}\n${section.body}\n\n画面建议：展示官方链接、代码、终端输出或实验截图。`),
    "## 结尾",
    "如果这期内容对你有帮助，欢迎收藏。文中的原始资料和实验记录会放在文章链接中。"
  ].join("\n");
}

function makeNewsletter(article, meta) {
  return [`---`, `title: ${meta.title}`, `date: ${meta.date}`, `---`, "", `# ${meta.title}`, "", plainText(article), "", "## 本期参考", "请补充 sources.md 中的原始链接。"].join("\n");
}

function makeBlog(article, meta) {
  return [`---`, `title: ${meta.title}`, `date: ${meta.date}`, `tags: [software-development, ai, open-source]`, `draft: false`, `---`, "", stripFrontmatter(article).trim(), ""].join("\n");
}

function makeAtom(meta, article, link) {
  const escape = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const summary = plainText(article).slice(0, 500);
  return `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n  <title>Weavora · Articles</title>\n  <id>${escape(link || "https://example.com/weavora")}</id>\n  <updated>${new Date().toISOString()}</updated>\n  <entry>\n    <title>${escape(meta.title)}</title>\n    <id>${escape(link || meta.title)}</id>\n    <updated>${escape(meta.date)}T00:00:00Z</updated>\n    <summary>${escape(summary)}</summary>\n  </entry>\n</feed>\n`;
}

export async function distributeDraft(root, args) {
  const folder = option(args, "--folder");
  if (!folder) throw new Error("请使用 --folder 指定草稿目录");
  const channelsPath = path.join(root, "config", "channels.json");
  const channelsConfig = JSON.parse(await fs.readFile(channelsPath, "utf8"));
  const requested = option(args, "--channels", "").split(",").map((item) => item.trim()).filter(Boolean);
  const channels = requested.length ? requested : Object.entries(channelsConfig.channels).filter(([, value]) => value.enabled).map(([key]) => key);
  const articlePath = path.join(root, folder, "article.md");
  const article = await fs.readFile(articlePath, "utf8");
  const meta = metadata(article, path.basename(folder));
  const outputDir = path.join(root, folder, "dist");
  await fs.mkdir(outputDir, { recursive: true });
  const existingManifest = await fs.readFile(path.join(outputDir, "manifest.json"), "utf8").then(JSON.parse).catch(() => null);
  const edits = await fs.readFile(path.join(outputDir, "edits.json"), "utf8").then(JSON.parse).catch(() => ({}));
  const previousOutputs = new Map((existingManifest?.outputs || []).map((output) => [output.channel, output]));
  const outputs = [];
  for (const channel of channels) {
    const config = channelsConfig.channels[channel];
    if (!config) throw new Error(`未知分发渠道：${channel}`);
    let content;
    let filename = channel;
    if (channel === "wechat") content = wechatHtml(article);
    else if (channel === "blog") content = makeBlog(article, meta);
    else if (channel === "newsletter") content = makeNewsletter(article, meta);
    else if (channel === "x-thread") content = makeThread(article, meta);
    else if (channel === "bilibili") content = makeBilibili(article, meta);
    else if (channel === "xiaohongshu") content = makeXiaohongshu(article, meta);
    else if (channel === "rss") { filename = "feed"; content = makeAtom(meta, article, ""); }
    else throw new Error(`未实现分发渠道：${channel}`);
    if (edits[channel]?.content) content = String(edits[channel].content);
    const output = path.join(outputDir, filename + config.extension);
    await writeText(output, content);
    const previous = previousOutputs.get(channel) || {};
    outputs.push({
      id: channel,
      channel,
      label: config.label,
      path: path.relative(root, output),
      status: previous.status || "ready_for_review",
      url: previous.url || "",
      publishedAt: previous.publishedAt || "",
      error: previous.error || "",
      manualStep: config.manualStep
    });
  }
  const manifest = { generatedAt: new Date().toISOString(), source: path.relative(root, articlePath), title: meta.title, status: "ready_for_review", outputs };
  const manifestPath = path.join(outputDir, "manifest.json");
  await writeJson(manifestPath, manifest);
  return { outputDir, manifestPath, outputs };
}

