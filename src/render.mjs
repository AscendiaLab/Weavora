import fs from "node:fs/promises";
import path from "node:path";
import { Marked, marked } from "marked";
import { writeText } from "./fs.mjs";

export function stripFrontmatter(markdown) {
  return markdown.replace(/^---\n[\s\S]*?\n---\n/, "");
}

function decorateWechatBody(body) {
  const styles = [
    [/<h1>/gi, '<h1 style="margin:0 0 26px;color:#07152f;font-size:30px;line-height:1.35;letter-spacing:-.04em;border-bottom:3px solid #3d8ef7;padding-bottom:14px">'],
    [/<h2>/gi, '<h2 style="margin:34px 0 14px;padding:9px 12px;border-left:4px solid #3d8ef7;background:#f2f7fc;color:#102a43;font-size:22px;line-height:1.45">'],
    [/<h3>/gi, '<h3 style="margin:24px 0 10px;color:#0d4e8f;font-size:18px;line-height:1.5">'],
    [/<p>/gi, '<p style="margin:0 0 18px;color:#273746;font-size:16px;line-height:1.95;letter-spacing:.01em">'],
    [/<strong>/gi, '<strong style="color:#0d4e8f;font-weight:700">'],
    [/<em>/gi, '<em style="color:#d26035;font-style:normal">'],
    [/<blockquote>/gi, '<blockquote style="margin:20px 0;padding:13px 16px;border-left:4px solid #3d8ef7;background:#f2f7fc;color:#40566b;font-size:15px;line-height:1.85">'],
    [/<ul>/gi, '<ul style="margin:8px 0 22px;padding:14px 18px 14px 34px;background:#fbf7f0;border:1px solid #eee2d1;border-radius:8px;color:#34495e">'],
    [/<ol>/gi, '<ol style="margin:8px 0 22px;padding:14px 18px 14px 34px;background:#fbf7f0;border:1px solid #eee2d1;border-radius:8px;color:#34495e">'],
    [/<li>/gi, '<li style="margin:7px 0;line-height:1.8">'],
    [/<code>/gi, '<code style="padding:2px 5px;border-radius:4px;background:#eef3f8;color:#0d4e8f;font-size:.9em">'],
    [/<pre>/gi, '<pre style="margin:20px 0;padding:16px;overflow:auto;border-radius:8px;background:#0b1f35;color:#e6f1ff;font-size:13px;line-height:1.7">'],
    [/<hr>/gi, '<hr style="height:1px;margin:30px 0;border:0;background:linear-gradient(90deg,#3d8ef7,#dce8f4,transparent)">'],
    [/<img([^>]*)>/gi, '<img$1 style="display:block;width:100%;height:auto;margin:14px auto 24px;border-radius:8px">']
  ];
  return styles.reduce((html, [pattern, replacement]) => html.replace(pattern, replacement), body);
}

const editorial = {
  page: "max-width:640px;box-sizing:border-box;margin:0 auto;padding:24px 18px 40px;background:#fff;color:#181818;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;font-size:16px;line-height:1.8;overflow-wrap:break-word",
  series: "margin:0 0 18px;color:#79716f;font-size:13px;line-height:1.5",
  title: "margin:0 0 12px;color:#171717;font-size:27px;font-weight:700;line-height:1.4;text-wrap:balance",
  section: "margin:30px 0 14px;border-bottom:2px solid #ef7060;font-size:20px;font-weight:700;line-height:1.5",
  sectionLabel: "display:inline-block;max-width:100%;box-sizing:border-box;padding:3px 9px;background:#b74436;color:#fff;border-radius:3px 3px 0 0",
  body: "margin:0 0 15px;font-size:16px;line-height:1.8;text-align:left",
  figure: "margin:20px 0 0;text-align:center",
  image: "display:block;width:100%;max-width:100%;height:auto;margin:0 auto",
  caption: "margin:6px 0 22px;color:#6d6765;font-size:13px;line-height:1.6;text-align:center",
  sources: "margin:22px 0 10px;color:#302b2a;font-size:15px;font-weight:700;line-height:1.5",
  list: "margin:0;padding-left:20px;color:#625b59;font-size:13px;line-height:1.75",
  link: "color:#a33d31;text-decoration:underline",
  divider: "margin:30px 0 0;border:0;border-top:1px solid #e8e2e0"
};

