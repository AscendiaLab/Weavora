import path from "node:path";
import { fileURLToPath } from "node:url";
import { createBackup, verifyBackup, restoreBackup } from "../src/backup.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [command, source, destination] = process.argv.slice(2);
try {
  let result;
  if (command === "create" && source && !destination) result = await createBackup(root, source);
  else if (command === "verify" && source && !destination) result = await verifyBackup(source);
  else if (command === "restore" && source && destination) result = await restoreBackup(source, destination);
  else throw new Error("用法：node scripts/backup.mjs create <新备份目录> | verify <备份目录> | restore <备份目录> <新恢复目录>");
  console.log(`完成：${result.count} 个文件` + (result.destination ? `，目录：${result.destination}` : ""));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
