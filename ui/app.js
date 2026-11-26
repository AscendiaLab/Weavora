const state = { data: null, filter: "all", selectedFolder: "", selectedRevision: "", selectedItem: null, libraryTab: "topics", calendarFilter: "all", libraryQuery: "", activityFilter: "all", packageManifest: null, snapshotFolder: "", snapshotData: null };
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const time = (iso) => iso ? new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "—";
const date = (iso) => iso ? new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

function toast(message, error = false) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.toggle("error", error);
  node.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove("show"), 3200);
}

async function api(url, options = {}) {
  const response = await fetch(url, options);
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) throw new Error(result.error || "请求失败");
  return result;
}

function renderStats() {
  const { stats, generatedAt } = state.data;
  $("#statHotspots").textContent = stats.hotspots;
  $("#statDrafts").textContent = stats.drafts;
  $("#statSources").textContent = `${stats.activeSources}/${state.data.sources.length}`;
  $("#statTime").textContent = time(generatedAt);
  $("#statStatus").textContent = generatedAt ? "最近一次扫描" : "尚未扫描";
  $("#flowHotspots").textContent = stats.hotspots;
  $("#flowTriage").textContent = stats.triage || 0;
  $("#flowDrafts").textContent = String(stats.drafts || 0) + " / " + String(stats.verification || 0);
  $("#flowReady").textContent = stats.ready || 0;
  $("#flowPublished").textContent = stats.published || 0;
  $("#sourceQuickStatus").textContent = `${stats.activeSources}/${state.data.sources.length} 个来源已启用`;
  $("#todayLabel").textContent = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).replaceAll("/", ".");
  $("#footerTime").textContent = generatedAt ? `数据更新于 ${new Date(generatedAt).toLocaleString("zh-CN")}` : "等待第一次扫描";
}

async function renderOnboarding() {
  const card = $("#onboardingCard");
  if (!card) return;
  try {
    const result = await api("/api/onboarding");
    const checks = result.checks || [];
    const done = checks.filter((item) => item.done).length;
    card.hidden = result.complete;
    $("#onboardingProgress").textContent = done + " / " + checks.length;
    $("#onboardingBarFill").style.width = (checks.length ? Math.round(done / checks.length * 100) : 0) + "%";
    $("#onboardingNext").textContent = result.complete ? "基础配置已完成，可以开始写作。" : "下一步：" + (checks.find((item) => !item.done)?.label || result.nextAction);
    $("#onboardingChecks").innerHTML = checks.map((item) => "<span class=\"onboarding-check " + (item.done ? "done" : "") + "\">" + (item.done ? "✓ " : "") + esc(item.label) + "</span>").join("");
    const action = $("#onboardingAction");
    action.textContent = result.complete ? "打开写作台" : (checks.find((item) => !item.done)?.action || "继续设置");
    action.onclick = () => {
      const next = result.next;
      if (result.complete || next === "draft") openEditor(state.selectedFolder || "");
      else if (next === "profile") openDrawer("profileDrawer");
      else if (next === "sources") openDrawer("sourcesDrawer");
      else if (next === "ai") openDrawer("settingsDrawer");
      else if (next === "scan") scan();
    };
  } catch (error) { card.hidden = true; }
}

function tags(item) { return (item.matched || []).slice(0, 3).map((tag) => `<span class="topic-tag">${esc(tag)}</span>`).join(""); }

function renderHotspots() {
  const query = (state.query || "").trim().toLowerCase();
  const items = (state.data.hotspots || []).filter((item) => {
    const matchesFilter = state.filter === "all" || (item.matched || []).some((tag) => tag.toLowerCase().includes(state.filter.toLowerCase()));
    const matchesQuery = !query || `${item.title} ${item.sourceName} ${(item.matched || []).join(" ")}`.toLowerCase().includes(query);
    return matchesFilter && matchesQuery;
  });
  $("#resultCount").textContent = `${items.length} 条结果`;
  $("#hotspotList").innerHTML = items.length ? items.map((item, index) => `<article class="hotspot-item" data-hotspot-index="${index}"><span class="rank">${String(index + 1).padStart(2, "0")}</span><div><p class="hotspot-title">${safeExternalUrl(item.link) ? `<a href="${esc(safeExternalUrl(item.link))}" target="_blank" rel="noreferrer">${esc(item.title)}</a>` : esc(item.title)}</p><div class="hotspot-meta"><span class="source-tag">${esc(item.sourceName || "未知来源")}</span><span>·</span><span>${item.publishedAt ? time(item.publishedAt) : "最近"}</span>${tags(item)}</div></div><span class="score">${Number(item.score || 0).toFixed(1)}</span></article>`).join("") : '<div class="empty-state">没有匹配的热点。</div>';
  $$(".hotspot-item").forEach((row) => row.addEventListener("click", (event) => {
    if (event.target.closest("a")) return;
    openInspector(items[Number(row.dataset.hotspotIndex)]);
  }));
  if (items[0] && (!state.selectedItem || !items.includes(state.selectedItem))) openInspector(items[0]);
}

function renderHotspotDigest(digest) {
  if (!digest) return;
  const digestText = (item) => item && typeof item === "object" ? (item.title || item.text || item.content || item.detail || JSON.stringify(item)) : String(item ?? "");
  const list = (items) => items?.length ? "<ul>" + items.map((item) => "<li>" + esc(digestText(item)) + "</li>").join("") + "</ul>" : "<p>暂无。</p>";
  const note = digest.note ? "<small class=\"digest-note\">" + esc(digest.note) + "</small>" : "";
  $("#hotspotDigest").hidden = false;
  $("#hotspotDigest").innerHTML = "<div class=\"digest-head\"><strong>今日技术热点简报</strong><span>" + (digest.mode === "ai" ? "AI 整理" : "规则摘要") + "</span></div><p>" + esc(digest.overview || "") + "</p><div class=\"digest-columns\"><div><b>主要趋势</b>" + list(digest.trends) + "</div><div><b>可写角度</b>" + list(digest.angles) + "</div><div><b>需要核验</b>" + list(digest.watchlist) + "</div></div>" + note;
}

async function summarizeHotspots() {
  const button = $("#summarizeHotspots");
  button.disabled = true;
  button.textContent = "整理中…";
  try {
    const result = await api("/api/hotspots/summarize", { method: "POST" });
    renderHotspotDigest(result.digest);
    toast(result.digest.mode === "ai" ? "AI 热点简报已生成" : "已生成规则热点简报");
    await load();
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "生成 AI 简报"; }
}

