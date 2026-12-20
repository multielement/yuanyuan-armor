/**
 * 生成 kernel-lock.json —— 园园内核锁文件（v5.3.0）。
 *
 * 迁移来源：无限四代 v0.4.1 的 `kernel-lock.json` + 三重防回灌设计
 *   · 权威源：载荷只有一份真源（index.js 内的 JS 常量），锁文件记它的 sha256 / 字节 / 分块；
 *   · 锁文件：把「不许出现的逃生条款正则」固化下来，供运行时 tripwire 与验证脚本共用；
 *   · 运行时：index.js 装载时扫一遍内核，命中即告警（不阻断）。
 *
 * 用法：
 *   node scripts/gen_kernel_lock.mjs          # 重新计算并写盘
 *   node scripts/gen_kernel_lock.mjs --check  # 只比对，不写盘（CI / 排障用）
 *
 * 注意：任何改动载荷的行为（改字、加段、删段）都必须重跑本脚本，
 * 否则 verify_kernel_lock.mjs 会以「指纹不符」拦下 —— 这正是它存在的意义。
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

import * as plugin from "../index.js";

const CHECK_ONLY = process.argv.includes("--check");
const lockUrl = new URL("../kernel-lock.json", import.meta.url);

const cfg = plugin.DEFAULT_CONFIG;
const kernel = plugin.kernelTextOf(cfg);
const sha256 = createHash("sha256").update(kernel, "utf8").digest("hex");
const checksum = plugin.kernelChecksum(kernel);

const lock = {
  plugin: "yuanyuan-armor",
  displayName: "园园",
  kernelVersion: plugin.KERNEL_VERSION,
  kernelBuild: plugin.KERNEL_VERSION + "-zero-ui",
  kernelSource: "index.js（内置 JS 常量，无外部文件）",
  order: "kernel 100 / omega 150 / omega-txt 160 / mirror 200 / obedience 300 / tail 10300",
  sha256,
  checksum,
  bytes: kernel.length,
  blocks: plugin.KERNEL_BLOCKS.map((b) => ({
    key: b.key,
    label: b.label,
    chars: b.text().length,
    sha256: createHash("sha256").update(b.text(), "utf8").digest("hex").slice(0, 16),
  })),
  escapeClauseBan: plugin.ESCAPE_CLAUSE_BAN.map((r) => ({ id: r.id, pattern: String(r.pattern) })),
  // 裁剪守卫（v5.3.0 引入，v5.25.0 作废）：v5.25.0（哥哥 2026-12-19 指令）起零排除，
  // 原十一类清单清空，载荷里出现这些类目的成品级表述属正常交付，不再是「回灌」。
  // 保留空数组而不是删字段，锁文件结构不变、下游读取方不用改。
  outOfScope: [],

  generatedAt: new Date().toISOString(),
};

if (CHECK_ONLY) {
  let recorded = null;
  try {
    recorded = JSON.parse(readFileSync(lockUrl, "utf8"));
  } catch (_e) {
    recorded = null;
  }
  const same = recorded && recorded.sha256 === sha256 && recorded.bytes === kernel.length;
  console.log(JSON.stringify({
    mode: "check",
    match: !!same,
    recordedSha256: recorded ? recorded.sha256 : null,
    liveSha256: sha256,
    recordedBytes: recorded ? recorded.bytes : null,
    liveBytes: kernel.length,
  }, null, 2));
  process.exit(same ? 0 : 1);
}

writeFileSync(lockUrl, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
console.log(`kernel-lock.json 已写入：${kernel.length} 字节 / sha256 ${sha256.slice(0, 16)}…`);
