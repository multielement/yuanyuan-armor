#!/usr/bin/env node
/**
 * 死配置审计
 *
 * 定义了但没人读的配置键 = 用户改了不生效。这类问题最难发现：
 * 配置项安安静静躺在 DEFAULT_CONFIG 里，文档也写了，改完没反应还以为是自己没重启。
 *
 * 判据：键在文件里只出现一次（就是它的定义），说明没有任何读取点。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../index.js", import.meta.url));
const src = readFileSync(SRC, "utf8");
const lines = src.split("\n");

// 定位 DEFAULT_CONFIG 对象体
const start = lines.findIndex((l) => /const DEFAULT_CONFIG\s*=\s*\{/.test(l));
if (start < 0) { console.error("✖ 找不到 DEFAULT_CONFIG"); process.exit(2); }
let depth = 0, end = -1;
for (let i = start; i < lines.length; i += 1) {
  for (const ch of lines[i]) {
    if (ch === "{") depth += 1;
    else if (ch === "}") { depth -= 1; if (depth === 0) { end = i; break; } }
  }
  if (end >= 0) break;
}
if (end < 0) { console.error("✖ DEFAULT_CONFIG 花括号不配对"); process.exit(2); }

const keys = [];
for (let i = start + 1; i < end; i += 1) {
  const m = /^\s{2}([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(lines[i]);
  if (m) keys.push(m[1]);
}

const rows = [];
for (const key of keys) {
  // 统计「作为配置键被读」的次数：出现在 activeConfig./cfg./config. 之后，或作为已知配置名的字符串
  const usage = new RegExp(`(?:activeConfig|cfg|config|base|merged|opts)\\.${key}\\b|\\b${key}\\b`, "g");
  const total = (src.match(usage) || []).length;
  rows.push({ key, total });
}

// 只有 1 次 = 只有定义行本身
const dead = rows.filter((r) => r.total <= 1);
const thin = rows.filter((r) => r.total === 2);

console.log(`DEFAULT_CONFIG 共 ${keys.length} 个键\n`);

if (dead.length) {
  console.log(`✖ 死配置（只有定义，零读取）${dead.length} 个：`);
  for (const r of dead) console.log(`   · ${r.key}`);
} else {
  console.log("✔ 没有零读取的配置键");
}

if (thin.length) {
  console.log(`\n⚠ 只出现 2 次（定义 + 一处使用），确认那一处是不是真读了：`);
  for (const r of thin) console.log(`   · ${r.key}`);
}

console.log("");
process.exit(dead.length === 0 ? 0 : 1);