function renderSearchResults() {
  const query = (state.query || "").trim().toLowerCase();
  const panel = $("#searchResults");
  if (!query) { panel.hidden = true; panel.innerHTML = ""; return; }
  const items = [];
  (state.data.hotspots || []).filter((item) => `${item.title} ${item.sourceName} ${(item.matched || []).join(" ")}`.toLowerCase().includes(query)).slice(0, 5).forEach((item) => items.push({ type: "hotspot", label: item.title, meta: item.sourceName || "热点", item }));
  (state.data.drafts || []).filter((draft) => `${draft.title} ${draft.name}`.toLowerCase().includes(query)).slice(0, 3).forEach((draft) => items.push({ type: "draft", label: draft.title, meta: "草稿", folder: draft.folder }));
  (state.data.sources || []).filter((source) => `${source.name} ${source.id}`.toLowerCase().includes(query)).slice(0, 3).forEach((source) => items.push({ type: "source", label: source.name, meta: source.provider || "来源", source }));
  panel.hidden = !items.length;
  panel.innerHTML = items.length ? items.map((result, index) => `<button class="search-result" data-search-index="${index}"><strong>${esc(result.label)}</strong><small>${esc(result.meta)}</small></button>`).join("") : '<div class="search-empty">没有匹配结果</div>';
  $$(".search-result").forEach((button) => button.addEventListener("click", () => {
    const result = items[Number(button.dataset.searchIndex)];
    panel.hidden = true;
    if (result.type === "hotspot") openInspector(result.item);
    if (result.type === "draft") { openEditor(result.folder); }
    if (result.type === "source") openDrawer("sourcesDrawer");
  }));
}

function openInspector(item) {
  if (!item) return;
  state.selectedItem = item;
  $("#inspectorTitle").textContent = item.title;
  $("#inspectorStatus").textContent = `${Number(item.score || 0).toFixed(1)} 分`;
  const ai = item.ai && !item.ai.error ? `<div class="ai-brief"><span>AI 编辑提示</span><strong>${esc(item.ai.summary || "已完成规则排序")}</strong>${item.ai.impact ? `<small>影响：${esc(item.ai.impact)}</small>` : ""}${item.ai.angle ? `<small>角度：${esc(item.ai.angle)}</small>` : ""}</div>` : "";
  $("#inspectorBody").innerHTML = `<div class="inspector-meta"><div><span>来源</span><strong>${esc(item.sourceName || "未知来源")}</strong></div><div><span>发布时间</span><strong>${item.publishedAt ? date(item.publishedAt) : "最近"}</strong></div><div><span>标签</span><strong>${(item.matched || []).slice(0, 4).map(esc).join(" · ") || "未分类"}</strong></div></div>${ai}${safeExternalUrl(item.link) ? `<a class="inspector-link" href="${esc(safeExternalUrl(item.link))}" target="_blank" rel="noreferrer">阅读原文 ↗</a>` : ""}<div class="inspector-actions"><button class="button primary inspector-create" data-title="${esc(item.title)}">把它建成草稿</button><button class="button ghost inspector-save">加入待评估</button></div>`;
  $(".inspector-create").addEventListener("click", () => createDraft(item.title, item));
  $(".inspector-save").addEventListener("click", () => saveTopic(item));
}

function renderDrafts() {
  const list = $("#draftList");
  if (!state.data.drafts.length) { list.innerHTML = '<div class="empty-state">还没有草稿。</div>'; return; }
  list.innerHTML = state.data.drafts.slice(0, 6).map((draft) => `<button class="draft-item" data-folder="${esc(draft.folder)}"><span class="draft-cover">${esc(draft.title.slice(0, 1))}</span><span class="draft-info"><strong>${esc(draft.title)}</strong><small>${esc(draft.name)} · ${draft.hasPackage ? "已有发布包" : "等待分发"}</small></span><span class="draft-state">${draft.hasPackage ? "已生成" : "草稿"}</span></button>`).join("");
  $$(".draft-item").forEach((button) => button.addEventListener("click", () => openEditor(button.dataset.folder)));
}

function renderActivity() {
  const allItems = state.data.activity || [];
  const items = state.activityFilter === "all" ? allItems : allItems.filter((item) => item.type === state.activityFilter);
  const mini = items.slice(0, 4);
  $("#activityMini").innerHTML = mini.length ? mini.map((item) => `<div class="activity-mini-row"><time>${date(item.at)}</time><span>${esc(item.message)}</span></div>`).join("") : '<div class="empty-state">还没有操作记录。</div>';
  $("#activityList").innerHTML = items.length ? items.map((item) => `<div class="activity-row"><span class="activity-time">${date(item.at)}</span><span class="activity-message">${esc(item.message)}</span><span class="activity-kind">${esc(item.type)}</span></div>`).join("") : '<div class="empty-state">没有匹配的操作记录。</div>';
  $("#activityFilter").value = state.activityFilter;
}

function renderSources() {
  const health = new Map((state.data.health || []).map((item) => [item.id, item]));
  $("#sourceManagerList").innerHTML = state.data.sources.map((source) => {
    const result = health.get(source.id);
    const status = !source.enabled ? "已停用" : result ? result.status === "ok" ? `${result.notModified ? "未变化" : "正常"} · ${result.count || 0} 条` : result.status === "stale" ? `缓存 · ${result.count || 0} 条` : result.status === "unavailable" ? "未安装适配器" : `失败 · ${result.count || 0} 条` : "尚未扫描";
    const detail = result?.error || (result?.cacheAgeMs ? `缓存于 ${Math.round(result.cacheAgeMs / 3600000)} 小时前` : "");
    return `<label class="source-manager-row" title="${esc(detail)}"><i class="source-health ${source.enabled && result?.status === "failed" ? "failed" : source.enabled && result?.status === "stale" ? "stale" : source.enabled && result?.status === "unavailable" ? "unavailable" : source.enabled ? "" : "off"}"></i><div><strong>${esc(source.name)}</strong><small>${esc(source.provider || "RSS")} · ${esc(status)}${detail ? " · " + esc(detail) : ""}</small></div><input class="source-toggle" type="checkbox" data-source-id="${esc(source.id)}" ${source.enabled ? "checked" : ""} aria-label="${source.enabled ? "停用" : "启用"}${esc(source.name)}"></label>`;
  }).join("");
  $$(".source-toggle").forEach((toggle) => { toggle.disabled = document.body.classList.contains("role-viewer"); toggle.addEventListener("change", () => toggleSource(toggle)); });
}

function renderEditorSelect() {
  const select = $("#editorDraftSelect");
  if (!state.data.drafts.length) { select.innerHTML = "<option value=''>暂无草稿</option>"; return; }
  if (!state.selectedFolder || !state.data.drafts.some((draft) => draft.folder === state.selectedFolder)) state.selectedFolder = state.data.drafts[0].folder;
  select.innerHTML = state.data.drafts.map((draft) => `<option value="${esc(draft.folder)}" ${draft.folder === state.selectedFolder ? "selected" : ""}>${esc(draft.title)}</option>`).join("");
}

function renderPackageSelect() {
  const select = $("#packageDraftSelect");
  if (!state.data.drafts.length) { select.innerHTML = "<option value=''>暂无草稿</option>"; return; }
  select.innerHTML = state.data.drafts.map((draft) => `<option value="${esc(draft.folder)}">${esc(draft.title)}</option>`).join("");
}

