const message = document.querySelector("#message");
async function api(url, data) {
  const res = await fetch(url, data ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {});
  const result = await res.json(); if (!res.ok) throw new Error(result.error || "操作失败"); return result;
}
async function refresh() {
  const { user } = await api("/api/auth/me");
  document.querySelector("#identity").textContent = user.username + " · " + ({ admin: "管理员", editor: "编辑者", viewer: "只读者" }[user.role]);
  if (user.role !== "admin") return;
  document.querySelector("#admin").hidden = false;
  const { users } = await api("/api/auth/users");
  const tbody = document.querySelector("#users"); tbody.replaceChildren();
  for (const user of users) {
    const row = document.createElement("tr"), name = document.createElement("td"), roleCell = document.createElement("td"), state = document.createElement("td"), actions = document.createElement("td");
    name.textContent = user.username;
    const select = document.createElement("select");
    for (const [value, label] of [["admin", "管理员"], ["editor", "编辑者"], ["viewer", "只读者"]]) { const option = document.createElement("option"); option.value = value; option.textContent = label; select.append(option); }
    select.value = user.role; roleCell.append(select);
    const enabled = document.createElement("input"); enabled.type = "checkbox"; enabled.checked = user.active; enabled.style.width = "auto"; state.append(enabled);
    const save = document.createElement("button"); save.textContent = "保存";
    save.onclick = async () => { try { await api("/api/auth/users", { username: user.username, role: select.value, active: enabled.checked }); message.textContent = "已保存"; await refresh(); } catch (e) { message.textContent = e.message; } };
    actions.append(save); row.append(name, roleCell, state, actions); tbody.append(row);
  }
}
document.querySelector("#logout").onclick = async () => { try { await api("/api/auth/logout", {}); location.href = "/login.html"; } catch (e) { message.textContent = e.message; } };
document.querySelector("#passwordForm").onsubmit = async (event) => { event.preventDefault(); try { await api("/api/auth/password", { currentPassword: document.querySelector("#currentPassword").value, password: document.querySelector("#newPassword").value }); location.href = "/login.html"; } catch (e) { message.textContent = e.message; } };
document.querySelector("#userForm").onsubmit = async (event) => { event.preventDefault(); try { await api("/api/auth/users", { username: document.querySelector("#username").value, password: document.querySelector("#userPassword").value, role: document.querySelector("#role").value, active: true }); event.target.reset(); message.textContent = "账号已创建"; await refresh(); } catch (e) { message.textContent = e.message; } };
refresh().catch((e) => { message.textContent = e.message; });