export function usesEditorialWechat(markdown) {
  const frontmatter = markdown.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] || "";
  return /^wechat-style:[ \t]*editorial[ \t]*\r?$/m.test(frontmatter);
}

export function renderEditorialWechat(markdown, { includeTitle = false } = {}) {
  const body = stripFrontmatter(markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));
  let afterImage = false;
  let beforeStory = true;
  const renderer = new Marked({ gfm: true, breaks: false });
  renderer.use({ renderer: {
    heading({ tokens, depth }) {
      const text = this.parser.parseInline(tokens);
      if (depth === 1 && beforeStory)
        return includeTitle ? `<h1 style="${editorial.title}">${text}</h1>\n` : "";
      beforeStory = false;
      afterImage = false;
      if (depth === 2)
        return `<h2 style="${editorial.section}"><span style="${editorial.sectionLabel}">${text}</span></h2>\n`;
      return `<h${depth} style="${editorial.sources}">${text}</h${depth}>\n`;
    },
    paragraph({ tokens, text }) {
      const image = tokens.length === 1 && tokens[0].type === "image";
      const wasAfterImage = afterImage;
      if (beforeStory && image && /^\.?\/?assets\/(?:generated\/)?cover-/i.test(tokens[0].href))
        return "";
      beforeStory = false;
      afterImage = image;
      const inline = this.parser.parseInline(tokens);
      if (image)
        return `<p style="${editorial.figure}">${inline}</p>\n`;
      if (wasAfterImage && tokens.length === 1 && tokens[0].type === "em")
        return `<p style="${editorial.caption}">${this.parser.parseInline(tokens[0].tokens)}</p>\n`;
      if (text.startsWith("Weavora ·"))
        return `<p style="${editorial.series}">${inline}</p>\n`;
      return `<p style="${editorial.body}">${inline}</p>\n`;
    },
    image(token) {
      return this.constructor.prototype.image.call(this, token).replace(/^<img /, `<img style="${editorial.image}" `);
    },
    link(token) {
      return this.constructor.prototype.link.call(this, token).replace(/^<a /, `<a style="${editorial.link}" `);
    },
    list(token) {
      afterImage = false;
      return this.constructor.prototype.list.call(this, token).replace(/^<(ul|ol)\b/, `<$1 style="${editorial.list}"`);
    },
    hr() {
      afterImage = false;
      return `<hr style="${editorial.divider}">\n`;
    }
  }});
  return `<section style="${editorial.page}">\n${renderer.parse(body)}</section>\n`;
}

export async function renderDraft(root, args) {
  const index = args.indexOf("--folder");
  const folder = index >= 0 ? args[index + 1] : "";
  if (!folder) throw new Error("请使用 --folder 指定草稿目录");
  const articlePath = path.join(root, folder, "article.md");
  const markdown = await fs.readFile(articlePath, "utf8");
  const output = path.join(root, folder, "wechat.html");
  if (usesEditorialWechat(markdown)) {
    await writeText(output, renderEditorialWechat(markdown));
    return output;
  }
  const body = decorateWechatBody(marked.parse(stripFrontmatter(markdown), { gfm: true, breaks: false }));
  const html = [
    "<section style=\"max-width:677px;margin:0 auto;padding:26px 24px 38px;background:#fffdf9;color:#273746;font-size:16px;line-height:1.9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif\">",
    body,
    "</section>"
  ].join("\n");
  await writeText(output, html);
  return output;
}