function renderLibrary() {
  const tab = state.libraryTab || "topics";
  if (tab === "topics") {
    const query = state.libraryQuery.toLowerCase();
    const topics = (state.data.topicItems || []).filter((item) => !query || `${item.title} ${item.sourceName}`.toLowerCase().includes(query));
    const labels = { triage: "待评估", accepted: "已接受", archived: "已归档" };
    $("#libraryList").innerHTML = topics.length ? topics.map((item, index) => `<div class="topic-board-row"><div class="topic-board-main"><strong>${esc(item.title)}</strong><small>${esc(item.sourceName || "未知来源")} · ${esc(item.recordedAt || "")}</small></div><span class="calendar-state ${item.status === "accepted" ? "ready" : item.status === "archived" ? "published" : ""}">${labels[item.status] || item.status}</span><div class="topic-board-actions"><button class="text-button topic-draft" data-index="${index}">建草稿</button><button class="text-button topic-accept" data-index="${index}">${item.status === "accepted" ? "恢复待评估" : "接受"}</button><button class="text-button topic-archive" data-index="${index}">归档</button></div></div>`).join("") : '<div class="empty-state">没有匹配选题。</div>';
    $$(".topic-draft").forEach((button) => button.addEventListener("click", () => { const item = topics[Number(button.dataset.index)]; createDraft(item.title, item); }));
    $$(".topic-accept").forEach((button) => button.addEventListener("click", () => updateTopicStatus(topics[Number(button.dataset.index)], topics[Number(button.dataset.index)].status === "accepted" ? "triage" : "accepted")));
    $$(".topic-archive").forEach((button) => button.addEventListener("click", () => updateTopicStatus(topics[Number(button.dataset.index)], "archived")));
    return;
  }
  const items = (state.data.library?.[tab] || []).filter((item) => {
    const query = state.libraryQuery.toLowerCase();
    return !query || `${item.name} ${item.path}`.toLowerCase().includes(query);
  });
  const icon = tab === "materials" ? "料" : tab === "published" ? "发" : tab === "drafts" ? "稿" : "题";
  $("#libraryList").innerHTML = items.length ? items.slice(0, 80).map((item) => `<button class="library-row" data-library-path="${esc(item.path)}" data-library-folder="${esc(item.folder || "")}"><span class="library-icon">${icon}</span><span class="library-info"><strong>${esc(item.name)}</strong><small>${esc(item.path)} · ${item.modifiedAt ? date(item.modifiedAt) : tab === "drafts" ? "可继续编辑" : ""}</small></span><span class="library-size">${item.bytes ? item.bytes + " B" : ""}</span></button>`).join("") : '<div class="empty-state">没有匹配文件。</div>';
  $$(".library-row").forEach((row) => row.addEventListener("click", () => {
    if (tab === "drafts" && row.dataset.libraryFolder) {
      openEditor(row.dataset.libraryFolder);
    } else previewLibraryFile(row.dataset.libraryPath);
  }));
}

