const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const queryFolder = new URLSearchParams(location.search).get("folder");
const state = { overview: null, folder: queryFolder || "", draft: null, file: "article", reasoning: null, report: null, preflight: null, preview: "", prompt: "", frontmatter: "", generatedImage: null, imagePlan: null, assetPlan: null, assetLibrary: null, archived: false, role: null };
const normalizeFolder = (value) => String(value || "").replaceAll("\\", "/");
const apiOrigin = location.protocol === "file:" ? "http://127.0.0.1:4173" : "";
function splitArticle(value) { const text = String(value || ""); const match = text.match(/^(---\s*\n[\s\S]*?\n---\s*\n?)/); return { frontmatter: match?.[1] || "", body: match ? text.slice(match[1].length) : text }; }
function composedArticle() { const body = $("#articleEditor").value.replace(/^\s+/, ""); return state.frontmatter ? state.frontmatter.trimEnd() + "\n\n" + body : body; }

function toast(message, error = false) {
  const node = $("#toast"); node.textContent = message; node.classList.toggle("error", error); node.classList.add("show"); clearTimeout(toast.timer); toast.timer = setTimeout(() => node.classList.remove("show"), 3200);
}
async function api(url, options = {}) {
  const response = await fetch(apiOrigin + url, options); const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) throw new Error(result.error || "请求失败"); return result;
}
function currentText() { return $("#" + state.file + "Editor").value; }
function setSaveState(text, saved = false) { $("#saveIndicator").textContent = text; $("#saveIndicator").classList.toggle("saved", saved); }
function scheduleAutoSave() { clearTimeout(scheduleAutoSave.timer); scheduleAutoSave.timer = setTimeout(() => saveDraft(true), 1800); }
function updateWordCount() { const text = $("#articleEditor").value; $("#wordCount").textContent = text.replace(/\s/g, "").length + " 字 · " + text.split(/\s+/).filter(Boolean).length + " 词"; }
function statusLabel(status) { return ({ triage: "待评估", draft: "草稿", verification: "核验", ready: "待分发", published: "已发布", reviewed: "已复盘" }[status] || status); }

async function loadOverview() {
  state.overview = await api("/api/overview");
  const drafts = state.overview.drafts || [];
  const archived = state.overview.archived || [];
  const allArticles = [...drafts, ...archived];
  const matchingArticle = allArticles.find((item) => normalizeFolder(item.folder) === normalizeFolder(state.folder));
  if (matchingArticle) state.folder = matchingArticle.folder;
  else if (!state.folder || !allArticles.length) state.folder = drafts[0]?.folder || archived[0]?.folder || "";
  const draftOptions = drafts.length ? drafts.map((item) => `<option value="${esc(item.folder)}" ${item.folder === state.folder ? "selected" : ""}>${esc(item.title)}</option>`).join("") : "<option value=''>暂无草稿</option>";
  const archiveOptions = archived.length ? `<optgroup label="已归档">${archived.map((item) => `<option value="${esc(item.folder)}" ${item.folder === state.folder ? "selected" : ""}>${esc(item.title)}</option>`).join("")}</optgroup>` : "";
  $("#draftSelect").innerHTML = draftOptions + archiveOptions;
  $("#draftList").innerHTML = drafts.length ? drafts.map((item) => renderArticleCard(item, false)).join("") : "<div class='muted'>还没有草稿，请先从工作台创建。</div>";
  $("#archiveList").innerHTML = archived.length ? archived.map((item) => renderArticleCard(item, true)).join("") : "<div class='muted'>暂无归档文章</div>";
  $("#archiveCount").textContent = String(archived.length);
}

function renderArticleCard(item, archived = false) {
  const folder = esc(item.folder);
  const active = normalizeFolder(item.folder) === normalizeFolder(state.folder) ? " active" : "";
  const action = archived ? "restore" : "archive";
  const actionLabel = archived ? "恢复" : "归档";
  return `<article class="draft-item${active}${archived ? " archived" : ""}"><button class="draft-open" type="button" data-folder="${folder}"><strong>${esc(item.title)}</strong><small>${statusLabel(item.workflow?.status)} · ${item.hasPackage ? "已有发布包" : "未生成发布包"}</small></button><div class="draft-item-actions"><button class="text-button draft-action" type="button" data-action="${action}" data-folder="${folder}">${actionLabel}</button><button class="text-button draft-action danger" type="button" data-action="delete" data-folder="${folder}">删除</button></div></article>`;
}

function isArchivedFolder(folder) {
  return normalizeFolder(folder).startsWith("content/04-归档/");
}

function setArchiveMode(archived) {
  state.archived = archived;
  const editable = !archived && ["admin", "editor"].includes(state.role);
  ["articleEditor", "briefEditor", "sourcesEditor", "experimentEditor"].forEach((id) => { const node = $("#" + id); if (node) node.readOnly = !editable; });
  ["saveButton", "saveWorkflow", "renderButton", "wechatTopButton", "wechatPublishButton", "promptButton", "reasonButton", "checkButton", "aiWriteButton", "briefButton", "titleButton", "rewriteButton", "humanizeButton", "generateImageButton", "imagePlanButton", "assetPlanButton", "generateAllImagesButton"].forEach((id) => { const node = $("#" + id); if (node) node.disabled = !editable; });
  const context = $("#contextText");
  if (context) context.textContent = archived ? "这篇文章已归档，当前为只读预览；恢复到草稿后可以继续编辑、核验和发布。" : state.role === "viewer" ? "当前账号为只读权限，可以查看文章与预览。" : "先写出你真正想说的判断。资料、AI 和核验会在需要时出现。";
  const status = $("#assistantStatus");
  if (status && archived) status.textContent = "已归档";
}

async function manageArticle(folder, action) {
  const title = (state.overview?.drafts || []).concat(state.overview?.archived || []).find((item) => normalizeFolder(item.folder) === normalizeFolder(folder))?.title || "这篇文章";
  if (action === "delete" && !window.confirm(`确定永久删除“${title}”？文章正文、素材、版本和发布包都会一起删除。`)) return;
  if (action === "archive" && !window.confirm(`把“${title}”移入已归档？完整内容会保留，之后可以恢复。`)) return;
  try {
    const result = await api("/api/drafts/archive", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, action }) });
    const current = normalizeFolder(state.folder) === normalizeFolder(folder);
    await loadOverview();
    if (action === "restore" && result.folder) await loadDraft(result.folder);
    else if (current) {
      const next = state.overview.drafts?.[0]?.folder || state.overview.archived?.[0]?.folder || "";
      await loadDraft(next);
    }
    toast(action === "archive" ? "文章已归档" : action === "restore" ? "文章已恢复到草稿" : "文章已删除");
  } catch (error) { toast(error.message, true); }
}

function handleArticleListClick(event) {
  const actionButton = event.target.closest("[data-action]");
  if (actionButton) return manageArticle(actionButton.dataset.folder, actionButton.dataset.action);
  const openButton = event.target.closest("[data-folder]");
  if (openButton) loadDraft(openButton.dataset.folder);
}

