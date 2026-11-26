import fs from "node:fs/promises";
import path from "node:path";
import { collectFeeds } from "./feeds.mjs";

const DEFAULT_PROFILE = {
  version: 2,
  name: "Workspace editorial profile",
  generatedAt: "",
  corpus: { total: 0, author: 0, publicReference: 0, sources: 0, characters: 0 },
  metrics: {
    sentenceChars: 34,
    paragraphChars: 92,
    paragraphsPerArticle: 18,
    headingRate: 0.12,
    listRate: 0.08,
    questionRate: 0.08,
    firstPersonRate: 0.12,
    contrastRate: 0.16,
    exampleRate: 0.12,
    codeRate: 0.04,
    humorRate: 0.06,
    sceneRate: 0.14,
    oralRate: 0.1,
    storyTurnRate: 0.14,
    concreteDetailRate: 0.16,
    openingDirectness: 0.9,
    shortSentenceRate: 0.18,
    longSentenceRate: 0.16,
    shortParagraphRate: 0.28,
    longParagraphRate: 0.18
  },
  vocabulary: {
    preferred: ["具体", "实际", "先看", "问题在于", "我更关心", "换句话说", "这意味着"],
    transitions: ["但", "不过", "所以", "也就是说", "真正值得看的是"],
    avoid: ["本文将", "一文看懂", "全面解析", "在当今", "综上所述", "值得注意的是", "首先、其次、最后"]
  },
  qualityGates: {
    maxHeadings: 4,
    maxListItems: 8,
    minConcreteDetails: 2,
    banProcessNarration: true,
    banEditorialDisclaimers: true,
    maxHumorNodes: 4
  },
  voice: {
    tone: ["具体", "克制", "口语", "带一点自嘲"],
    humor: ["幽默来自真实现场、误判、反差和自我调侃，不凭空编段子。", "每篇保留 2—4 个轻微幽默节点，不能每段都抖机灵。", "笑点服务于技术判断，不能抢走事实和结论。"],
    story: ["场景 → 问题 → 误判 → 结果/反转 → 取舍", "把日志、版本、时间、操作和失败条件写进叙述。"]
  },
  channel: {
    name: "微信公众号",
    rules: ["优先手机阅读：自然段短而有变化，连续长段要拆开。", "加粗、引用和图片只服务于理解，不把正文排成卡片墙。", "正文以连续叙述为主，小标题和列表只在换话题或执行步骤时出现。", "结尾停在一个具体判断、限制或下一步，不强行加关注和转发口号。"]
  },
  antiAi: {
    banned: ["本文将", "一文看懂", "全面解析", "在当今快速发展的时代", "随着……不断发展", "综上所述", "值得注意的是", "总的来说"],
    checks: ["避免每段同长度", "避免连续使用同一个转折词", "避免把资料标题改写成结论", "避免为了完整而补标准总结"]
  },
  rules: [
    "开头直接进入具体观察、数字、场景或冲突，不先播报采集过程。",
    "让事实、解释和判断交替出现，避免整篇文章变成资料摘要。",
    "保留第一人称，但只写真实经历、真实操作和能追溯的判断。",
    "小标题由话题变化决定，通常不超过四个；列表只用于比较和执行步骤。",
    "段落长短要有变化，结尾停在取舍、限制或下一步，不补公式化总结。"
  ],
  prompt: "写成一个真实开发者在看过材料、做过取舍之后留下的记录：开头直接进入观察，段落有长短变化，事实边界自然写进句子，保留具体判断、现场细节和克制的幽默。幽默来自误判、反差或自嘲，不用来填充段落。"
};