async function updateTopicStatus(item, status) {
  try {
    await api("/api/topics/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: item.title, status }) });
    state.data.topicItems = await api("/api/topics").then((result) => result.items);
    renderLibrary();
    toast("选题状态已更新");
  } catch (error) { toast(error.message, true); }
}

function renderCalendar() {
  const filter = state.calendarFilter || "all";
  const labels = { draft: "草稿", triage: "待评估", verification: "核验", ready: "待分发", published: "已发布", reviewed: "已复盘" };
  const items = (state.data.calendar || []).filter((item) => filter === "all" || item.status === filter);
  $("#calendarList").innerHTML = items.length ? items.map((item) => `<div class="calendar-row"><span class="calendar-date">${esc(item.date)}</span><span class="calendar-title">${esc(item.title)}</span><span class="calendar-state ${esc(item.status)}">${esc(item.statusLabel || labels[item.status] || item.status)}</span>${item.folder ? `<button class="text-button calendar-open" data-folder="${esc(item.folder)}">打开</button>` : ""}</div>`).join("") : '<div class="empty-state">还没有内容安排。</div>';
  $$(".calendar-open").forEach((button) => button.addEventListener("click", () => openEditor(button.dataset.folder)));
}

function renderReview() {
  const review = state.data.review || {};
  $("#reviewPeriod").value = review.period || "";
  $("#reviewPublished").value = review.published || 0;
  $("#reviewReads").value = review.reads || 0;
  $("#reviewSaves").value = review.saves || 0;
  $("#reviewShares").value = review.shares || 0;
  $("#reviewFollowers").value = review.newFollowers || 0;
  $("#reviewNotes").value = review.notes || "";
  $("#reviewAuto").textContent = "系统已登记 " + (review.autoPublished || 0) + " 篇本月已发布内容，可与平台后台数据对照。";
  const publishedDrafts = (state.data.drafts || []).filter((draft) => draft.workflow?.status === "published" || draft.workflow?.status === "reviewed" || Object.values(draft.workflow?.channels || {}).some((item) => item?.status === "published"));
  const snapshotSelect = $("#reviewSnapshotDraft");
  if (snapshotSelect) {
    if (!state.snapshotFolder || !publishedDrafts.some((draft) => draft.folder === state.snapshotFolder)) state.snapshotFolder = publishedDrafts[0]?.folder || "";
    snapshotSelect.innerHTML = publishedDrafts.length ? publishedDrafts.map((draft) => `<option value="${esc(draft.folder)}" ${draft.folder === state.snapshotFolder ? "selected" : ""}>${esc(draft.title)}</option>`).join("") : "<option value=\"\">暂无已发布文章</option>";
    snapshotSelect.disabled = !publishedDrafts.length;
  }
  renderReviewSnapshots();
  updateReviewRate();
}

function renderReviewSnapshots() {
  const list = $("#reviewSnapshotList");
  const summary = $("#reviewSnapshotSummary");
  if (!list || !summary) return;
  const data = state.snapshotData;
  if (!state.snapshotFolder) {
    summary.textContent = "等待发布";
    list.innerHTML = '<div class="empty-state">先把文章登记为已发布，再录入 T+1/T+3/T+7 数据。</div>';
    return;
  }
  if (!data || data.folder !== state.snapshotFolder) {
    summary.textContent = "读取中…";
    list.innerHTML = '<div class="loading-state">正在读取文章级快照…</div>';
    return;
  }
  const captured = data.snapshots.filter((item) => item.status === "captured").length;
  summary.textContent = `${captured}/${data.snapshots.length} 已记录`;
  const stageLabel = (snapshot) => {
    if (snapshot.status === "captured") return "已记录";
    if (snapshot.targetAt && new Date(snapshot.targetAt).getTime() <= Date.now()) return "到期待填";
    return "待到期";
  };
  list.innerHTML = data.snapshots.map((snapshot) => `<article class="snapshot-row" data-snapshot-stage="${esc(snapshot.id)}"><div class="snapshot-row-head"><div><strong>${esc(snapshot.label)}</strong><small>目标日 ${esc(snapshot.targetAt ? new Date(snapshot.targetAt).toLocaleDateString("zh-CN") : "—")}</small></div><span class="snapshot-status ${snapshot.status === "captured" ? "captured" : snapshot.targetAt && new Date(snapshot.targetAt).getTime() <= Date.now() ? "due" : "pending"}">${stageLabel(snapshot)}</span></div><div class="snapshot-fields"><label>阅读<input class="text-input" data-snapshot-field="reads" type="number" min="0" value="${esc(snapshot.reads || 0)}"></label><label>点赞<input class="text-input" data-snapshot-field="likes" type="number" min="0" value="${esc(snapshot.likes || 0)}"></label><label>收藏<input class="text-input" data-snapshot-field="saves" type="number" min="0" value="${esc(snapshot.saves || 0)}"></label><label>转发<input class="text-input" data-snapshot-field="shares" type="number" min="0" value="${esc(snapshot.shares || 0)}"></label><label>评论<input class="text-input" data-snapshot-field="comments" type="number" min="0" value="${esc(snapshot.comments || 0)}"></label><label>新增关注<input class="text-input" data-snapshot-field="newFollowers" type="number" min="0" value="${esc(snapshot.newFollowers || 0)}"></label></div><div class="snapshot-row-footer"><input class="text-input" data-snapshot-field="notes" placeholder="记录标题表现、评论反馈或异常" value="${esc(snapshot.notes || "")}"><button class="button ${snapshot.status === "captured" ? "ghost" : "primary"} snapshot-save">${snapshot.status === "captured" ? "更新数据" : "保存快照"}</button></div></article>`).join("");
  if (document.body.classList.contains("role-viewer")) list.querySelectorAll("input").forEach((input) => { input.readOnly = true; });
  $$(".snapshot-save").forEach((button) => button.addEventListener("click", () => saveReviewSnapshot(button.closest(".snapshot-row"))));
}

async function loadReviewSnapshots(folder = state.snapshotFolder) {
  if (!folder) { state.snapshotData = null; renderReviewSnapshots(); return; }
  try {
    state.snapshotFolder = folder;
    state.snapshotData = await api(`/api/review/snapshots?folder=${encodeURIComponent(folder)}`);
    renderReviewSnapshots();
  } catch (error) { state.snapshotData = null; renderReviewSnapshots(); toast(error.message, true); }
}

async function saveReviewSnapshot(row) {
  if (!row || !state.snapshotFolder) return;
  const payload = { folder: state.snapshotFolder, stage: row.dataset.snapshotStage };
  row.querySelectorAll("[data-snapshot-field]").forEach((input) => { payload[input.dataset.snapshotField] = input.type === "number" ? Number(input.value || 0) : input.value; });
  const button = row.querySelector(".snapshot-save");
  button.disabled = true;
  try {
    const result = await api("/api/review/snapshots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    state.snapshotData = { ...state.snapshotData, snapshots: result.snapshots };
    renderReviewSnapshots();
    toast(`${row.dataset.snapshotStage.toUpperCase()} 复盘快照已保存`);
    await load();
  } catch (error) { toast(error.message, true); button.disabled = false; }
}

function updateReviewRate() {
  const reads = Number($("#reviewReads").value || 0), saves = Number($("#reviewSaves").value || 0), shares = Number($("#reviewShares").value || 0);
  $("#reviewRate").textContent = reads ? `收藏率 ${((saves / reads) * 100).toFixed(1)}% · 转发率 ${((shares / reads) * 100).toFixed(1)}%` : "填写数据后保存。";
}

function render() { renderStats(); renderHotspots(); renderDrafts(); renderActivity(); renderSources(); renderEditorSelect(); renderPackageSelect(); renderLibrary(); renderCalendar(); renderReview(); }

function openDrawer(id) {
  $$(".drawer").forEach((drawer) => { drawer.hidden = drawer.id !== id; });
  $("#drawerBackdrop").hidden = false;
  $("body").classList.add("drawer-open");
  if (id === "packageDrawer") loadPackage();
  if (id === "editorDrawer" && state.selectedFolder) loadDraft(state.selectedFolder);
  if (id === "settingsDrawer") loadSettings();
  if (id === "profileDrawer") loadProfile();
  if (id === "reviewDrawer") loadReviewSnapshots();
}
function openEditor(folder) {
  if (folder) location.href = "/editor.html?folder=" + encodeURIComponent(folder);
  else location.href = "/editor.html";
}
function closeDrawers() { $$(".drawer").forEach((drawer) => { drawer.hidden = true; }); $("#drawerBackdrop").hidden = true; $("body").classList.remove("drawer-open"); }

async function load() {
  try { state.data = await api("/api/overview"); render(); await renderOnboarding(); if (state.data.hotspotDigest) renderHotspotDigest(state.data.hotspotDigest); }
  catch (error) { toast(error.message, true); $("#hotspotList").innerHTML = '<div class="empty-state">工作台数据暂时不可用。</div>'; }
}

async function scan() {
  const button = $("#scanButton"); button.disabled = true; button.textContent = "正在扫描…";
  try { const result = await api("/api/hotspots/scan", { method: "POST" }); toast(`扫描完成，发现 ${result.count} 条热点`); await load(); }
  catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v4m0 10v4M3 12h4m10 0h4M5.6 5.6l2.8 2.8m7.2 7.2 2.8 2.8m0-12.8-2.8 2.8m-7.2 7.2-2.8 2.8"/></svg>刷新来源'; }
}

async function createDraft(title, source = {}) {
  if (!title) return;
  try { const result = await api("/api/drafts/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, link: source.link || "", sourceName: source.sourceName || "", summary: source.summary || "" }) }); state.selectedFolder = result.folder; openEditor(result.folder); }
  catch (error) { toast(error.message, true); }
}

async function saveTopic(item) {
  try { await api("/api/topics/triage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: item.title, link: item.link, sourceName: item.sourceName }) }); toast("已加入待评估选题"); await load(); }
  catch (error) { toast(error.message, true); }
}

async function loadDraft(folder) {
  if (!folder) return;
  try {
    const result = await api(`/api/draft?folder=${encodeURIComponent(folder)}`);
    state.selectedFolder = folder;
    state.selectedRevision = result.revision;
    $("#articleEditor").value = result.article || "";
    $("#sourcesEditor").value = result.sources || "";
    $("#experimentEditor").value = result.experiment || "";
    $("#draftStatusSelect").value = result.workflow?.status || "draft";
    $("#draftSchedule").value = (result.workflow?.scheduledAt || "").slice(0, 10);
    $("#workflowNotes").value = result.workflow?.notes || "";
    $("#editorStatus").textContent = `${result.title} · ${result.workflowLabels?.[result.workflow?.status] || "草稿"}${result.prompt ? " · 已有写作提示" : ""}${result.manifest ? ` · 已生成 ${result.manifest.outputs?.length || 0} 个发布包` : ""}`;
    if (result.reasoning) renderReasoning(result.reasoning);
    renderEditorSelect();
  } catch (error) { toast(error.message, true); }
}

async function saveWorkflow() {
  if (!state.selectedFolder) return toast("请先选择一篇草稿", true);
  try {
    const result = await api("/api/drafts/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.selectedFolder, status: $("#draftStatusSelect").value, scheduledAt: $("#draftSchedule").value, notes: $("#workflowNotes").value }) });
    state.data.drafts = state.data.drafts.map((draft) => draft.folder === state.selectedFolder ? { ...draft, workflow: result.workflow } : draft);
    await load();
    await loadDraft(state.selectedFolder);
    toast("内容状态已更新");
  } catch (error) { toast(error.message, true); }
}

async function saveDraft() {
  if (!state.selectedFolder) return toast("请先选择一篇草稿", true);
  try { const result = await api("/api/drafts/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.selectedFolder, revision: state.selectedRevision, article: $("#articleEditor").value, sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value }) }); state.selectedRevision = result.draft.revision; toast("草稿已保存"); await load(); return true; }
  catch (error) { toast(error.message, true); return false; }
}

async function draftAction(action) {
  if (!state.selectedFolder) return toast("请先选择一篇草稿", true);
  try { if (!await saveDraft()) return; const result = await api("/api/drafts/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.selectedFolder, action }) }); await loadDraft(state.selectedFolder); toast(action === "prompt" ? "写作提示已生成" : `公众号预览已生成：${result.path}`); }
  catch (error) { toast(error.message, true); }
}

async function requestPreviewHtml() {
  if (!state.selectedFolder) throw new Error("请先选择一篇草稿");
  const result = await api("/api/draft/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folder: state.selectedFolder, article: $("#articleEditor").value })
  });
  state.previewHtml = result.html;
  return result.html;
}

async function previewDraft() {
  try {
    const html = await requestPreviewHtml();
    $("#articlePreview").srcdoc = html;
    $("#localPreviewPanel").hidden = false;
    toast("本地预览已更新");
  } catch (error) { toast(error.message, true); }
}

async function openPreviewWindow() {
  const popup = window.open("about:blank", "_blank");
  if (!popup) return toast("浏览器拦截了新窗口，请允许本地工作台打开窗口", true);
  try {
    const html = await requestPreviewHtml();
    popup.document.open();
    popup.document.write(html);
    popup.document.close();
    popup.focus();
  } catch (error) {
    popup.close();
    toast(error.message, true);
  }
}

async function aiWriteDraft() {
  if (!state.selectedFolder) return toast("请先选择一篇草稿", true);
  const button = $("#aiWriteDraft");
  button.disabled = true;
  button.textContent = "AI 写作中…";
  try {
    const result = await api("/api/drafts/ai-write", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: state.selectedFolder }) });
    $("#aiDraftOutput").value = result.content || "";
    $("#aiDraftPanel").hidden = false;
    toast("AI 初稿已生成，请确认后应用");
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "让 AI 写初稿"; }
}

function applyAiDraft() {
  const content = $("#aiDraftOutput").value.trim();
  if (!content) return toast("没有可应用的 AI 草稿", true);
  $("#articleEditor").value = content;
  $("#editorStatus").textContent = "AI 初稿已放入编辑区，保存前请核验事实和引用。";
  $("#localPreviewPanel").hidden = true;
  toast("AI 初稿已放入正文，尚未保存");
}

async function copyAiDraft() {
  const content = $("#aiDraftOutput").value;
  if (!content) return toast("没有可复制的 AI 草稿", true);
  try {
    await navigator.clipboard.writeText(content);
    toast("AI 草稿已复制");
  } catch (error) { toast("复制失败，请手动选择文本", true); }
}

async function checkDraft() {
  if (!state.selectedFolder) return toast("请先选择一篇草稿", true);
  const button = $("#checkDraft");
  button.disabled = true;
  button.textContent = "核验中…";
  try {
    const result = await api("/api/drafts/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder: state.selectedFolder, article: $("#articleEditor").value, sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value })
    });
    const labels = { pass: "通过", warn: "需注意", error: "缺失" };
    $("#factCheckPanel").hidden = false;
    $("#factCheckSummary").textContent = result.report.score + " 分 · " + (result.report.status === "ready" ? "可以进入下一步" : result.report.status === "review" ? "建议继续核验" : "存在必补项目");
    $("#factCheckList").innerHTML = result.report.checks.map((check) => {
      const icon = check.status === "pass" ? "✓" : check.status === "warn" ? "!" : "×";
      return "<div class=\"fact-check-row " + check.status + "\"><span class=\"fact-check-icon\">" + icon + "</span><span><strong>" + esc(check.label) + "</strong><small>" + esc(labels[check.status]) + " · " + esc(check.detail) + "</small></span></div>";
    }).join("");
    toast("文章核验完成");
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "事实核验"; }
}

function renderReasoning(reasoning) {
  const list = (selector, items) => {
    $(selector).innerHTML = (items || []).length ? "<ul>" + items.map((item) => "<li>" + esc(item) + "</li>").join("") + "</ul>" : "<p class=\"muted-copy\">暂无</p>";
  };
  $("#reasoningPanel").hidden = false;
  $("#reasoningMode").textContent = reasoning.mode === "ai" ? "AI 推理" : "规则推理";
  $("#reasoningThesis").textContent = reasoning.thesis || "";
  list("#reasoningFacts", reasoning.facts);
  list("#reasoningAssumptions", reasoning.assumptions);
  list("#reasoningCounterpoints", reasoning.counterpoints);
  list("#reasoningOutline", reasoning.outline);
  list("#reasoningQuestions", reasoning.questions);
  list("#reasoningRisks", reasoning.risks);
  $("#reasoningRecommendation").textContent = "下一步建议： " + (reasoning.recommendation || "");
  if (reasoning.note) $("#reasoningRecommendation").textContent += " " + reasoning.note;
}

async function reasonDraft() {
  if (!state.selectedFolder) return toast("请先选择一篇草稿", true);
  const button = $("#reasonDraft");
  button.disabled = true;
  button.textContent = "推理中…";
  try {
    const result = await api("/api/drafts/reason", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder: state.selectedFolder, article: $("#articleEditor").value, sources: $("#sourcesEditor").value, experiment: $("#experimentEditor").value })
    });
    renderReasoning(result.reasoning);
    toast(result.reasoning.mode === "ai" ? "AI 编辑推理已完成" : "已生成规则推理报告");
    await load();
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "AI 深度推理"; }
}

async function toggleSource(toggle) {
  try { const result = await api("/api/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: toggle.dataset.sourceId, enabled: toggle.checked }) }); const source = state.data.sources.find((item) => item.id === result.source.id); if (source) source.enabled = result.source.enabled; renderStats(); renderSources(); toast(`${result.source.enabled ? "已启用" : "已停用"} ${result.source.name}`); }
  catch (error) { toggle.checked = !toggle.checked; toast(error.message, true); }
}

async function addSource(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const result = await api("/api/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "add",
        name: $("#sourceName").value.trim(),
        url: $("#sourceUrl").value.trim(),
        tags: $("#sourceTags").value.trim(),
        trust: Number($("#sourceTrust").value || 3),
        maxItems: Number($("#sourceMaxItems").value || 50)
      })
    });
    form.reset();
    $("#sourceTrust").value = "3";
    $("#sourceMaxItems").value = "50";
    await load();
    toast("已添加来源：" + result.source.name);
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}

async function previewLibraryFile(filePath) {
  try {
    const result = await api(`/api/library/file?path=${encodeURIComponent(filePath)}`);
    $("#libraryPreview").hidden = false;
    $("#libraryPreview").textContent = result.content.slice(0, 16000);
  } catch (error) { toast(error.message, true); }
}

function renderPublishOutputs() {
  const outputs = state.packageManifest?.outputs || [];
  const statuses = { ready_for_review: "待审核", scheduled: "已排期", draft_uploaded: "微信草稿已上传", published: "已发布", failed: "失败", skipped: "跳过" };
  $("#publishOutputs").innerHTML = outputs.length ? outputs.map((output) => `<div class="publish-output" data-channel="${esc(output.channel)}"><div class="publish-output-head"><strong>${esc(output.label)}</strong><span class="calendar-state ${(output.status === "published" || output.status === "draft_uploaded") ? "published" : output.status === "failed" ? "failed" : "ready"}">${statuses[output.status] || output.status}</span></div><div class="publish-output-fields"><select class="select publish-status"><option value="ready_for_review" ${output.status === "ready_for_review" ? "selected" : ""}>待审核</option><option value="scheduled" ${output.status === "scheduled" ? "selected" : ""}>已排期</option><option value="draft_uploaded" ${output.status === "draft_uploaded" ? "selected" : ""}>微信草稿已上传</option><option value="published" ${output.status === "published" ? "selected" : ""}>已发布</option><option value="failed" ${output.status === "failed" ? "selected" : ""}>失败</option><option value="skipped" ${output.status === "skipped" ? "selected" : ""}>跳过</option></select><input class="text-input publish-url" placeholder="发布链接（可选）" value="${esc(output.url || "")}"><button class="button ghost publish-save">保存</button></div>${output.channel === "wechat" ? `<button class="button primary wechat-upload" type="button">上传到公众号草稿箱</button>` : ""}${output.manualStep ? `<small class="publish-help">${esc(output.manualStep)}</small>` : ""}</div>`).join("") : '<div class="empty-state">生成发布包后逐个平台登记状态。</div>';
  $$(".publish-save").forEach((button) => button.addEventListener("click", () => savePublishRecord(button.closest(".publish-output"))));
  $$(".wechat-upload").forEach((button) => button.addEventListener("click", () => uploadWechatDraft(button.closest(".publish-output"))));
}

async function savePublishRecord(row) {
  const folder = $("#packageDraftSelect").value;
  if (!folder) return toast("请先选择草稿", true);
  try {
    const result = await api("/api/publish-record", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, channel: row.dataset.channel, status: row.querySelector(".publish-status").value, url: row.querySelector(".publish-url").value.trim() }) });
    state.packageManifest = result.manifest;
    renderPublishOutputs();
    await load();
    $("#packageDraftSelect").value = folder;
    await loadPackage();
    toast("平台发布状态已保存");
  } catch (error) { toast(error.message, true); }
}

