import test from "node:test";
import assert from "node:assert/strict";
import { analyzeStyleSample, buildStyleProfile, stylePrompt } from "../src/style.mjs";

test("风格样本提取现场、幽默和判断转折", () => {
  const sample = analyzeStyleSample("凌晨 2:10 部署失败，我当时就懵了。\n\n本来以为只是配置问题，结果日志里是 HTTP 502。后来才发现服务重启后没有加载新配置。", { kind: "author" });
  assert.equal(sample.sceneRate > 0, true);
  assert.equal(sample.humorRate > 0, true);
  assert.equal(sample.storyTurnRate > 0, true);
  assert.equal(sample.concreteDetailRate > 0, true);
  assert.deepEqual(sample.humorMarkers, ["我当时就懵了", "本来以为", "后来才发现", "结果"]);
});

test("风格档案包含公众号排版和去 AI 味规则", () => {
  const sample = analyzeStyleSample("我先查日志，再改配置。结果服务还是没起来。", { kind: "author", qualityScore: 100 });
  const profile = buildStyleProfile([sample]);
  const prompt = stylePrompt(profile);
  assert.equal(profile.channel.name, "微信公众号");
  assert.equal(profile.antiAi.banned.includes("本文将"), true);
  assert.match(prompt, /微信公众号排版/);
  assert.match(prompt, /去 AI 味检查/);
});