const FIRST_PERSON = /(?:^|[，。！？；\s])(我|我们|我的|自己|手上|实际使用|亲自)/g;
const CONTRAST = /(但|不过|然而|其实|反而|问题在于|真正|换句话说|也就是说|所以)/g;
const EXAMPLE = /(例如|比如|假设|举个例子|以.+为例|场景|代码|命令|日志|测试)/g;
const HUMOR = /(我当时(?:就)?懵了|差点(?:原地)?重写|差点翻车|傻眼|懵了|翻车|踩坑|吃灰|打脸|尴尬|破防|救命|好家伙|一脸问号|本来以为|没想到|后来才发现|结果|居然|离谱)/g;
const SCENE = /(?:\b\d{1,2}:\d{2}\b|\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b|error\s*\w+|exception|日志|堆栈|版本|命令行|终端|部署|回滚|超时|重启|请求|数据库|生产环境|测试环境|凌晨|半夜|上线)/giu;
const ORAL = /(其实|说白了|不过|倒是|问题是|好在|于是|没办法|我发现|我一开始|后来|当时|确实|反而|偏偏|总之)/g;
const STORY_TURN = /(本来以为|没想到|结果|直到|后来才发现|反而|偏偏|原以为|谁知道|最后才)/g;
const CONCRETE_DETAIL = /(?:\b\d+(?:\.\d+)?\s*(?:ms|s|秒|分钟|小时|天|条|次|个|台|MB|GB|%|元)\b|版本\s*[vV]?\d|HTTP\s*\d{3}|错误码|日志|命令|配置|接口|数据库|队列|容器|端口)/giu;
const AI_PHRASES = ["本文将", "本文旨在", "一文看懂", "全面解析", "在当今", "随着人工智能不断发展", "综上所述", "值得注意的是", "值得一提的是", "不难发现", "从整体来看", "总而言之", "核心在于", "首先，", "其次，", "最后，", "总的来说"];
const EDITORIAL_MARKERS = /(?:编辑说明|阅读约定|仅供参考|待核验|以下内容本次资料中|本文严格区分|本次实验记录)/g;
const NOISE_LINES = /^(?:subscribe|sign in|log in|menu|search|share|read more|advertisement|advertising|cookie|accept cookies|privacy policy|terms of service|skip to content|all rights reserved|©\s*\d{4})$/i;
const ENGLISH_STOP = new Set(["about", "after", "again", "also", "are", "been", "being", "between", "both", "could", "does", "doing", "down", "each", "from", "further", "have", "having", "here", "how", "into", "more", "most", "other", "our", "over", "same", "some", "such", "than", "that", "their", "there", "these", "they", "this", "those", "through", "under", "very", "was", "were", "what", "when", "where", "which", "while", "who", "why", "will", "with", "would", "you", "your", "the", "and", "for", "not", "but", "can", "its", "it's", "new", "one", "two", "use", "used", "using", "way", "get", "got", "make", "made", "like", "just", "out", "see", "say", "said", "now", "only", "too", "all", "any", "has", "had", "www", "http", "https", "com", "org", "net"]);
const TECHNICAL_ENGLISH = /^(?:ai|api|agent|agents|coding|code|codex|github|docker|redis|rabbitmq|dotnet|aspnet|csharp|llm|mcp|sdk|cli|runtime|model|models|openai|anthropic|linux|windows|kubernetes|eval|harness|token|tokens|prompt|prompts|inference|deploy|deployment|test|tests|testing|patch|repo|repository|framework|package|packages|plugin|plugins|database|server|client|frontend|backend)$/i;
const HUMOR_MARKERS = ["我当时就懵了", "差点原地重写", "差点翻车", "傻眼", "懵了", "翻车", "踩坑", "吃灰", "打脸", "尴尬", "破防", "救命", "好家伙", "一脸问号", "本来以为", "没想到", "后来才发现", "结果", "居然", "离谱"];

function cleanText(value) {
  return String(value || "")
    .replace(/^---\s*\n[\s\S]*?\n---\s*/m, "")
    .replace(/```[\s\S]*?```/g, "代码片段")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:amp|lt|gt|quot|#39);/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitSentences(text) {
  const parts = String(text || "").split(/[。！？!?；;]+/).map((item) => item.trim()).filter((item) => item.length >= 4 && item.length <= 240);
  return parts.length ? parts : String(text || "").split(/[。！？!?；;]+/).map((item) => item.trim()).filter((item) => item.length >= 2 && item.length <= 360);
}

function splitParagraphs(value) {
  return String(value || "")
    .replace(/\r/g, "")
    .split(/\n\s*\n/)
    .map((item) => cleanText(item))
    .filter((item) => item.length >= 10 && item.length <= 1200 && !NOISE_LINES.test(item));
}

function count(value, regex) {
  return String(value || "").match(regex)?.length || 0;
}