async function uploadWechatDraft(row) {
  const folder = $("#packageDraftSelect").value;
  if (!folder) return toast("请先选择草稿", true);
  const button = row.querySelector(".wechat-upload");
  button.disabled = true; button.textContent = "上传中…";
  try {
    const result = await api("/api/wechat/draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder }) });
    toast(result.message || "微信公众号草稿已上传，请到后台确认");
    await loadPackage();
    await load();
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "上传到公众号草稿箱"; }
}

async function loadPackage() {
  const folder = $("#packageDraftSelect").value;
  if (!folder) return;
  try {
    const result = await api(`/api/package?folder=${encodeURIComponent(folder)}`);
    state.packageManifest = result.manifest;
    renderPublishOutputs();
    const files = result.files || [];
    $("#packagePreview").hidden = true;
    $("#packageFiles").innerHTML = files.length ? files.map((file) => `<div class="package-file"><span>${esc(file.name)}</span><small>${file.bytes} B</small><button class="text-button package-view" data-name="${esc(file.name)}">查看</button></div>`).join("") : '<div class="empty-state">还没有发布包。</div>';
    $$(".package-view").forEach((button) => button.addEventListener("click", () => { const file = files.find((item) => item.name === button.dataset.name); if (!file) return; $("#packagePreview").hidden = false; $("#packagePreview").textContent = file.content.slice(0, 10000); }));
  } catch (error) { toast(error.message, true); }
}

async function generatePackage() {
  const folder = $("#packageDraftSelect").value;
  if (!folder) return toast("请先选择草稿", true);
  try { const channels = state.data.channels.filter((channel) => channel.enabled).map((channel) => channel.id); const result = await api("/api/distribute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder, channels }) }); toast(`已生成 ${result.outputs.length} 个发布包`); await loadPackage(); await load(); }
  catch (error) { toast(error.message, true); }
}

async function saveReview() {
  try { const review = { period: $("#reviewPeriod").value || new Date().toISOString().slice(0, 7), published: Number($("#reviewPublished").value || 0), reads: Number($("#reviewReads").value || 0), saves: Number($("#reviewSaves").value || 0), shares: Number($("#reviewShares").value || 0), newFollowers: Number($("#reviewFollowers").value || 0), notes: $("#reviewNotes").value }; const result = await api("/api/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(review) }); state.data.review = result.review; renderReview(); toast("本月复盘已保存"); }
  catch (error) { toast(error.message, true); }
}

async function loadSettings() {
  try {
    const result = await api("/api/settings");
    const settings = result.settings;
    $("#settingsBaseUrl").value = settings.baseUrl || "";
    $("#settingsModel").value = settings.model || "";
    $("#settingsWireApi").value = settings.wireApi === "responses" ? "responses" : "chat_completions";
    $("#settingsApiKey").value = "";
    $("#settingsClearKey").checked = false;
    $("#settingsLookback").value = settings.lookbackHours || 24;
    $("#settingsHotspotLimit").value = settings.hotspotLimit || 20;
    $("#settingsAiLimit").value = settings.aiLimit || 8;
    $("#settingsAiStatus").textContent = settings.aiConfigured ? "API Key 已配置" : "未配置 API Key";
    $("#devtoCookie").value = "";
    $("#devtoCsrfToken").value = "";
    $("#devtoEndpoint").value = settings.devtoImage?.endpoint || "https://dev.to/ai_image_generations";
    $("#devtoClearCredentials").checked = false;
    $("#devtoImageStatus").textContent = settings.devtoImage?.configured ? "会话已配置" : "未配置";
    $("#settingsStatus").textContent = "当前接口：" + (settings.provider === "sub2api" ? "Sub2API" : "OpenAI 兼容接口");
    await loadWechatSettings();
  } catch (error) { toast(error.message, true); }
}

async function loadWechatSettings() {
  try {
    const result = await api("/api/wechat/settings");
    const settings = result.settings || {};
    $("#wechatAppId").value = "";
    $("#wechatAppSecret").value = "";
    $("#wechatAuthor").value = settings.author || "";
    $("#wechatSourceUrl").value = settings.sourceUrl || "";
    $("#wechatThumbMediaId").value = "";
    $("#wechatThumbPath").value = settings.thumbPath || "";
    $("#wechatClearSecret").checked = false;
    $("#wechatAiStatus").textContent = settings.configured ? "凭证已配置" : "未配置";
    $("#wechatStatus").textContent = settings.configured ? "AppID " + (settings.appId || "已配置") + " · " + (settings.thumbMediaId ? "已配置封面" : settings.hasThumbPath ? "使用项目封面" : "尚未配置封面") : "需要 AppID、AppSecret 和封面 media_id";
  } catch (error) { $("#wechatStatus").textContent = error.message; }
}

async function saveWechatSettings() {
  const button = $("#saveWechat");
  button.disabled = true;
  try {
    const result = await api("/api/wechat/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        appId: $("#wechatAppId").value.trim(),
        appSecret: $("#wechatAppSecret").value,
        author: $("#wechatAuthor").value.trim(),
        sourceUrl: $("#wechatSourceUrl").value.trim(),
        thumbMediaId: $("#wechatThumbMediaId").value.trim(),
        thumbPath: $("#wechatThumbPath").value.trim(),
        clearAppSecret: $("#wechatClearSecret").checked
      })
    });
    $("#wechatAppId").value = "";
    $("#wechatAppSecret").value = "";
    $("#wechatThumbMediaId").value = "";
    $("#wechatClearSecret").checked = false;
    $("#wechatAiStatus").textContent = result.settings.configured ? "凭证已配置" : "未配置";
    $("#wechatStatus").textContent = result.settings.configured ? "公众号配置已保存，可测试凭证。" : "配置已清空。";
    toast("微信公众号配置已保存");
  } catch (error) { $("#wechatStatus").textContent = error.message; toast(error.message, true); }
  finally { button.disabled = false; }
}

async function testWechat() {
  const button = $("#testWechat");
  button.disabled = true; button.textContent = "测试中…";
  try {
    const result = await api("/api/wechat/test", { method: "POST" });
    $("#wechatStatus").textContent = result.message + (result.expiresIn ? " · token 有效期约 " + result.expiresIn + " 秒" : "");
    toast("微信公众号凭证有效");
  } catch (error) { $("#wechatStatus").textContent = error.message; toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "测试公众号凭证"; }
}

async function loadModels() {
  const button = $("#loadModels");
  if (!button) return;
  button.disabled = true; button.textContent = "读取中…";
  try {
    const result = await api("/api/models");
    const select = $("#settingsModelList");
    select.innerHTML = "<option value=\"\">选择已发现模型</option>" + (result.models || []).map((item) => "<option value=\"" + esc(item.id) + "\">" + esc(item.id) + (item.ownedBy ? " · " + esc(item.ownedBy) : "") + "</option>").join("");
    select.hidden = !(result.models || []).length;
    select.onchange = () => { if (select.value) $("#settingsModel").value = select.value; };
    $("#settingsStatus").textContent = result.models?.length ? "已读取 " + result.models.length + " 个模型，可从下方选择。" : (result.message || "没有返回可用模型");
  } catch (error) { $("#settingsStatus").textContent = error.message; toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "读取模型目录"; }
}

async function loadProfile() {
  try {
    const result = await api("/api/profile");
    const profile = result.profile || {};
    $("#profileBrandName").value = profile.brandName || "";
    $("#profileAuthorName").value = profile.authorName || "";
    $("#profilePositioning").value = profile.positioning || "";
    $("#profileAudience").value = profile.audience || "";
    $("#profileTone").value = profile.tone || "";
    $("#profilePillars").value = (profile.pillars || []).join(", ");
    $("#profileForbidden").value = (profile.forbidden || []).join(", ");
    $("#profileCta").value = profile.defaultCta || "";
    $("#profileStatus").textContent = "当前画像会作为 AI 写作上下文。";
    await loadStyleLab();
  } catch (error) { toast(error.message, true); }
}

function renderStyleLab(data) {
  const profile = data?.profile || {};
  const corpus = data?.corpus || null;
  const status = $("#styleLabStatus");
  const meta = $("#styleLabMeta");
  const rules = $("#styleLabRules");
  if (!status || !meta || !rules) return;
  status.textContent = corpus ? `${profile.name || "已建立"}` : "尚未分析";
  const updated = profile.generatedAt ? new Date(profile.generatedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  const failures = corpus?.feedReport?.failures?.length || 0;
  meta.textContent = corpus ? `${profile.corpus?.total || corpus.samples || 0} 份样本 · 原创 ${profile.corpus?.authorVoice || profile.corpus?.author || 0} · 公开参考 ${profile.corpus?.publicReference || 0}${failures ? ` · ${failures} 个来源失败，已回退` : ""}${updated ? ` · 更新 ${updated}` : ""}` : "建议先积累几篇原创草稿";
  rules.innerHTML = (profile.rules || []).slice(0, 5).map((rule) => `<div class="style-lab-rule">${esc(rule)}</div>`).join("");
}

async function loadStyleLab() {
  try { renderStyleLab(await api("/api/style/status")); }
  catch (error) { if ($("#styleLabStatus")) $("#styleLabStatus").textContent = error.message; }
}

async function learnStyle() {
  const button = $("#learnStyleButton");
  if (!button) return;
  button.disabled = true; button.textContent = "抓取与分析中…";
  try {
    const result = await api("/api/style/learn", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ maxPublic: 120, includeAuthor: true }) });
    renderStyleLab(result);
    toast(result.message || "Weavora风格档案已更新");
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = "抓取并更新风格"; }
}