async function loadDraft(folder = state.folder) {
  if (!folder) { $("#draftTitle").textContent = "还没有草稿"; return; }
  state.folder = folder; setArchiveMode(isArchivedFolder(folder)); setSaveState("正在读取…");
  try {
    state.draft = await api(`/api/draft?folder=${encodeURIComponent(folder)}`);
    $("#draftSelect").value = folder; $("#draftTitle").textContent = state.draft.title || "未命名文章"; $("#draftPath").textContent = folder;
    $("#briefEditor").value = state.draft.brief || ""; const articleParts = splitArticle(state.draft.article || ""); state.frontmatter = articleParts.frontmatter; $("#articleEditor").value = articleParts.body; $("#sourcesEditor").value = state.draft.sources || ""; $("#experimentEditor").value = state.draft.experiment || ""; $("#metadataStatus").textContent = state.frontmatter ? "元数据已保留" : "无元数据";
    $("#statusSelect").value = state.draft.workflow?.status || "draft"; $("#scheduleInput").value = (state.draft.workflow?.scheduledAt || "").slice(0, 10); $("#workflowNotes").value = state.draft.workflow?.notes || "";
    state.reasoning = state.draft.reasoning || null; state.report = state.draft.factCheck || null; state.prompt = state.draft.prompt || ""; state.generatedImage = null; renderImagePlan(state.draft.imagePlan || null); renderAssetPlan(state.draft.assetPlan || null, state.assetLibrary); if ($("#generatedImageResult")) $("#generatedImageResult").hidden = true;
    if (state.reasoning) renderReasoning(state.reasoning, { expand: false }); else renderReasoning(null);
    renderReport(state.report); renderSources(); renderPublish(state.draft.manifest); renderCandidates(state.draft.candidates || []); renderVersions(state.draft.versions || []); updateWordCount(); $("#lastSaved").textContent = state.draft.workflow?.updatedAt ? "上次更新 " + new Date(state.draft.workflow.updatedAt).toLocaleString("zh-CN") : "尚未保存"; $("#progressStatus").textContent = statusLabel(state.draft.workflow?.status || "draft"); $("#sidebarWordCount").textContent = $("#articleEditor").value.replace(/\s/g, "").length; $("#sidebarSourceCount").textContent = ((state.draft.sources || "").match(/https?:\/\/[^\s)>]+/gi) || []).length; $("#versionCountDetail").textContent = (state.draft.versions || []).length + " 个版本";
    if (!state.archived && ["admin", "editor"].includes(state.role)) await runPreflight({ silent: true });
    else { state.preflight = null; $("#assistantStatus").textContent = state.archived ? "已归档" : "只读"; }
    setSaveState("已加载", true); await loadOverview();
  } catch (error) { setSaveState("读取失败"); toast(error.message, true); }
}

