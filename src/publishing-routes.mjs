import fs from "node:fs/promises";
import path from "node:path";
import { distributeDraft } from "./distribute.mjs";

export function createPublishingRoutes({ root, json, body, draftFolderPath, uploadWechatDraftForFolder, readWorkflow, writeWorkflow, recordActivity }) {
  return async function publishingRoutes(request, response, url) {
    if (url.pathname === "/api/wechat/draft" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      try {
        const result = await uploadWechatDraftForFolder(folder, payload);
        const thumbnailMessage = result.thumbnail?.source === "ai-generated-cover" ? "已根据文章内容自动生成并上传封面" : result.thumbnail?.source === "article-cover" ? "已自动使用文章封面并上传" : "已准备公众号封面";
        json(response, 200, { ok: true, mediaId: result.result.mediaId, manifest: result.manifest, thumbnail: { source: result.thumbnail.source, path: result.thumbnail.path, generated: result.thumbnail.generated }, message: `微信公众号草稿已上传，${thumbnailMessage}，请到公众号后台确认内容` });
      } catch (error) {
        json(response, error.gate ? 409 : 400, { ok: false, error: error.message, ...(error.gate ? { gate: error.gate } : {}) });
      }
      return true;
    }
    if (url.pathname === "/api/distribute" && request.method === "POST") {
      const payload = await body(request);
      const folder = String(payload.folder || "");
      let folderPath;
      try { folderPath = draftFolderPath(folder); } catch { json(response, 400, { ok: false, error: "草稿目录无效" }); return true; }
      if (!(await fs.stat(folderPath).catch(() => null))?.isDirectory()) { json(response, 400, { ok: false, error: "草稿目录无效" }); return true; }
      const args = ["--folder", folder];
      if (Array.isArray(payload.channels) && payload.channels.length) args.push("--channels", payload.channels.join(","));
      const result = await distributeDraft(root, args);
      const currentWorkflow = await readWorkflow(folderPath);
      await writeWorkflow(folderPath, { ...currentWorkflow, status: currentWorkflow.status === "published" ? "published" : "ready" });
      await recordActivity("distribute", `生成 ${result.outputs.length} 个发布包`, { folder, outputs: result.outputs.map((output) => output.id) });
      json(response, 200, { ok: true, outputDir: path.relative(root, result.outputDir), outputs: result.outputs });
      return true;
    }
    return false;
  };
}