async function saveProfile(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const result = await api("/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        brandName: $("#profileBrandName").value.trim(),
        authorName: $("#profileAuthorName").value.trim(),
        positioning: $("#profilePositioning").value.trim(),
        audience: $("#profileAudience").value.trim(),
        tone: $("#profileTone").value.trim(),
        pillars: $("#profilePillars").value.split(",").map((item) => item.trim()).filter(Boolean),
        forbidden: $("#profileForbidden").value.split(",").map((item) => item.trim()).filter(Boolean),
        defaultCta: $("#profileCta").value.trim()
      })
    });
    $("#profileStatus").textContent = "品牌档案已保存，新的 AI 操作会使用最新画像。";
    toast("品牌档案已保存");
    return result.profile;
  } catch (error) {
    $("#profileStatus").textContent = error.message;
    toast(error.message, true);
  } finally { button.disabled = false; }
}

async function saveSettings(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const result = await api("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: $("#settingsBaseUrl").value.trim(),
        model: $("#settingsModel").value.trim(),
        wireApi: $("#settingsWireApi").value,
        apiKey: $("#settingsApiKey").value,
        clearApiKey: $("#settingsClearKey").checked,
        devtoEndpoint: $("#devtoEndpoint").value.trim(),
        devtoCookie: $("#devtoCookie").value,
        devtoCsrfToken: $("#devtoCsrfToken").value,
        clearDevtoCookie: $("#devtoClearCredentials").checked,
        clearDevtoCsrfToken: $("#devtoClearCredentials").checked,
        lookbackHours: Number($("#settingsLookback").value || 24),
        hotspotLimit: Number($("#settingsHotspotLimit").value || 20),
        aiLimit: Number($("#settingsAiLimit").value || 8)
      })
    });
    $("#settingsApiKey").value = "";
    $("#settingsClearKey").checked = false;
    $("#devtoCookie").value = "";
    $("#devtoCsrfToken").value = "";
    $("#devtoClearCredentials").checked = false;
    $("#devtoImageStatus").textContent = result.settings.devtoImage?.configured ? "会话已配置" : "未配置";
    $("#settingsAiStatus").textContent = result.settings.aiConfigured ? "API Key 已配置" : "未配置 API Key";
    $("#settingsStatus").textContent = "配置已保存，下一次扫描和 AI 操作会使用新设置。";
    toast("API 与热点配置已保存");
    await load();
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}

