import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import readline from "node:readline/promises";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(root, ".cache", "auth", "users.json");
const username = process.argv[2];
if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username || "")) throw new Error("用法：node scripts/recover-admin.mjs <现有账号>；必须先停止工作台");
const data = JSON.parse(await fs.readFile(file, "utf8"));
const user = data.users.find((item) => item.username === username);
if (!user) throw new Error("账号不存在");
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log("请确认工作台已停止。密码输入会显示在终端；请在私密环境中使用。");
const password = await rl.question("新密码（至少 12 个字符）：");
rl.close();
if (password.length < 12 || Buffer.byteLength(password) > 256) throw new Error("密码长度不符合要求");
const salt = randomBytes(16).toString("hex");
const hash = (await promisify(scryptCallback)(password, salt, 64)).toString("hex");
Object.assign(user, { role: "admin", active: true, salt, hash });
const temp = file + "." + randomBytes(16).toString("hex") + ".tmp";
try {
  await fs.writeFile(temp, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 });
  await fs.rename(temp, file);
} finally { await fs.unlink(temp).catch(() => {}); }
console.log("管理员已恢复；重新启动工作台后登录。");