function topWords(text, limit = 24) {
  const words = String(text || "").toLowerCase().match(/[\p{Script=Han}]{2,6}|[a-z][a-z0-9+#.-]{2,}/giu) || [];
  const stop = new Set(["这个", "那个", "可以", "已经", "如果", "因为", "所以", "一个", "我们", "他们", "文章", "内容", "事实", "观点", "待核验", "实践", "编辑说明", "阅读约定", "封面", "的时间", "两位", "条评论", "的标题"]);
  const counts = new Map();
  for (const word of words) {
    if (stop.has(word) || ENGLISH_STOP.has(word) || /^\d/.test(word) || /https?|www|\.com|\.org|\.net/.test(word)) continue;
    if (/^[a-z]/i.test(word) && word.length < 3) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([word, value]) => ({ word, count: value }));
}

function matchedHumorMarkers(text) {
  const found = HUMOR_MARKERS.filter((marker) => text.includes(marker));
  return found.filter((marker) => !found.some((other) => other !== marker && other.length > marker.length && other.includes(marker)));
}

export function analyzeStyleSample(value, meta = {}) {
  const raw = String(value || "");
  const text = cleanText(raw);
  const vocabText = raw.replace(/^---\s*\n[\s\S]*?\n---\s*/m, "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/^#{1,6}\s+.*$/gm, "").replace(/^title:\s*.*$/gim, "");
  const paragraphs = splitParagraphs(raw);
  const sentences = splitSentences(text);
  const headings = raw.match(/^#{2,6}\s+\S+/gm) || [];
  const lists = raw.match(/^\s*[-*+]\s+\S+/gm) || [];
  const characters = text.replace(/\s/g, "").length;
  const firstParagraph = paragraphs[0] || "";
  return {
    id: meta.id || "",
    title: meta.title || "",
    kind: meta.kind || "public-reference",
    source: meta.source || "",
    characters,
    paragraphs: paragraphs.length,
    sentences: sentences.length,
    sentenceChars: sentences.length ? Math.min(240, Math.max(4, Math.round(sentences.reduce((sum, item) => sum + item.length, 0) / sentences.length))) : 0,
    paragraphChars: paragraphs.length ? Math.min(1200, Math.max(10, Math.round(paragraphs.reduce((sum, item) => sum + item.length, 0) / paragraphs.length))) : 0,
    headingRate: characters ? headings.length / Math.max(1, paragraphs.length) : 0,
    listRate: characters ? lists.length / Math.max(1, paragraphs.length) : 0,
    questionRate: sentences.length ? count(text, /[？?]/g) / sentences.length : 0,
    firstPersonRate: characters ? count(text, FIRST_PERSON) / Math.max(1, sentences.length) : 0,
    contrastRate: sentences.length ? count(text, CONTRAST) / sentences.length : 0,
    exampleRate: sentences.length ? count(text, EXAMPLE) / sentences.length : 0,
    codeRate: characters ? (raw.match(/```|`[^`]+`/g)?.length || 0) / Math.max(1, paragraphs.length) : 0,
    humorRate: sentences.length ? Math.min(1, count(text, HUMOR) / sentences.length) : 0,
    sceneRate: sentences.length ? Math.min(1, count(text, SCENE) / sentences.length) : 0,
    oralRate: sentences.length ? Math.min(1, count(text, ORAL) / sentences.length) : 0,
    storyTurnRate: sentences.length ? Math.min(1, count(text, STORY_TURN) / sentences.length) : 0,
    concreteDetailRate: sentences.length ? Math.min(1, count(text, CONCRETE_DETAIL) / sentences.length) : 0,
    humorMarkers: matchedHumorMarkers(text),
    aiPhraseRate: characters ? Math.min(1, AI_PHRASES.reduce((sum, phrase) => sum + (text.includes(phrase) ? 1 : 0), 0) / Math.max(1, paragraphs.length)) : 0,
    editorialMarkerRate: characters ? Math.min(1, count(text, EDITORIAL_MARKERS) / Math.max(1, paragraphs.length)) : 0,
    shortSentenceRate: sentences.length ? sentences.filter((item) => item.length <= 18).length / sentences.length : 0,
    longSentenceRate: sentences.length ? sentences.filter((item) => item.length >= 100).length / sentences.length : 0,
    shortParagraphRate: paragraphs.length ? paragraphs.filter((item) => item.length <= 45).length / paragraphs.length : 0,
    longParagraphRate: paragraphs.length ? paragraphs.filter((item) => item.length >= 220).length / paragraphs.length : 0,
    openingDirectness: firstParagraph && !/^(今天|在当今|随着|本文|大家好|先说|首先|最近我看到)/.test(firstParagraph) ? 1 : 0,
    firstParagraph: firstParagraph.slice(0, 280),
    words: topWords(vocabText)
  };
}

function average(samples, key, fallback) {
  const valid = samples.map((sample) => Number(sample[key])).filter((value) => Number.isFinite(value) && value > 0);
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : fallback;
}

function weightedAverage(samples, key, fallback) {
  const values = samples.filter((sample) => Number.isFinite(Number(sample[key])));
  if (!values.length) return fallback;
  const total = values.reduce((sum, sample) => sum + (sample.kind === "author" ? 3 : 1), 0);
  return values.reduce((sum, sample) => sum + Number(sample[key]) * (sample.kind === "author" ? 3 : 1), 0) / total;
}

function qualityWeightedAverage(samples, key, fallback) {
  const values = samples.filter((sample) => Number.isFinite(Number(sample[key])));
  if (!values.length) return fallback;
  const total = values.reduce((sum, sample) => sum + (sample.kind === "author" ? 3 : Math.max(0.6, Math.min(2.4, Number(sample.qualityScore || 60) / 50))), 0);
  return values.reduce((sum, sample) => {
    const weight = sample.kind === "author" ? 3 : Math.max(0.6, Math.min(2.4, Number(sample.qualityScore || 60) / 50));
    return sum + Number(sample[key]) * weight;
  }, 0) / total;
}

function mergeWords(samples) {
  const counts = new Map();
  for (const sample of samples) for (const item of sample.words || []) counts.set(item.word, (counts.get(item.word) || 0) + item.count * (sample.kind === "author" ? 3 : 1));
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([word, count]) => ({ word, count: Math.round(count) }));
}

function wordsFor(samples, limit = 30) {
  const counts = new Map();
  for (const sample of samples) for (const item of sample.words || []) counts.set(item.word, (counts.get(item.word) || 0) + item.count);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([word, count]) => ({ word, count: Math.round(count) }));
}

function markerCounts(samples) {
  return HUMOR_MARKERS.map((marker) => ({ marker, count: samples.reduce((sum, sample) => sum + ((sample.humorMarkers || []).includes(marker) ? 1 : 0), 0) })).filter((item) => item.count > 0).sort((a, b) => b.count - a.count);
}

export function buildStyleProfile(samples, options = {}) {
  const list = Array.isArray(samples) ? samples.filter((sample) => Number(sample.characters || 0) >= 80) : [];
  const author = list.filter((sample) => sample.kind === "author");
  const publicReference = list.filter((sample) => sample.kind !== "author");
  const authorVoice = author.filter((sample) => Number(sample.editorialMarkerRate || 0) < 0.18 && Number(sample.aiPhraseRate || 0) < 0.25 && Number(sample.paragraphs || 0) >= 2);
  const voiceSamples = authorVoice.length >= 2 ? authorVoice : author;
  const shapeAverage = (key, fallback) => {
    const own = qualityWeightedAverage(voiceSamples, key, 0);
    const reference = qualityWeightedAverage(publicReference, key, 0);
    if (own && reference) return own * 0.7 + reference * 0.3;
    return own || reference || fallback;
  };
  const metrics = {
    sentenceChars: Math.round(shapeAverage("sentenceChars", DEFAULT_PROFILE.metrics.sentenceChars)),
    paragraphChars: Math.round(shapeAverage("paragraphChars", DEFAULT_PROFILE.metrics.paragraphChars)),
    paragraphsPerArticle: Math.round(average(voiceSamples.length ? voiceSamples : list, "paragraphs", DEFAULT_PROFILE.metrics.paragraphsPerArticle)),
    headingRate: Number(shapeAverage("headingRate", DEFAULT_PROFILE.metrics.headingRate).toFixed(3)),
    listRate: Number(shapeAverage("listRate", DEFAULT_PROFILE.metrics.listRate).toFixed(3)),
    questionRate: Number(shapeAverage("questionRate", DEFAULT_PROFILE.metrics.questionRate).toFixed(3)),
    firstPersonRate: Number(shapeAverage("firstPersonRate", DEFAULT_PROFILE.metrics.firstPersonRate).toFixed(3)),
    contrastRate: Number(shapeAverage("contrastRate", DEFAULT_PROFILE.metrics.contrastRate).toFixed(3)),
    exampleRate: Number(shapeAverage("exampleRate", DEFAULT_PROFILE.metrics.exampleRate).toFixed(3)),
    codeRate: Number(shapeAverage("codeRate", DEFAULT_PROFILE.metrics.codeRate).toFixed(3)),
    humorRate: Number(shapeAverage("humorRate", DEFAULT_PROFILE.metrics.humorRate).toFixed(3)),
    sceneRate: Number(shapeAverage("sceneRate", DEFAULT_PROFILE.metrics.sceneRate).toFixed(3)),
    oralRate: Number(shapeAverage("oralRate", DEFAULT_PROFILE.metrics.oralRate).toFixed(3)),
    storyTurnRate: Number(shapeAverage("storyTurnRate", DEFAULT_PROFILE.metrics.storyTurnRate).toFixed(3)),
    concreteDetailRate: Number(shapeAverage("concreteDetailRate", DEFAULT_PROFILE.metrics.concreteDetailRate).toFixed(3)),
    openingDirectness: Number(shapeAverage("openingDirectness", DEFAULT_PROFILE.metrics.openingDirectness).toFixed(3)),
    shortSentenceRate: Number(shapeAverage("shortSentenceRate", DEFAULT_PROFILE.metrics.shortSentenceRate).toFixed(3)),
    longSentenceRate: Number(shapeAverage("longSentenceRate", DEFAULT_PROFILE.metrics.longSentenceRate).toFixed(3)),
    shortParagraphRate: Number(shapeAverage("shortParagraphRate", DEFAULT_PROFILE.metrics.shortParagraphRate).toFixed(3)),
    longParagraphRate: Number(shapeAverage("longParagraphRate", DEFAULT_PROFILE.metrics.longParagraphRate).toFixed(3))
  };
  const rules = [
    metrics.openingDirectness >= 0.65 ? "开头从具体观察、数字、场景或冲突进入，不从采集过程和行业背景开始。" : "开头先把读者带到一个具体场景，再补充必要背景。",
    metrics.firstPersonRate >= 0.1 ? "可以使用第一人称，但只写真实操作、真实取舍和能追溯的体验。" : "第一人称只在确有实践证据时出现，不把资料转述写成亲身经历。",
    metrics.contrastRate >= 0.12 ? "多用‘但、不过、其实、真正’推进判断，让文章保留转折和自我修正。" : "让事实和判断自然衔接，避免连续口号式结论。",
    metrics.paragraphChars < 120 ? "段落保持短而有变化，一段只推进一个具体意思。" : "保留长短段落变化，避免把每段写成同样长度。",
    metrics.headingRate < 0.3 ? "小标题只在话题真正切换时出现，通常控制在四个以内。" : "小标题要删掉重复的栏目名，保留能说明问题的标题。",
    metrics.listRate < 0.2 ? "列表只用于比较、步骤和清单，正文以自然段为主。" : "把可以连贯叙述的列表改回自然段，保留真正有用的比较表。",
    "证据边界写进句子里，不使用审稿备注、过程播报和反复的事实标签。",
    "结尾落在一个具体取舍、限制、下一步或仍未解决的问题上。",
    metrics.sceneRate >= 0.1 ? "把版本、日志、时间、命令、错误或部署环境写进叙述，让读者看到事情发生在哪里。" : "至少补一个能核验的现场细节，避免只谈抽象观点。",
    metrics.humorRate >= 0.04 ? "幽默来自误判、反差和自嘲；每篇控制在两到四个节点，不连续抖机灵。" : "可以保留轻微自嘲，但不能为了搞笑虚构经历或段子。",
    metrics.storyTurnRate >= 0.1 ? "保留一次‘本来以为—结果—后来才发现’式的判断变化，让故事有推进。" : "让文章至少出现一次判断变化或反例，不要一路平铺直叙。"
  ];
  const texture = {
    shortSentenceRate: metrics.shortSentenceRate,
    longSentenceRate: metrics.longSentenceRate,
    shortParagraphRate: metrics.shortParagraphRate,
    longParagraphRate: metrics.longParagraphRate,
    recommendedOpeningModes: ["现场细节", "反常结果", "一个具体问题", "数字或版本变化"],
    recommendedClosingModes: ["留下限制", "给出取舍", "提出下一步验证", "停在一个仍未解决的问题"]
  };
  const authorTopWords = wordsFor(voiceSamples, 30);
  const referenceTopWords = wordsFor(publicReference, 30);
  const preferredWords = authorTopWords.filter((item) => {
    const word = String(item.word || "");
    return (/^[\p{Script=Han}]{2,4}$/u.test(word) && item.count >= 2) || (TECHNICAL_ENGLISH.test(word) && item.count >= 2);
  }).map((item) => item.word);
  const preferred = [...new Set([...preferredWords, ...DEFAULT_PROFILE.vocabulary.preferred])].slice(0, 32);
  const profile = {
    ...DEFAULT_PROFILE,
    ...options,
    generatedAt: new Date().toISOString(),
    corpus: { total: list.length, author: author.length, authorVoice: voiceSamples.length, publicReference: publicReference.length, sources: new Set(list.map((sample) => sample.source).filter(Boolean)).size, characters: list.reduce((sum, sample) => sum + Number(sample.characters || 0), 0) },
    metrics,
    vocabulary: { preferred, transitions: DEFAULT_PROFILE.vocabulary.transitions, avoid: DEFAULT_PROFILE.vocabulary.avoid },
    authorTopWords,
    referenceTopWords,
    topWords: mergeWords(list),
    qualityGates: { ...DEFAULT_PROFILE.qualityGates },
    voice: {
      ...DEFAULT_PROFILE.voice,
      metrics: {
        humorRate: metrics.humorRate,
        sceneRate: metrics.sceneRate,
        oralRate: metrics.oralRate,
        storyTurnRate: metrics.storyTurnRate,
        concreteDetailRate: metrics.concreteDetailRate
      },
      humorMarkers: markerCounts(list)
    },
    channel: { ...DEFAULT_PROFILE.channel },
    antiAi: { ...DEFAULT_PROFILE.antiAi },
    texture,
    rules,
    prompt: `Weavora的写作应有开发者现场感：${rules.slice(0, 5).join(" ")} 不复制任何参考文章的句子和结构。`
  };
  return profile;
}

function htmlToText(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<(?:nav|header|footer|aside|form|dialog)[^>]*>[\s\S]*?<\/(?:nav|header|footer|aside|form|dialog)>/gi, "\n\n")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(?:p|h[1-6]|li|blockquote|pre|section|div|article)\s*>/gi, "\n\n")
    .replace(/<(?:p|h[1-6]|li|blockquote|pre|section|div|article)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;|&#39;|&#x27;/gi, "\"")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchPageText(url, timeoutMs = 12000) {
  if (!/^https?:\/\//i.test(String(url || ""))) return "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: "follow", headers: { "User-Agent": "Weavora-Style-Lab/1.0", Accept: "text/html,application/xhtml+xml" } });
    if (!response.ok) return "";
    const type = String(response.headers.get("content-type") || "");
    if (!/html|xhtml/i.test(type)) return "";
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > 2 * 1024 * 1024) return "";
    const main = text.match(/<article\b[^>]*>[\s\S]*?<\/article>/i)?.[0] || text.match(/<main\b[^>]*>[\s\S]*?<\/main>/i)?.[0] || text;
    const cleaned = htmlToText(main)
      .split(/\n+/)
      .map((line) => line.trim())
      .filter((line) => line.length >= 12 && !NOISE_LINES.test(line))
      .join("\n\n");
    return cleaned.slice(0, 12000);
  } catch {
    return "";
  } finally { clearTimeout(timer); }
}

async function walkFiles(directory, suffix, result = []) {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await walkFiles(file, suffix, result);
    else if (entry.isFile() && entry.name.endsWith(suffix)) result.push(file);
  }
  return result;
}

