import path from "node:path";
import { dateStamp, slugify, writeText } from "./fs.mjs";

function getOption(args, name, fallback = "") {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] || fallback : fallback;
}

export async function createDraft(root, args) {
  const title = getOption(args, "--title", "未命名文章");
  const slug = getOption(args, "--slug", slugify(title));
  const folder = path.join(root, "content", "01-草稿", dateStamp() + "-" + slug);
  const article = [
    "---",
    "title: " + title,
    "date: " + dateStamp(),
    "status: draft",
    "tags: []",
    "---",
    "",
    "# " + title,
    "",
    ""
  ].join("\n");
  await writeText(path.join(folder, "article.md"), article);
  await writeText(path.join(folder, "brief.md"), [
    "# 选题笔记",
    "",
    "<!-- 写下你为什么现在想写这件事、亲自看到了什么、想回答哪个问题，以及手头有哪些资料。不要先套文章结构。 -->",
    ""
  ].join("\n"));
  await writeText(path.join(folder, "sources.md"), "# 原始资料\n\n- [待补充]()\n");
  await writeText(path.join(folder, "experiment.md"), "# 实验记录\n\n- 环境：\n- 日期：\n- 结果：\n- 限制：\n");
  await writeText(path.join(folder, "workflow.json"), JSON.stringify({
    status: "draft",
    scheduledAt: "",
    publishedAt: "",
    notes: "",
    channels: {},
    updatedAt: new Date().toISOString()
  }, null, 2) + "\n");
  return folder;
}

export async function createPrompt(root, args) {
  const title = getOption(args, "--title", "未命名文章");
  const folder = getOption(args, "--folder", "");
  if (!folder) throw new Error("请使用 --folder 指定草稿目录");
  const prompt = [
    "# Weavora文章写作提示",
    "",
    "文章题目：" + title,
    "",
    "你是Weavora的技术编辑和作者合作者。请基于 article.md、sources.md 和 experiment.md 写出一篇有具体事实和作者判断的成品文章。",
    "从一个真实问题、观察、意外结果或作者此刻真正想说的一句话开始，让结构跟着证据走；不要套固定栏目、不要为了完整凑小标题、不要堆列表、不要写‘本文将’和空泛的行业套话。开头不要播报‘我看到这条’‘先记下现场’‘采集时间是’，直接进入具体事实、冲突或判断。",
    "文章可以有第一人称、口语化转折、轻微情绪和自我修正，但没有实验记录就不能虚构亲自测试；没有证据就明确说不知道。结尾落在具体取舍、限制或下一步，而不是公式化总结。",
    "如果资料只有标题、链接和平台元数据，只用一句话交代证据边界，然后继续讨论最值得追问的问题。不要写‘我没有跑过这个评测’‘下面这些不是……’‘如果作者本人在，欢迎纠正’等审稿备注，也不要把平台分数、评论数或采集时间写成事件本身。",
    "所有版本号和技术结论以原始资料为准；没有实验记录就不要虚构亲自测试；把事实、体验、观点和不确定性自然写清楚。",
    "",
    "写作完成后，再用 Humanizer-zh 检查套话和 AI 腔，但不能删掉事实、条件、归因和不确定性。",
    ""
  ].join("\n");
  const file = path.join(root, folder, "ai-prompt.md");
  await writeText(file, prompt);
  return file;
}