let saveQueue = Promise.resolve();
function saveDraft(silent = false) {
  const folder = state.folder;
  const values = { brief: $("#briefEditor").value, article: composedArticle(), sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value };
  const work = saveQueue.catch(() => {}).then(() => saveDraftNow(folder, values, silent));
  saveQueue = work;
  return work;
}
async function saveDraftNow(folder, values, silent) {
  if (folder !== state.folder) return false;
  if (!state.folder) return toast("请先选择一篇草稿", true);
  if (state.archived) return toast("归档文章为只读，请先恢复到草稿", true);
  try {
    const result = await api("/api/drafts/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, ...values, revision: state.draft?.revision, reason: silent ? "AI 操作前自动保存" : "手动保存" }) });
    if (folder === state.folder) state.draft.revision = result.draft.revision;
    setSaveState("已保存", true); $("#lastSaved").textContent = "刚刚保存"; if (!silent) toast("草稿已保存");
    return true;
  } catch (error) { setSaveState("保存失败"); toast(error.message, true); return false; }
}
async function restoreVersion(versionId) {
  if (!state.folder || !window.confirm("恢复此版本会覆盖当前编辑内容，是否继续？")) return;
  try { await saveQueue; await api("/api/drafts/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, versionId, revision: state.draft?.revision }) }); toast("已恢复版本"); await loadDraft(state.folder); }
  catch (error) { toast(error.message, true); }
}
async function saveWorkflow() {
  if (!state.folder) return toast("请先选择一篇草稿", true);
  if (state.archived) return toast("归档文章为只读，请先恢复到草稿", true);
  try { await api("/api/drafts/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, status: $("#statusSelect").value, scheduledAt: $("#scheduleInput").value, notes: $("#workflowNotes").value }) }); toast("工作流状态已更新"); await loadDraft(state.folder); }
  catch (error) { toast(error.message, true); }
}

function selectFile(file) {
  state.file = file; $$(".file-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.file === file));
  ["brief", "article", "sources", "experiment"].forEach((name) => { const editor = $("#" + name + "Editor"); if (editor) editor.hidden = name !== file; const label = document.querySelector(`label[for="${name}Editor"]`); if (label) label.hidden = name !== file; });
  const context = { brief: "选题简报：先明确母题、读者、核心判断和差异化角度，文章才不会落回通用教程。", article: "正文：从简报里的核心判断开始，结构随证据和实践自然展开。", sources: "资料：优先保留官方公告、规范、仓库和原始数据链接。", experiment: "实验：记录环境、步骤、结果、失败尝试与限制。" };
  $("#contextText").textContent = context[file];
}
function renderSources() {
  const links = [...new Set((state.draft?.sources || "").match(/https?:\/\/[^\s)>]+/gi) || [])]; $("#sourceCount").textContent = links.length + " 个链接";
  $("#sourceLinks").innerHTML = links.length ? links.filter(safeExternalUrl).map((link) => `<a class="source-link" href="${esc(safeExternalUrl(link))}" target="_blank" rel="noreferrer">${esc(link)}</a>`).join("") : "<div class='empty-insight'>在资料页补充官方链接。</div>";
}
function renderVersions(versions) {
  $("#versionCount").textContent = versions.length + " 个版本";
  $("#versionList").innerHTML = versions.length ? versions.slice(0, 8).map((item, index) => `<div class="version-row"><div><strong>v${versions.length - index}</strong><small>${new Date(item.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} · ${esc(item.reason)}</small></div><button class="text-button version-restore" data-version="${esc(item.id)}">恢复</button></div>`).join("") : "<div class='muted'>保存后自动留下可恢复版本。</div>";
  $$(".version-restore").forEach((button) => button.addEventListener("click", () => restoreVersion(button.dataset.version)));
}
function formatBrief(data) {
  data = data || {};
  const arr = (value) => Array.isArray(value) ? value.map(itemText).filter(Boolean).map((item) => "- " + item).join("\n") : String(value || "");
  const lines = ["# 选题笔记", "", data.premise || data.question || "", "", "我真正想回答的是：" + (data.question || ""), "", "我的暂时判断：" + (data.thesis || ""), "", "这篇文章写给：" + (data.audience || ""), "读者看完可以：" + (data.promise || ""), "", "切入角度：" + (data.angle || "")];
  if (data.evidencePlan?.length) lines.push("", "写作时要回到原文确认：", arr(data.evidencePlan));
  if (data.experimentPlan?.length) lines.push("", "可以补上的实践线索：", arr(data.experimentPlan));
  if (data.boundaries?.length) lines.push("", "这次先不展开：", arr(data.boundaries));
  if (data.closingAction) lines.push("", "结尾可以落在：" + data.closingAction);
  return lines.concat("").join("\n");
}
function itemText(item) {
  if (Array.isArray(item)) return item.map(itemText).filter(Boolean).join(" · ");
  if (!item || typeof item !== "object") return String(item ?? "");
  const preferred = ["title", "text", "content", "detail", "name", "step", "reason", "risk", "question", "label", "description"];
  for (const key of preferred) if (item[key] !== undefined && item[key] !== null && (typeof item[key] === "object" || String(item[key]).trim())) return itemText(item[key]);
  return Object.entries(item).map(([key, value]) => `${key}: ${itemText(value)}`).join(" · ");
}
function renderReasoning(reasoning, { expand = true } = {}) {
  state.reasoning = reasoning; const view = $("#reasoningView"); const card = document.querySelector(".reasoning-insight");
  if (!reasoning) { view.innerHTML = "<div class='empty-insight'>运行 AI 深度推理后，这里会显示文章判断、事实边界、反方观点和发布前问题。</div>"; if (card) card.open = false; $("#assistantStatus").textContent = "待操作"; return; }
  const list = (title, items) => `<div class="reasoning-block"><b>${title}</b><ul>${(items || []).map((item) => `<li>${esc(itemText(item))}</li>`).join("") || "<li>暂无</li>"}</ul></div>`;
  view.innerHTML = `<div class="reasoning-block"><b>核心判断</b><p>${esc(reasoning.thesis || "")}</p></div>${list("已知事实", reasoning.facts)}${list("待验证假设", reasoning.assumptions)}${list("反方观点", reasoning.counterpoints)}${list("建议大纲", reasoning.outline)}${list("发布前问题", reasoning.questions)}${list("风险提示", reasoning.risks)}<div class="reasoning-block"><b>下一步建议</b><p>${esc(reasoning.recommendation || "")}</p></div>`;
  if (card) card.open = expand; $("#assistantStatus").textContent = reasoning.mode === "ai" ? "AI 已分析" : "规则分析"; if ($("#reasoningMode")) $("#reasoningMode").textContent = reasoning.mode === "ai" ? "AI" : "规则";
}
function renderReport(report) {
  state.report = report; $("#checkScore").textContent = report ? report.score + " 分" : "—";
  $("#checkList").innerHTML = report ? report.checks.map((item) => `<div class="check-row ${item.status}"><span class="check-icon">${item.status === "pass" ? "✓" : item.status === "warn" ? "!" : "×"}</span><span><strong>${esc(item.label)}</strong><small>${esc(item.detail)}</small></span></div>`).join("") : "<div class='muted'>点击“事实核验”开始检查</div>";
}
function renderPublish(manifest) {
  const outputs = manifest?.outputs || []; const done = outputs.filter((item) => item.status === "published").length; const percent = outputs.length ? Math.round((done / outputs.length) * 100) : 0;
  $("#publishProgressBar").style.width = (outputs.length ? Math.max(12, percent) : 0) + "%"; $("#publishProgressText").textContent = outputs.length ? (done ? done + " / " + outputs.length + " 个出口已登记" : "已生成发布文件，等待人工确认") : "尚未生成发布文件"; $("#outputCount").textContent = outputs.length + " 个出口";
  const wechatOutput = outputs.find((item) => item.channel === "wechat");
  const wechatWorkflow = state.draft?.workflow?.channels?.wechat || {};
  const mediaId = wechatWorkflow.mediaId || wechatOutput?.externalId || "";
  const htmlPath = wechatOutput?.path || (state.draft?.channelContent?.wechat ? "dist/wechat.html" : "");
  const wechatStatus = $("#wechatPublishStatus");
  const wechatHtmlStatus = $("#wechatPublishHtmlStatus");
  const wechatMediaId = $("#wechatPublishMediaId");
  if (wechatStatus) { wechatStatus.textContent = mediaId ? "已上传草稿" : htmlPath ? "已生成 HTML" : "未生成"; wechatStatus.className = "wechat-publish-badge " + (mediaId ? "uploaded" : htmlPath ? "ready" : "empty"); }
  if (wechatHtmlStatus) wechatHtmlStatus.textContent = htmlPath ? "微信 HTML：" + htmlPath : "尚未生成微信 HTML";
  if (wechatMediaId) wechatMediaId.textContent = mediaId ? "media_id：" + mediaId : "未上传到公众号";
  $("#publishOutputs").innerHTML = outputs.length ? outputs.map((item) => {
    const content = state.draft?.channelContent?.[item.channel] || "";
    return `<div class="output-row output-row-full"><div><span>${esc(item.label || item.channel)}</span><small>${esc(item.path || "")}</small></div><textarea class="output-edit" data-channel="${esc(item.channel)}" placeholder="可在这里做平台专属修改；保存后重新生成时会保留">${esc(content)}</textarea><div class="output-controls"><select class="output-status" data-channel="${esc(item.channel)}"><option value="ready_for_review" ${item.status === "ready_for_review" ? "selected" : ""}>待审核</option><option value="scheduled" ${item.status === "scheduled" ? "selected" : ""}>已排期</option><option value="draft_uploaded" ${item.status === "draft_uploaded" ? "selected" : ""}>微信草稿已上传</option><option value="published" ${item.status === "published" ? "selected" : ""}>已发布</option><option value="failed" ${item.status === "failed" ? "selected" : ""}>失败</option><option value="skipped" ${item.status === "skipped" ? "selected" : ""}>跳过</option></select><button class="text-button output-edit-save" data-channel="${esc(item.channel)}">保存内容</button>${item.channel === "wechat" ? `<button class="text-button output-wechat-upload" data-channel="${esc(item.channel)}">上传微信草稿</button>` : ""}<button class="text-button output-save" data-channel="${esc(item.channel)}">登记</button>${item.status === "failed" ? `<button class="text-button output-retry" data-channel="${esc(item.channel)}">重试</button>` : ""}</div></div>`;
  }).join("") : "<div class='muted'>完成核验后生成多平台发布包。</div>";
  $$(".output-save").forEach((button) => button.addEventListener("click", () => saveChannelStatus(button.dataset.channel)));
  $$(".output-edit-save").forEach((button) => button.addEventListener("click", () => saveChannelEdit(button.dataset.channel)));
  $$(".output-wechat-upload").forEach((button) => button.addEventListener("click", () => uploadWechatDraft(button)));
  $$(".output-retry").forEach((button) => button.addEventListener("click", () => retryChannel(button.dataset.channel)));
}
function renderCandidates(candidates) {
  const history = $("#candidateHistory");
  if (!history) return;
  const items = Array.isArray(candidates) ? candidates.slice(0, 8) : [];
  history.innerHTML = items.length ? "<div class=\"candidate-history-title\">最近候选</div>" + items.map((item) => "<button class=\"candidate-history-row\" data-candidate-id=\"" + esc(item.id) + "\"><span>" + esc(item.type || "draft") + "</span><small>" + new Date(item.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) + (item.model ? " · " + esc(item.model) : "") + "</small></button>").join("") : "";
  history.querySelectorAll(".candidate-history-row").forEach((button) => button.addEventListener("click", () => {
    const item = items.find((candidate) => candidate.id === button.dataset.candidateId);
    if (item?.type === "draft" || item?.type === "humanize") { $("#candidateOutput").value = item.content || ""; $("#candidatePanel").hidden = false; renderCandidateQuality($("#candidateOutput").value); }
  }));
}
function renderPreflight(gate) {
  state.preflight = gate || null;
  const badge = $("#preflightStatus");
  const list = $("#preflightList");
  if (!badge || !list) return;
  const labels = { ready: "可以发布", review: "需人工确认", blocked: "暂不可发布" };
  badge.textContent = gate ? `${labels[gate.status] || gate.status} · ${gate.score} 分` : "未检查";
  badge.className = `preflight-badge ${gate?.status || ""}`;
  list.innerHTML = gate?.checks?.length ? gate.checks.map((item) => {
    const icon = item.status === "pass" ? "✓" : item.status === "warn" ? "!" : "×";
    return `<div class="preflight-row ${item.status}"><span class="preflight-icon">${icon}</span><span><strong>${esc(item.label)}</strong><small>${esc(item.detail)}</small></span></div>`;
  }).join("") : "<div class='muted'>保存后运行发布前检查。</div>";
}
function markPreflightStale() {
  if (!state.preflight) return;
  state.preflight = null;
  const badge = $("#preflightStatus");
  if (badge) { badge.textContent = "需重新检查"; badge.className = "preflight-badge review"; }
}
async function runPreflight({ silent = false } = {}) {
  if (!state.folder) return null;
  try {
    const result = await api("/api/drafts/preflight", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, brief: $("#briefEditor").value, article: $("#articleEditor").value, sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value }) });
    renderPreflight(result.gate);
    if (!silent) toast(result.gate.status === "ready" ? "发布前检查通过" : result.gate.status === "review" ? "发布前检查完成，请处理提醒" : "发布前检查发现阻断项", result.gate.status === "blocked");
    return result.gate;
  } catch (error) {
    renderPreflight(null);
    if (!silent) toast(error.message, true);
    return null;
  }
}
function showModal(title, body) { $("#modalTitle").textContent = title; $("#modalBody").innerHTML = body; $("#modalBackdrop").hidden = false; }
function hideModal() { $("#modalBackdrop").hidden = true; }
function openDrawer(panel) { const drawer = $("#toolDrawer"); $("#drawerBackdrop").hidden = false; drawer.classList.add("open"); drawer.setAttribute("aria-hidden", "false"); $$("[data-drawer-panel]").forEach((item) => { item.hidden = item.dataset.drawerPanel !== panel; }); const titles = { research: "资料", ai: "AI 编辑", check: "核验", preview: "预览", publish: "发布" }; $("#drawerTitle").textContent = titles[panel] || "文章工具"; if (panel === "research") selectFile(state.file === "article" ? "sources" : state.file); }
function closeDrawer() { const drawer = $("#toolDrawer"); drawer.classList.remove("open"); drawer.setAttribute("aria-hidden", "true"); $("#drawerBackdrop").hidden = true; selectFile("article"); }
async function runReasoning() {
  if (!state.folder) return toast("请先选择草稿", true); const button = $("#reasonButton"); button.disabled = true; button.querySelector("b").textContent = "AI 推理中…";
  try { if (!await saveDraft(true)) return; const result = await api("/api/drafts/reason", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, article: $("#articleEditor").value, sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value }) }); renderReasoning(result.reasoning); toast(result.reasoning.mode === "ai" ? "AI 编辑推理已完成" : "已生成规则推理"); }
  catch (error) { toast(error.message, true); } finally { button.disabled = false; button.querySelector("b").textContent = "AI 深度推理"; }
}
async function runCheck() {
  if (!state.folder) return toast("请先选择草稿", true); const button = $("#checkButton"); button.disabled = true; button.querySelector("b").textContent = "核验中…";
  try {
    const payload = { folder: state.folder, brief: $("#briefEditor").value, article: $("#articleEditor").value, sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value };
    const result = await api("/api/drafts/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }); renderReport(result.report); $("#assistantStatus").textContent = result.report.status === "ready" ? "核验通过" : "需要补充";
    try {
      const ai = await api("/api/drafts/assist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, mode: "check" }) });
      const report = ai.result || {}; const checks = Array.isArray(report.checks) ? report.checks : [];
      showModal("AI 文章体检", `<div class="ai-package"><p><b>AI 评分：${esc(report.score ?? "—")} 分</b></p><p>${esc(report.summary || "")}</p><p><b>检查项</b></p><ul>${checks.map((item) => `<li>${esc(itemText(item.label))}：${esc(itemText(item.detail))}</li>`).join("")}</ul><p><b>缺失材料</b></p><ul>${(report.missing || []).map((item) => `<li>${esc(itemText(item))}</li>`).join("") || "<li>暂无</li>"}</ul><p><b>修改建议</b></p><ul>${(report.suggestions || []).map((item) => `<li>${esc(itemText(item))}</li>`).join("") || "<li>暂无</li>"}</ul></div>`);
    } catch (aiError) { toast("规则核验已完成，AI 体检暂不可用", true); }
    await runPreflight();
    toast("规则核验与 AI 体检已完成");
  }
  catch (error) { toast(error.message, true); } finally { button.disabled = false; button.querySelector("b").textContent = "事实核验"; }
}
async function runAiWrite() {
  if (!state.folder) return toast("请先选择草稿", true); const button = $("#aiWriteButton"); const original = button.innerHTML; button.disabled = true; button.querySelector("b").textContent = "正在生成…";
  try { if (!await saveDraft(true)) return; const result = await api("/api/drafts/ai-write", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, style: $("#articleStyle")?.value || "story" }) }); $("#candidateOutput").value = result.content || ""; $("#candidatePanel").hidden = false; renderCandidateQuality($("#candidateOutput").value); if (result.candidate) { state.draft.candidates = [result.candidate, ...(state.draft.candidates || [])]; renderCandidates(state.draft.candidates); } toast("AI 初稿已生成，请审核后应用"); }
  catch (error) { toast(error.message, true); } finally { button.disabled = false; button.innerHTML = original; }
}
async function runAssist(mode) {
  if (!state.folder) return toast("请先选择草稿", true);
  const button = mode === "title_summary" ? $("#titleButton") : mode === "humanize" ? $("#humanizeButton") : $("#rewriteButton");
  const original = button.textContent; button.disabled = true; button.textContent = "AI 处理中…";
  try {
    const selection = mode === "rewrite" ? $("#articleEditor").value.slice($("#articleEditor").selectionStart, $("#articleEditor").selectionEnd) : "";
    if (mode === "rewrite" && !selection.trim()) return toast("请先在正文中选中要改写的段落", true);
    const result = await api("/api/drafts/assist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, mode, style: $("#articleStyle")?.value || "story", selection, brief: $("#briefEditor").value, article: $("#articleEditor").value, sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value }) });
    if (result.result?.candidate) { state.draft.candidates = [result.result.candidate, ...(state.draft.candidates || [])]; renderCandidates(state.draft.candidates); }
    if (mode === "rewrite") { $("#articleEditor").setRangeText(result.result.content || selection, $("#articleEditor").selectionStart, $("#articleEditor").selectionEnd, "end"); updateWordCount(); setSaveState("有未保存修改"); toast("AI 改写已替换选中段落"); }
    else if (mode === "humanize") { $("#candidateOutput").value = result.result.content || ""; $("#candidatePanel").hidden = false; renderCandidateQuality($("#candidateOutput").value); toast("已生成去模板化成稿，请审阅后应用"); }
    else {
      const resultData = result.result || {}; state.pendingTitleSummary = resultData;
      const titles = Array.isArray(resultData.title) ? resultData.title : [];
      const titleRows = titles.map((item, index) => { const title = itemText(item); return `<div class="title-candidate"><span>${esc(title)}</span><button class="text-button apply-ai-title" data-title="${esc(title)}">应用标题</button></div>`; }).join("") || "<p class='muted'>没有生成标题候选。</p>";
      showModal("AI 标题与摘要", `<div class="ai-package"><p><b>标题候选</b></p><div class="title-candidates">${titleRows}</div><p><b>摘要</b></p><p>${esc(resultData.summary || "")}</p><button class="button quiet" id="apply-ai-summary">应用摘要为正文导语</button><p><b>目标读者</b></p><p>${esc(resultData.audience || "")}</p><p><b>关键词</b></p><p>${esc((resultData.keywords || []).map(itemText).join(" · "))}</p><p><b>开头导语</b></p><p>${esc(resultData.opening || "")}</p><button class="button quiet" id="apply-ai-opening">应用开头导语</button></div>`); toast("AI 标题与摘要已生成，可直接应用");
    }
  } catch (error) { toast(error.message, true); } finally { button.disabled = false; button.textContent = original; }
}
async function runBrief() {
  if (!state.folder) return toast("请先选择草稿", true);
  const button = $("#briefButton"); button.disabled = true; button.textContent = "AI 规划中…";
  try {
    const result = await api("/api/drafts/assist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, mode: "brief", style: $("#articleStyle")?.value || "story", brief: $("#briefEditor").value, article: $("#articleEditor").value, sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value }) });
    state.pendingBrief = formatBrief(result.result || {}); showModal("AI 选题简报", `<pre class="prompt-box">${esc(state.pendingBrief)}</pre><div class="modal-actions"><button class="button primary" id="applyBrief">应用到简报</button></div>`); toast("AI 选题简报已生成，请确认后应用");
  } catch (error) { toast(error.message, true); } finally { button.disabled = false; button.textContent = "AI 生成选题简报"; }
}
function renderAssetLibrary(library) {
  const grid = $("#brandAssetGrid");
  if (!grid) return;
  const assets = (library?.assets || []).filter((asset) => asset.type === "sticker");
  grid.innerHTML = assets.map((asset) => `<button class="brand-asset-tile" type="button" data-brand-asset="${esc(asset.id)}" title="插入${esc(asset.caption)}"><img src="/api/image?path=${encodeURIComponent(asset.path)}" alt=""><span>${esc(asset.caption)}</span></button>`).join("");
}
async function insertBrandAsset(id) {
  if (!state.folder) return toast("请先选择草稿", true);
  const response = await api("/api/assets/copy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, ids: [id] }) });
  const asset = response.results[0];
  if (!asset) throw new Error("没有可插入的素材");
  const editor = $("#articleEditor");
  editor.setRangeText(`\n\n${imageMarkdown(asset)}\n\n`, editor.selectionStart, editor.selectionEnd, "end");
  updateWordCount(); setSaveState("有未保存修改"); scheduleAutoSave(); toast("表情已插入正文");
}
function renderAssetPlan(plan, library) {
  const list = $("#assetPlanList"); const status = $("#assetPlanStatus");
  if (!list || !status) return;
  state.assetPlan = plan || null;
  if (library) state.assetLibrary = library;
  if (!plan) { list.hidden = true; list.innerHTML = ""; status.textContent = "尚未分析"; $("#applyAssetPlanButton").hidden = true; return; }
  const assets = state.assetLibrary?.assets || [];
  const selections = (plan.inline || []).map((item) => {
    const asset = assets.find((candidate) => candidate.id === item.assetId);
    return `<article class="brand-asset-row">${asset ? `<img src="/api/image?path=${encodeURIComponent(asset.path)}" alt="${esc(asset.caption || "素材贴纸")}">` : ""}<div><strong>${esc(asset?.caption || item.assetId)}</strong><small>位置：${esc(item.anchor || "待选择")}</small><small>${esc(item.reason || "")}</small></div></article>`;
  }).join("");
  const coverAsset = assets.find((asset) => asset.id === plan.cover?.avatarAssetId);
  list.innerHTML = `<article class="image-plan-card"><div class="image-plan-card-head"><span>封面</span><strong>${plan.cover?.useCharacter ? "使用品牌形象" : "保持内容视觉"}</strong></div><small>${esc(plan.cover?.reason || "")}</small>${plan.cover?.useCharacter ? `<small>将合成已配置的品牌素材${coverAsset ? "：" + esc(coverAsset.caption || coverAsset.id) : ""}。</small>` : ""}</article>${selections || "<p class='muted'>本篇没有合适的贴纸插入位置。</p>"}`;
  list.hidden = false;
  $("#applyAssetPlanButton").hidden = !(plan.inline || []).length || !assets.length;
  status.textContent = plan.mode === "ai" ? "AI 已选择" : "规则选择";
}
async function runAssetPlan() {
  if (!state.folder) return toast("请先选择草稿", true);
  const button = $("#assetPlanButton"); button.disabled = true; button.textContent = "分析文章中…";
  try {
    const result = await api("/api/assets/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, title: $("#draftTitle").textContent, article: $("#articleEditor").value, brief: $("#briefEditor").value }) });
    renderAssetPlan(result.assetPlan, result.library);
    toast(result.assetPlan.note || "已按文章主题和情绪选择素材");
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "AI 选择品牌素材"; }
}
async function applyAssetPlan({ silent = false } = {}) {
  const selections = state.assetPlan?.inline || [];
  if (!selections.length) { if (!silent) toast("本篇没有适合的表情包"); return 0; }
  const response = await api("/api/assets/copy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, ids: selections.map((item) => item.assetId) }) });
  let article = $("#articleEditor").value; let inserted = 0;
  for (const item of selections) {
    const asset = response.results.find((entry) => entry.id === item.assetId);
    if (!asset || article.includes(asset.articlePath) || !item.anchor) continue;
    const next = insertImageAtAnchor(article, item.anchor, imageMarkdown(asset));
    if (next !== article) { article = next; inserted++; }
  }
  if (inserted) {
    $("#articleEditor").value = article; updateWordCount(); setSaveState("正在保存素材位置…");
    if (!await saveDraft(true)) throw new Error("素材已插入编辑器，但自动保存失败");
  }
  if (!silent) toast(inserted ? `已插入 ${inserted} 张表情图` : "没有新的匹配位置，已避免重复插入");
  return inserted;
}
function imagePlanItems() {
  const plan = state.imagePlan || {};
  return [plan.cover, ...(Array.isArray(plan.illustrations) ? plan.illustrations : [])].filter(Boolean);
}
function renderImagePlan(plan) {
  const list = $("#imagePlanList"); const status = $("#imagePlanStatus");
  if (!list || !status) return;
  state.imagePlan = plan || null;
  if (!plan) { list.hidden = true; list.innerHTML = ""; status.textContent = "尚未生成"; return; }
  const items = imagePlanItems();
  list.innerHTML = items.map((item) => `<article class="image-plan-card"><div class="image-plan-card-head"><span>${esc(item.kind === "cover" ? "封面" : "正文")}</span><strong>${esc(item.label || "配图方案")}</strong></div>${item.anchor ? `<small>建议位置：${esc(item.anchor)}</small>` : ""}<small>${esc(item.reason || "根据文章内容生成")}</small><div class="image-plan-prompt">${esc(item.prompt)}</div><div class="image-plan-card-actions"><button class="text-button apply-image-plan" type="button" data-image-plan-id="${esc(item.id)}">使用这个提示词</button><button class="text-button copy-image-plan" type="button" data-image-plan-id="${esc(item.id)}">复制提示词</button></div></article>`).join("");
  list.hidden = !items.length;
  const batchButton = $("#generateAllImagesButton");
  if (batchButton) batchButton.hidden = items.length < 2;
  status.textContent = plan.mode === "ai" ? `${items.length} 条 AI 方案` : `${items.length} 条基础方案`;
  $$(".apply-image-plan").forEach((button) => button.addEventListener("click", () => applyImagePlan(button.dataset.imagePlanId)));
  $$(".copy-image-plan").forEach((button) => button.addEventListener("click", async () => {
    const item = imagePlanItems().find((candidate) => candidate.id === button.dataset.imagePlanId);
    if (!item) return;
    try { await navigator.clipboard.writeText(item.prompt || ""); toast("提示词已复制"); }
    catch { toast("复制失败，请手动选择提示词", true); }
  }));
}
function applyImagePlan(id) {
  const item = imagePlanItems().find((candidate) => candidate.id === id);
  if (!item) return;
  $("#imageUse").value = item.kind === "cover" ? "cover" : "article";
  $("#imageAspectRatio").value = item.ratio || (item.kind === "cover" ? "16:9" : "4:3");
  $("#imagePrompt").value = item.prompt || "";
  $("#imageAlt").value = item.alt || item.label || "文章配图";
  toast(`已载入${item.kind === "cover" ? "封面" : "正文插图"}提示词，可直接生成`);
}
function normalizeImageAnchor(value) {
  return String(value || "").replace(/^#{1,6}\s*/, "").replace(/[“”"'`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}
function imageMarkdown(result, item) {
  const alt = result.alt || item?.alt || item?.label || (result.kind === "cover" ? "文章封面" : "文章配图");
  return `![${alt}](${result.articlePath || result.path})`;
}
function headingLines(article) {
  return [...String(article || "").matchAll(/^#{2,6}\s+(.+)$/gm)].map((match) => ({ title: normalizeImageAnchor(match[1]), raw: match[0] }));
}
function insertImageAtAnchor(article, anchor, markdown) {
  const target = normalizeImageAnchor(anchor);
  if (!target) return article;
  const lines = String(article || "").split("\n");
  const headingIndex = lines.findIndex((line) => {
    const match = line.match(/^#{2,6}\s+(.+)$/);
    if (!match) return false;
    const title = normalizeImageAnchor(match[1]);
    return title === target || title.includes(target) || target.includes(title);
  });
  if (headingIndex < 0) return article;
  let cursor = headingIndex + 1;
  while (cursor < lines.length && !lines[cursor].trim()) cursor += 1;
  const nextHeading = lines.slice(cursor).findIndex((line) => /^#{1,6}\s+/.test(line));
  const limit = nextHeading < 0 ? lines.length : cursor + nextHeading;
  let paragraphEnd = cursor;
  while (paragraphEnd < limit && lines[paragraphEnd].trim()) paragraphEnd += 1;
  lines.splice(paragraphEnd, 0, "", markdown, "");
  return lines.join("\n");
}
function sectionHasImage(article, anchor) {
  const target = normalizeImageAnchor(anchor);
  if (!target) return false;
  const lines = String(article || "").split("\n");
  const headingIndex = lines.findIndex((line) => {
    const match = line.match(/^#{2,6}\s+(.+)$/);
    if (!match) return false;
    const title = normalizeImageAnchor(match[1]);
    return title === target || title.includes(target) || target.includes(title);
  });
  if (headingIndex < 0) return false;
  const nextHeading = lines.slice(headingIndex + 1).findIndex((line) => /^#{1,6}\s+/.test(line));
  const end = nextHeading < 0 ? lines.length : headingIndex + 1 + nextHeading;
  return lines.slice(headingIndex + 1, end).some((line) => /!\[[^\]]*\]\([^)]*\)/.test(line));
}
function autoPlaceImages(article, results, items) {
  let next = String(article || "").trimEnd();
  const itemById = new Map(items.map((item) => [item.id, item]));
  let inserted = 0;
  const successful = results.filter((result) => result.ok && (result.articlePath || result.path));
  const cover = successful.find((result) => result.kind === "cover");
  const hasLeadingImage = /^\s*!\[[^\]]*\]\([^)]*\)/.test(next);
  if (cover && !hasLeadingImage && !next.includes(cover.articlePath || cover.path)) {
    next = imageMarkdown(cover, itemById.get(cover.id)) + (next ? "\n\n" + next : "");
    inserted += 1;
  }
  const inline = successful.filter((result) => result.kind !== "cover");
  inline.forEach((result, index) => {
    const item = itemById.get(result.id);
    const image = imageMarkdown(result, item);
    if (next.includes(result.articlePath || result.path)) return;
    const headings = headingLines(next);
    const explicitAnchor = result.anchor || item?.anchor || "";
    const fallbackAnchor = headings[index]?.title || "";
    if (sectionHasImage(next, explicitAnchor)) return;
    const before = next;
    next = insertImageAtAnchor(next, explicitAnchor, image);
    if (next === before && fallbackAnchor) next = insertImageAtAnchor(next, fallbackAnchor, image);
    if (next === before) next += "\n\n" + image;
    if (next !== before) inserted += 1;
  });
  return { article: next, inserted };
}
async function runImagePlan() {
  if (!state.folder) return toast("请先选择草稿", true);
  const button = $("#imagePlanButton"); button.disabled = true; button.textContent = "阅读文章中…";
  try {
    const result = await api("/api/images/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, title: $("#draftTitle").textContent, article: $("#articleEditor").value, brief: $("#briefEditor").value, sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value }) });
    renderImagePlan(result.plan);
    if (!state.assetLibrary) state.assetLibrary = (await api("/api/assets/library")).library;
    renderAssetPlan(result.assetPlan, state.assetLibrary);
    if (result.plan?.note) toast(result.plan.mode === "ai" ? "配图方案已生成" : result.plan.note);
    else toast("已根据文章生成封面和正文插图方案");
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "根据文章生成配图方案"; }
}
async function runAllDevtoImages() {
  if (!state.folder) return toast("请先选择草稿", true);
  const items = imagePlanItems();
  if (items.length < 2) return toast("请先生成至少两条配图方案", true);
  const button = $("#generateAllImagesButton");
  button.disabled = true;
  const startedAt = Date.now();
  const progressTimer = setInterval(() => { button.textContent = `并行生成中 ${Math.round((Date.now() - startedAt) / 1000)}s…`; }, 1000);
  button.textContent = "并行生成中 0s…";
  try {
    const result = await api("/api/images/devto/batch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, items: items.map((item) => ({ id: item.id, anchor: item.anchor, kind: item.kind, aspectRatio: item.ratio, prompt: item.prompt, alt: item.alt || item.label, coverTitle: item.kind === "cover" ? $("#draftTitle").textContent : "", referenceStyle: false, brandAssetId: item.kind === "cover" && state.assetPlan?.cover?.useCharacter ? state.assetPlan.cover.avatarAssetId : "" })) }) });
    const failed = (result.results || []).filter((item) => !item.ok);
    const placed = autoPlaceImages($("#articleEditor").value, result.results || [], items);
    if (placed.inserted) {
      $("#articleEditor").value = placed.article;
      updateWordCount();
      setSaveState("正在保存配图位置…");
      await saveDraft(true);
    }
    const stickers = await applyAssetPlan({ silent: true });
    toast(`已生成或复用 ${result.count}/${result.total} 张配图，插入 ${placed.inserted} 张配图和 ${stickers} 张表情${failed.length ? `，${failed.length} 张失败` : ""}`, Boolean(failed.length));
    const first = (result.results || []).find((item) => item.ok);
    if (first) {
      state.generatedImage = first;
      $("#generatedImagePreview").src = first.imageUrl + "&v=" + Date.now();
      $("#generatedImagePreview").alt = first.alt || "文章配图";
      $("#generatedImagePath").textContent = first.path || "已保存到当前草稿目录";
      $("#insertGeneratedImage").textContent = first.kind === "cover" ? "插入为文章封面" : "插入到正文光标处";
      $("#generatedImageResult").hidden = false;
    }
  } catch (error) { toast(error.message, true); }
  finally { clearInterval(progressTimer); button.disabled = false; button.textContent = "一键生成并插入配图"; }
}
async function runDevtoImage() {
  if (!state.folder) return toast("请先选择草稿", true);
  const prompt = $("#imagePrompt")?.value.trim();
  if (!prompt) return toast("请先生成或填写图片提示词", true);
  const kind = $("#imageUse")?.value === "cover" ? "cover" : "article";
  const aspectRatio = $("#imageAspectRatio")?.value || (kind === "cover" ? "16:9" : "4:3");
  const button = $("#generateImageButton"); button.disabled = true;
  const startedAt = Date.now();
  const progressTimer = setInterval(() => { button.textContent = `生成中 ${Math.round((Date.now() - startedAt) / 1000)}s…`; }, 1000);
  button.textContent = "生成中 0s…";
  try {
    const requestPrompt = prompt.includes(aspectRatio) ? prompt : `${prompt}\n画面比例：${aspectRatio}。`;
    const result = await api("/api/images/devto", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, prompt: requestPrompt, kind, alt: $("#imageAlt")?.value.trim(), aspectRatio, coverTitle: kind === "cover" ? $("#draftTitle").textContent : "", referenceStyle: false, brandAssetId: kind === "cover" && state.assetPlan?.cover?.useCharacter ? state.assetPlan.cover.avatarAssetId : "" }) });
    state.generatedImage = { ...result, kind, alt: $("#imageAlt")?.value.trim() || result.alt || (kind === "cover" ? "文章封面" : "文章配图") };
    $("#generatedImagePreview").src = result.imageUrl + "&v=" + Date.now();
    $("#generatedImagePreview").alt = state.generatedImage.alt;
    $("#generatedImagePath").textContent = result.path || "已保存到当前草稿目录";
    $("#insertGeneratedImage").textContent = kind === "cover" ? "插入为文章封面" : "插入到正文光标处";
    $("#generatedImageResult").hidden = false;
    toast(result.cached ? "已复用相同提示词的本地图片" : kind === "cover" ? "封面已生成并保存" : "正文插图已生成并保存");
  } catch (error) { toast(error.message, true); }
  finally { clearInterval(progressTimer); button.disabled = false; button.textContent = "生成图片"; }
}
function insertGeneratedImage() {
  if (!state.generatedImage?.path) return toast("还没有可插入的图片", true);
  const image = state.generatedImage;
  const markdown = `![${image.alt || (image.kind === "cover" ? "文章封面" : "文章配图")}](${image.articlePath || image.path})`;
  const editor = $("#articleEditor");
  if (image.kind === "cover") {
    const body = editor.value.replace(/^\s+/, "");
    editor.value = markdown + (body ? "\n\n" + body : "\n");
    editor.selectionStart = editor.selectionEnd = markdown.length;
  } else {
    const insertion = `\n\n${markdown}\n`;
    editor.setRangeText(insertion, editor.selectionStart, editor.selectionEnd, "end");
  }
  updateWordCount(); setSaveState("有未保存修改"); scheduleAutoSave(); toast(image.kind === "cover" ? "封面已插入正文开头" : "正文配图已插入光标位置");
}
async function runPreview({ keepOpen = false } = {}) {
  try { const result = await api("/api/draft/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, article: $("#articleEditor").value }) }); state.preview = result.html; $("#previewFrame").srcdoc = result.html; if (!keepOpen) openDrawer("preview"); toast("本地公众号预览已更新"); }
  catch (error) { toast(error.message, true); }
}
async function runRender() {
  if (!state.folder) return toast("请先选择草稿", true); const button = $("#renderButton"); button.disabled = true; button.textContent = "正在生成…";
  try {
    if (!await saveDraft(true)) throw new Error("草稿保存失败，未生成发布文件");
    const gate = await runPreflight({ silent: true });
    if (!gate) throw new Error("发布前检查失败，请重试");
    if (gate.status === "blocked") { toast("存在阻断项，请先补齐发布前检查", true); return; }
    if (gate.status === "review" && !window.confirm("发布前检查有提醒，仍要生成多平台文件吗？")) return;
    await api("/api/drafts/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, action: "render" }) });
    const channels = (state.overview?.channels || []).filter((item) => item.enabled).map((item) => item.id);
    await api("/api/distribute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, channels }) });
    await loadDraft(state.folder); toast("发布文件已生成，等待人工确认");
  }
  catch (error) { toast(error.message, true); } finally { button.disabled = false; button.textContent = "生成其他平台文件"; }
}
async function runPrompt() {
  if (!state.folder) return toast("请先选择草稿", true); try { const result = await api("/api/drafts/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, action: "prompt" }) }); state.prompt = result.prompt || result.draft?.prompt || state.draft?.prompt || ""; showModal("写作提示", `<pre class="prompt-box">${esc(state.prompt)}</pre>`); toast("写作提示已生成"); } catch (error) { toast(error.message, true); }
}
async function newDraft() { const title = window.prompt("新文章标题"); if (!title?.trim()) return; try { const result = await api("/api/drafts/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: title.trim() }) }); await loadOverview(); await loadDraft(result.folder); toast("新草稿已创建"); } catch (error) { toast(error.message, true); } }
function openPackage() {
  const outputs = state.draft?.manifest?.outputs || [];
  const body = outputs.length ? `<div class="package-list">${outputs.map((item) => `<div class="output-row"><span>${esc(item.label || item.channel)}</span><small>${esc(item.path || item.status || "待生成")}</small></div>`).join("")}</div><p class="muted">发布包仍需逐个平台人工预览、复制或上传。</p>` : "<p class='muted'>还没有发布包。请先完成事实核验，再点击“生成发布文件”。</p>";
  showModal("发布包", body);
}
async function saveChannelStatus(channel) {
  const select = document.querySelector(`.output-status[data-channel="${CSS.escape(channel)}"]`);
  if (!select) return;
  try { await api("/api/publish-record", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, channel, status: select.value }) }); await loadDraft(state.folder); toast("平台状态已登记"); }
  catch (error) { toast(error.message, true); }
}
async function saveChannelEdit(channel) {
  const field = document.querySelector(".output-edit[data-channel=\"" + CSS.escape(channel) + "\"]");
  if (!field) return;
  try {
    await api("/api/publish-edit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, channel, content: field.value }) });
    toast("已保存该平台的独立版本");
  } catch (error) { toast(error.message, true); }
}
async function retryChannel(channel) {
  try {
    await api("/api/publish-retry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder, channel }) });
    await loadDraft(state.folder);
    toast("已重置为待审核，可重新发布");
  } catch (error) { toast(error.message, true); }
}
async function uploadWechatDraft(button) {
  button.disabled = true; button.textContent = "上传中…";
  try {
    if (!await saveDraft(true)) throw new Error("草稿保存失败，未提交微信草稿");
    const result = await api("/api/wechat/draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.folder }) });
    await loadDraft(state.folder);
    toast(result.message || "微信公众号草稿已上传，请到后台确认");
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = button.id === "wechatPublishButton" ? "生成微信 HTML 并上传草稿" : "上传微信草稿"; }
}

function applyLeadToArticle(lead, label) {
  const text = String(lead || "").trim();
  if (!text) return toast("没有可应用的内容", true);
  const article = $("#articleEditor").value.trim();
  const heading = article.match(/^#\s+[^\n]+/m);
  if (heading) $("#articleEditor").value = article.slice(0, heading.index + heading[0].length) + "\n\n" + text + article.slice(heading.index + heading[0].length);
  else $("#articleEditor").value = text + (article ? "\n\n" + article : "");
  updateWordCount(); setSaveState("有未保存修改"); scheduleAutoSave(); hideModal(); toast(label + "已应用到正文");
}

function applyTitleToArticle(title) {
  const text = String(title || "").trim();
  if (!text) return toast("没有可应用的标题", true);
  const article = $("#articleEditor").value;
  if (/^#\s+[^\n]+/m.test(article)) $("#articleEditor").value = article.replace(/^#\s+[^\n]+/m, "# " + text);
  else $("#articleEditor").value = "# " + text + (article.trim() ? "\n\n" + article : "");
  updateWordCount(); setSaveState("有未保存修改"); scheduleAutoSave(); hideModal(); toast("标题已应用到正文");
}

function renderCandidateQuality(content) {
  const target = $("#candidateQuality"); if (!target) return;
  const text = String(content || ""); const body = splitArticle(text).body; const plain = body.replace(/[#>*`_\-\[\]()]/g, "").replace(/\s/g, ""); const headings = (body.match(/^##\s+\S+/gm) || []).length; const templateWords = ["本文将", "一文看懂", "全面解析", "在当今", "随着人工智能不断发展", "待补充", "这里可以填写"].filter((word) => body.includes(word));
  target.innerHTML = `<span>正文 ${plain.length} 字</span><span>${headings ? headings + " 个小标题" : "无小标题"}</span><span class="${templateWords.length ? "quality-warn" : "quality-pass"}">${templateWords.length ? "发现 " + templateWords.length + " 处套话" : "未发现明显套话"}</span>`;
}

$("#draftSelect").addEventListener("change", (event) => loadDraft(event.target.value)); $("#draftList").addEventListener("click", handleArticleListClick); $("#archiveList").addEventListener("click", handleArticleListClick); $("#saveButton").addEventListener("click", () => saveDraft()); $("#saveWorkflow").addEventListener("click", saveWorkflow); $("#reasonButton").addEventListener("click", runReasoning); $("#checkButton").addEventListener("click", runCheck); $("#previewButton").addEventListener("click", runPreview); $("#renderButton").addEventListener("click", runRender); $("#aiWriteButton").addEventListener("click", runAiWrite); $("#briefButton").addEventListener("click", runBrief); $("#titleButton").addEventListener("click", () => runAssist("title_summary")); $("#rewriteButton").addEventListener("click", () => runAssist("rewrite")); $("#humanizeButton")?.addEventListener("click", () => runAssist("humanize")); $("#generateImageButton")?.addEventListener("click", runDevtoImage); $("#insertGeneratedImage")?.addEventListener("click", insertGeneratedImage); $("#promptButton").addEventListener("click", runPrompt); $("#newDraft").addEventListener("click", newDraft); $("#openPackage").addEventListener("click", openPackage); $("#backHome").addEventListener("click", () => location.href = "/"); $("#closeModal").addEventListener("click", hideModal); $("#modalBackdrop").addEventListener("click", (event) => { if (event.target.id === "modalBackdrop") hideModal(); }); $("#modalBody").addEventListener("click", (event) => { const titleButton = event.target.closest(".apply-ai-title"); if (titleButton) return applyTitleToArticle(titleButton.dataset.title); if (event.target.id === "apply-ai-summary") return applyLeadToArticle(state.pendingTitleSummary?.summary, "摘要"); if (event.target.id === "apply-ai-opening") return applyLeadToArticle(state.pendingTitleSummary?.opening, "开头导语"); if (event.target.id === "applyBrief") { $("#briefEditor").value = state.pendingBrief || ""; setSaveState("有未保存修改"); selectFile("brief"); hideModal(); toast("选题简报已应用，请保存"); } }); $("#applyCandidate").addEventListener("click", async () => { if (!window.confirm("应用候选稿会替换当前正文，并自动保存一个版本。继续吗？")) return; const parts = splitArticle($("#candidateOutput").value); if (parts.frontmatter) state.frontmatter = parts.frontmatter; $("#articleEditor").value = parts.body; updateWordCount(); setSaveState("正在保存…"); const saved = await saveDraft(true); if (!saved) return; $("#candidatePanel").hidden = true; toast("候选稿已应用并保存，请继续核验"); }); $("#candidateOutput").addEventListener("input", () => renderCandidateQuality($("#candidateOutput").value)); $("#copyCandidate").addEventListener("click", async () => { await navigator.clipboard.writeText($("#candidateOutput").value); toast("候选稿已复制"); }); $("#openResearch").addEventListener("click", () => openDrawer("research")); $("#openAi").addEventListener("click", () => openDrawer("ai")); $("#openCheck").addEventListener("click", () => openDrawer("check")); $("#openPublish").addEventListener("click", () => openDrawer("publish")); $("#nextAi").addEventListener("click", () => openDrawer("ai")); $("#nextCheck").addEventListener("click", () => openDrawer("check")); $("#nextPreview").addEventListener("click", runPreview); $("#closeDrawer").addEventListener("click", closeDrawer); $("#drawerBackdrop").addEventListener("click", closeDrawer);
$("#wechatTopButton")?.addEventListener("click", () => openDrawer("publish")); $("#wechatPublishButton")?.addEventListener("click", (event) => uploadWechatDraft(event.currentTarget));
$("#wechatPreviewButton")?.addEventListener("click", runPreview);
$("#imagePlanButton")?.addEventListener("click", runImagePlan);
$("#assetPlanButton")?.addEventListener("click", runAssetPlan);
$("#applyAssetPlanButton")?.addEventListener("click", () => applyAssetPlan().catch((error) => toast(error.message, true)));
$("#brandAssetGrid")?.addEventListener("click", (event) => { const button = event.target.closest("[data-brand-asset]"); if (button) insertBrandAsset(button.dataset.brandAsset).catch((error) => toast(error.message, true)); });
$("#generateAllImagesButton")?.addEventListener("click", runAllDevtoImages);
$("#imageUse")?.addEventListener("change", (event) => {
  const ratio = $("#imageAspectRatio");
  if (!ratio) return;
  if (event.target.value === "cover" && ratio.value === "4:3") ratio.value = "16:9";
  if (event.target.value === "article" && ratio.value === "16:9") ratio.value = "4:3";
});
$$('.file-tab').forEach((tab) => tab.addEventListener("click", () => { selectFile(tab.dataset.file); if (tab.dataset.file === "article") closeDrawer(); }));
$("#briefEditor").addEventListener("input", () => { markPreflightStale(); setSaveState("有未保存修改"); scheduleAutoSave(); }); $("#articleEditor").addEventListener("input", () => { markPreflightStale(); updateWordCount(); $("#sidebarWordCount").textContent = $("#articleEditor").value.replace(/\s/g, "").length; setSaveState("有未保存修改"); scheduleAutoSave(); }); $("#sourcesEditor").addEventListener("input", () => { markPreflightStale(); renderSources(); $("#sidebarSourceCount").textContent = (( $("#sourcesEditor").value || "").match(/https?:\/\/[^\s)>]+/gi) || []).length; setSaveState("有未保存修改"); scheduleAutoSave(); }); $("#experimentEditor").addEventListener("input", () => { markPreflightStale(); setSaveState("有未保存修改"); scheduleAutoSave(); }); document.addEventListener("keydown", (event) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); saveDraft(); } if (event.key === "Escape") { hideModal(); closeDrawer(); } });
(async function init() { try { state.role = (await window.authReady)?.role; state.assetLibrary = (await api("/api/assets/library")).library; renderAssetLibrary(state.assetLibrary); await loadOverview(); await loadDraft(state.folder); selectFile("article"); } catch (error) { toast(error.message, true); } })();

