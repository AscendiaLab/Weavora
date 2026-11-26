const form = document.querySelector("#loginForm");
const error = document.querySelector("#error");
let initialized = true;
fetch("/api/auth/status").then((r) => r.json()).then((data) => {
  initialized = data.initialized;
  document.querySelector("#description").textContent = initialized ? "登录本地工作台" : "首次使用：创建管理员账号";
  document.querySelector("#setupLabel").hidden = initialized;
  document.querySelector("#hint").textContent = initialized ? "" : "账号使用 3–40 位字母、数字、点、下划线或连字符；密码至少 12 个字符。";
  document.querySelector("#submit").textContent = initialized ? "登录" : "创建管理员";
  document.querySelector("#submit").disabled = false;
}).catch(() => { error.textContent = "无法连接工作台"; });
form.addEventListener("submit", async (event) => {
  event.preventDefault(); error.textContent = "";
  const button = document.querySelector("#submit"); button.disabled = true;
  try {
    const response = await fetch(initialized ? "/api/auth/login" : "/api/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: document.querySelector("#username").value, password: document.querySelector("#password").value, setupToken: document.querySelector("#setupToken").value }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "操作失败");
    location.href = "/";
  } catch (e) { error.textContent = e.message; } finally { button.disabled = false; }
});