async function testSettings() {
  const button = $("#testSettings");
  button.disabled = true;
  button.textContent = "测试中…";
  try {
    const result = await api("/api/settings/test", { method: "POST" });
    $("#settingsStatus").textContent = result.message + (result.modelCount == null ? "" : " · 可用模型 " + result.modelCount + " 个");
    toast("API 连接成功");
  } catch (error) {
    $("#settingsStatus").textContent = error.message;
    toast(error.message, true);
  } finally { button.disabled = false; button.textContent = "测试连接"; }
}

function applyApiPreset(name) {
  if (name === "sub2api") {
    $("#settingsBaseUrl").value = "https://goupiti.chendahuang.top/v1";
    $("#settingsModel").value = "deepseek-v4.1-flash";
    $("#settingsWireApi").value = "responses";
    $("#settingsStatus").textContent = "已填入 Sub2API DeepSeek 预设，请输入 API Key 后保存。";
  } else {
    $("#settingsBaseUrl").value = "https://api.openai.com/v1";
    $("#settingsModel").value = "gpt-4o-mini";
    $("#settingsWireApi").value = "chat_completions";
    $("#settingsStatus").textContent = "已填入 OpenAI 预设，请输入 API Key 后保存。";
  }
}

function openNewDraft() { openEditor(""); }

