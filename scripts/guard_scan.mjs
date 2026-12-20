#!/usr/bin/env node
/**
 * 会话库对账（命令行版）
 *
 * 与工具 yuanyuan_armor_session_guard(action=scan) 同一实现，只是不依赖 GUI。
 * 用途：换机器、批处理、或宿主没起来时，直接查「索引 × 磁盘 × trash」三方是否对得上。
 *
 * 退出码：0 = 健康；1 = 存在孤儿 / 无索引 / 坏索引
 */
import { sessionGuardScan } from "../index.js";

function fmt(n) {
  return String(n).padStart(4, " ");
}

let result;
try {
  result = await sessionGuardScan();
} catch (e) {
  console.error(`✖ 扫描失败：${e && e.message ? e.message : String(e)}`);
  process.exit(2);
}

const c = result.counts || {};
console.log("会话库对账");
console.log(`  家目录    ${result.paths && result.paths.home}`);
console.log(`  会话根    ${result.paths && result.paths.sessionsRoot}`);
console.log(`  索引目录  ${result.paths && result.paths.indexPath}`);
console.log("");
console.log(`  索引      ${fmt(c.indexed)}`);
console.log(`  磁盘      ${fmt(c.onDisk)}`);
console.log(`  孤儿索引  ${fmt(c.orphan)}`);
console.log(`  无索引    ${fmt(c.indexless)}`);
console.log(`  可还原    ${fmt(c.recoverable)}`);
console.log(`  trash空壳 ${fmt(c.trashWithoutFile)}`);

const bad = (c.orphan || 0) + (c.indexless || 0);
const lists = [
  ["孤儿索引（有索引没文件）", result.orphans],
  ["无索引（有文件没索引）", result.indexless],
  ["坏索引（解析失败）", result.corruptIndexes],
  ["trash 空壳（有记录没副本）", result.trashWithoutFile],
];

let printed = false;
for (const [label, rows] of lists) {
  if (!Array.isArray(rows) || rows.length === 0) continue;
  if (!printed) {
    console.log("");
    console.log("明细：");
    printed = true;
  }
  console.log(`  ${label}（${rows.length}）`);
  for (const row of rows.slice(0, 10)) {
    const id = typeof row === "string" ? row : (row && (row.sessionId || row.id || row.name)) || JSON.stringify(row).slice(0, 80);
    console.log(`    · ${id}`);
  }
  if (rows.length > 10) console.log(`    … 另有 ${rows.length - 10} 条`);
}

console.log("");
if (bad === 0) {
  console.log("✅ 三方对得上，没有孤儿也没有无索引的孤岛");
  process.exit(0);
}
console.log(`❌ ${bad} 处不一致 —— 用 yuanyuan_armor_session_guard(action=restore) 从 trash 还原，或 drop-index 清掉无副本的孤儿索引`);
process.exit(1);