async function authorSamples(root) {
  const files = await walkFiles(path.join(root, "content"), "article.md");
  const samples = [];
  for (const file of files) {
    const text = await fs.readFile(file, "utf8").catch(() => "");
    if (text.replace(/\s/g, "").length < 120) continue;
    samples.push({ text, kind: "author", source: path.relative(root, file).replaceAll(path.sep, "/"), title: text.match(/^title:\s*(.+)$/m)?.[1] || path.basename(path.dirname(file)), id: path.relative(root, file) });
  }
  return samples;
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

function qualityScore(sample) {
  const text = String(sample.text || "");
  const characters = text.replace(/\s/g, "").length;
  const paragraphs = splitParagraphs(text).length;
  const technicalHits = ["API", "SDK", "GitHub", "AI", "Agent", "数据库", "部署", "架构", "代码", "测试", ".NET", "Docker", "开源"].filter((word) => text.toLowerCase().includes(word.toLowerCase())).length;
  const trust = Math.max(0, Math.min(5, Number(sample.trust || 0)));
  let score = trust * 9;
  if (characters >= 600) score += 16;
  if (characters >= 1600) score += 12;
  if (characters >= 4000) score += 8;
  if (paragraphs >= 5) score += 12;
  if (paragraphs >= 10) score += 8;
  score += Math.min(18, technicalHits * 3);
  if (sample.fullText) score += 12;
  if (sample.kind === "author") score += 30;
  if (AI_PHRASES.some((phrase) => text.includes(phrase))) score -= 10;
  if (/subscribe|sign in|cookie|advertisement|条评论|阅读原文/i.test(text)) score -= 15;
  return Math.max(0, Math.min(100, score));
}

function dedupeSamples(samples) {
  const seen = new Set();
  const titleSeen = new Set();
  return samples.filter((sample) => {
    const text = cleanText(sample.text).slice(0, 800).toLowerCase().replace(/\W/g, "");
    const textKey = text.length >= 120 ? text : "";
    const titleKey = String(sample.title || "").toLowerCase().replace(/\W/g, "");
    if (String(sample.title || "").replace(/[\s\p{P}\p{S}]+/gu, "").length < 4) return false;
    if (sample.id && seen.has(sample.id)) return false;
    if (textKey && seen.has(textKey)) return false;
    if (titleKey && titleSeen.has(titleKey)) return false;
    if (sample.id) seen.add(sample.id);
    if (textKey) seen.add(textKey);
    if (titleKey) titleSeen.add(titleKey);
    return true;
  });
}

export async function collectStyleCorpus(config, options = {}) {
  const maxPublic = Math.max(20, Math.min(300, Number(options.maxPublic || 240)));
  const feedResult = await collectFeeds(config);
  const publicItems = feedResult.items
    .filter((item) => item.link && item.styleEligible !== false && item.provider !== "agent-reach")
    .sort((a, b) => Number(b.trust || 0) - Number(a.trust || 0))
    .slice(0, maxPublic);
  const fetched = await mapLimit(publicItems, 5, async (item) => {
    const page = await fetchPageText(item.link);
    const text = page || [item.title, item.summary].filter(Boolean).join("\n\n").replace(/<[^>]+>/g, " ");
    return { text, kind: "public-reference", source: item.sourceName || item.sourceId || "公开来源", sourceId: item.sourceId || "", title: item.title, id: item.canonicalLink || item.link, url: item.link, trust: item.trust || 0, tags: item.tags || [], publishedAt: item.publishedAt || null, fullText: Boolean(page) };
  });
  const authors = options.includeAuthor === false ? [] : await authorSamples(config.root);
  const candidates = [...authors, ...fetched].filter((sample) => sample.text && sample.text.replace(/\s/g, "").length >= (sample.kind === "author" ? 120 : 400));
  const scored = candidates.map((sample) => ({ ...sample, qualityScore: qualityScore(sample) }));
  const samples = dedupeSamples(scored.filter((sample) => sample.kind === "author" || (sample.fullText && sample.qualityScore >= 48)));
  const analyzed = samples.map((sample) => ({ ...analyzeStyleSample(sample.text, sample), sourceId: sample.sourceId || "", url: sample.url || "", trust: sample.trust || 0, tags: sample.tags || [], publishedAt: sample.publishedAt || null, fullText: sample.fullText !== false, qualityScore: sample.qualityScore }));
  return { samples: analyzed, rawSamples: samples, feedReport: { items: feedResult.items.length, eligible: publicItems.length, fetched: fetched.length, accepted: analyzed.length, rejected: Math.max(0, fetched.length - analyzed.filter((sample) => sample.kind !== "author").length), failures: feedResult.failures, notices: feedResult.notices }, collectedAt: new Date().toISOString() };
}

export async function learnStyle(config, options = {}) {
  const result = await collectStyleCorpus(config, options);
  const samples = result.samples.filter((sample) => Number(sample.characters || 0) >= 80);
  const profile = buildStyleProfile(samples);
  const corpusPath = path.join(config.root, "content", "07-风格", "style-corpus.json");
  const profilePath = path.join(config.root, "config", "style-profile.json");
  await fs.mkdir(path.dirname(corpusPath), { recursive: true });
  await fs.writeFile(corpusPath, JSON.stringify({ version: 2, collectedAt: result.collectedAt, feedReport: result.feedReport, samples }, null, 2) + "\n", "utf8");
  await fs.writeFile(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
  return { profile, corpusPath, profilePath, feedReport: result.feedReport };
}

export async function readStyleProfile(root) {
  return fs.readFile(path.join(root, "config", "style-profile.json"), "utf8").then((text) => {
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    return {
      ...DEFAULT_PROFILE,
      ...parsed,
      metrics: { ...DEFAULT_PROFILE.metrics, ...(parsed.metrics || {}) },
      vocabulary: { ...DEFAULT_PROFILE.vocabulary, ...(parsed.vocabulary || {}) },
      qualityGates: { ...DEFAULT_PROFILE.qualityGates, ...(parsed.qualityGates || {}) },
      voice: { ...DEFAULT_PROFILE.voice, ...(parsed.voice || {}) },
      channel: { ...DEFAULT_PROFILE.channel, ...(parsed.channel || {}) },
      antiAi: { ...DEFAULT_PROFILE.antiAi, ...(parsed.antiAi || {}) }
    };
  }).catch(() => ({ ...DEFAULT_PROFILE }));
}

export function stylePrompt(profile = DEFAULT_PROFILE) {
  const data = profile || DEFAULT_PROFILE;
  const texture = data.texture || {};
  return [
    `Weavora写作风格：${data.name || DEFAULT_PROFILE.name}`,
    data.prompt || DEFAULT_PROFILE.prompt,
    ...(Array.isArray(data.rules) ? data.rules.slice(0, 9).map((rule) => "- " + rule) : DEFAULT_PROFILE.rules.map((rule) => "- " + rule)),
    `节奏参考：平均句长约 ${Math.round(data.metrics?.sentenceChars || 34)} 字，平均段落约 ${Math.round(data.metrics?.paragraphChars || 92)} 字；这些是节奏范围，不是硬性模板。`,
    `节奏纹理：短句约 ${Math.round(Number(texture.shortSentenceRate ?? data.metrics?.shortSentenceRate ?? 0.18) * 100)}%，长句约 ${Math.round(Number(texture.longSentenceRate ?? data.metrics?.longSentenceRate ?? 0.16) * 100)}%；段落允许明显长短变化，不要把每段写成同样长度。`,
    `现场感：每篇至少落下 ${Math.max(2, Math.round(Number(data.metrics?.concreteDetailRate || 0.16) * 10))} 个具体细节（版本、日志、时间、命令、错误或部署环境），但只能使用输入中真实存在的细节。`,
    `幽默边界：${(data.voice?.humor || DEFAULT_PROFILE.voice.humor).join(" ")} 目标密度约 ${Math.round(Number(data.metrics?.humorRate || 0.06) * 100)}%，上限 ${data.qualityGates?.maxHumorNodes || 4} 个节点。`,
    `可用的现场转折词：${(data.voice?.humorMarkers || []).slice(0, 8).map((item) => item.marker || item).join("、") || "本来以为、没想到、结果、后来才发现"}；只在输入事实允许时使用，不要机械插入。`,
    `叙事推进：${(data.voice?.story || DEFAULT_PROFILE.voice.story).join("；")} 不强行补齐每个阶段，材料没有就停在事实边界。`,
    `本篇可以从以下开头方式中选一种：${(texture.recommendedOpeningModes || ["现场细节", "反常结果", "一个具体问题", "数字或版本变化"]).join("、")}；结尾可以从以下方式中选一种：${(texture.recommendedClosingModes || ["留下限制", "给出取舍", "提出下一步验证", "停在一个仍未解决的问题"]).join("、")}。同一篇文章不要把所有方式都写一遍。`,
    `常用推进词：${(data.vocabulary?.transitions || DEFAULT_PROFILE.vocabulary.transitions).join("、")}`,
    `明确避免：${(data.vocabulary?.avoid || DEFAULT_PROFILE.vocabulary.avoid).join("、")}`,
    `交稿门槛：小标题不超过 ${data.qualityGates?.maxHeadings || 4} 个，列表项不超过 ${data.qualityGates?.maxListItems || 8} 个；至少落下 ${data.qualityGates?.minConcreteDetails || 2} 个可核验的具体细节。`,
    `微信公众号排版：${(data.channel?.rules || DEFAULT_PROFILE.channel.rules).join(" ")}`,
    `去 AI 味检查：${(data.antiAi?.checks || DEFAULT_PROFILE.antiAi.checks).join("；")}；禁用表达：${(data.antiAi?.banned || DEFAULT_PROFILE.antiAi.banned).join("、")}`
  ].join("\n");
}

export { DEFAULT_PROFILE };