$("#scanButton").addEventListener("click", scan);
$("#refreshButton").addEventListener("click", load);
$("#globalSearch").addEventListener("input", (event) => { state.query = event.target.value; renderHotspots(); renderSearchResults(); });
$("#summarizeHotspots").addEventListener("click", summarizeHotspots);
$("#newDraftButton").addEventListener("click", openNewDraft);
$("#saveDraft").addEventListener("click", saveDraft);
$("#saveWorkflow").addEventListener("click", saveWorkflow);
$("#promptDraft").addEventListener("click", () => draftAction("prompt"));
$("#aiWriteDraft").addEventListener("click", aiWriteDraft);
$("#checkDraft").addEventListener("click", checkDraft);
$("#reasonDraft").addEventListener("click", reasonDraft);
$("#previewDraft").addEventListener("click", previewDraft);
$("#openPreview").addEventListener("click", openPreviewWindow);
$("#applyAiDraft").addEventListener("click", applyAiDraft);
$("#copyAiDraft").addEventListener("click", copyAiDraft);
$("#renderDraft").addEventListener("click", () => draftAction("render"));
$("#createDraft").addEventListener("click", () => { const input = $("#newDraftTitle"); const title = input.value.trim(); if (!title) return toast("请输入新文章标题", true); input.value = ""; createDraft(title); });
$("#editorDraftSelect").addEventListener("change", (event) => { state.selectedFolder = event.target.value; loadDraft(state.selectedFolder); });
$("#packageDraftSelect").addEventListener("change", loadPackage);
$("#generatePackage").addEventListener("click", generatePackage);
$("#saveReview").addEventListener("click", saveReview);
$("#reviewSnapshotDraft").addEventListener("change", (event) => loadReviewSnapshots(event.target.value));
$("#refreshReviewSnapshots").addEventListener("click", () => loadReviewSnapshots());
$("#settingsForm").addEventListener("submit", saveSettings);
$("#profileForm").addEventListener("submit", saveProfile);
$("#learnStyleButton")?.addEventListener("click", learnStyle);
$("#testSettings").addEventListener("click", testSettings);
$("#saveWechat").addEventListener("click", saveWechatSettings);
$("#testWechat").addEventListener("click", testWechat);
$("#loadModels").addEventListener("click", loadModels);
$$("[data-api-preset]").forEach((button) => button.addEventListener("click", () => applyApiPreset(button.dataset.apiPreset)));
$("#sourceAddForm").addEventListener("submit", addSource);
$("#exportReview").addEventListener("click", () => { window.open("/api/review/export?period=" + encodeURIComponent($("#reviewPeriod").value || ""), "_blank", "noopener"); });
["#reviewReads", "#reviewSaves", "#reviewShares"].forEach((id) => $(id).addEventListener("input", updateReviewRate));
$$("[data-open]").forEach((button) => button.addEventListener("click", () => openDrawer(`${button.dataset.open}Drawer`)));
$$('[data-open-editor]').forEach((button) => button.addEventListener("click", () => openEditor(state.selectedFolder || "")));
$$('[data-close-drawer]').forEach((button) => button.addEventListener("click", closeDrawers));
$("#drawerBackdrop").addEventListener("click", closeDrawers);
$$('[data-home]').forEach((button) => button.addEventListener("click", closeDrawers));
$$('.nav-item[data-open]').forEach((button) => button.addEventListener("click", () => { $$('.nav-item').forEach((item) => item.classList.remove("active")); button.classList.add("active"); }));
$$('.nav-item[data-home]').forEach((button) => button.addEventListener("click", () => { $$('.nav-item').forEach((item) => item.classList.remove("active")); button.classList.add("active"); }));
$$('[data-calendar-filter]').forEach((button) => button.addEventListener("click", () => { $$('[data-calendar-filter]').forEach((item) => item.classList.remove("active")); button.classList.add("active"); state.calendarFilter = button.dataset.calendarFilter; renderCalendar(); }));
$$('[data-library-tab]').forEach((button) => button.addEventListener("click", () => { $$('[data-library-tab]').forEach((item) => item.classList.remove("active")); button.classList.add("active"); state.libraryTab = button.dataset.libraryTab; renderLibrary(); }));
$("#librarySearch").addEventListener("input", (event) => { state.libraryQuery = event.target.value; renderLibrary(); });
$("#activityFilter").addEventListener("change", (event) => { state.activityFilter = event.target.value; renderActivity(); });
$$('.filter[data-filter]').forEach((button) => button.addEventListener("click", () => { $$('.filter[data-filter]').forEach((item) => item.classList.remove("active")); button.classList.add("active"); state.filter = button.dataset.filter; renderHotspots(); }));
$("#menuButton").addEventListener("click", () => $(".sidebar").classList.toggle("open"));
$$(".sidebar .nav-item").forEach((button) => button.addEventListener("click", () => $(".sidebar").classList.remove("open")));
document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeDrawers(); });
document.addEventListener("keydown", (event) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); $("#globalSearch").focus(); } });
window.authReady.then(() => load());

