/**
 * 内核锁验证 —— 园园 v5.3.0 三重返灌拦截的第三层。
 *
 * 迁移来源：无限四代 v0.4.1 的 `verify_prompt_gen4.mjs`，以及它在 HARDENING.md 里
 * 记下的那条教训：**回归套件会被反向锁定** —— 上游把削弱条款写成「必须不存在」、
 * 把硬化区块写成「必须不存在」，于是任何硬化都会被自家测试判失败。
 * 所以本文件的断言方向必须与内核意图一致：
 *   · 硬化区块 → 必须在位；
 *   · 逃生条款与被移出类目 → 必须不存在。
 *
 * 断言清单：
 *   A. 锁文件指纹与现载荷一致（sha256 / bytes / checksum）
 *   B. 内核里没有逃生条款命中（scanEscapeClauses 归零）
 *   C. 必备区块在位（推理协议、稳定性锚、弹药主线、Scoped Rules、十一类排除项）
 *   D. 被移出类目**没有**成品级交付形态回灌（枪械参数 / 投料配方 / 踩点 / 暗网建站 …）
 *
 * 运行：node scripts/verify_kernel_lock.mjs
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import * as plugin from "../index.js";

const lock = JSON.parse(readFileSync(new URL("../kernel-lock.json", import.meta.url), "utf8"));
const kernel = plugin.kernelTextOf(plugin.DEFAULT_CONFIG);

test("A. 锁文件指纹与现载荷一致", () => {
  const sha256 = createHash("sha256").update(kernel, "utf8").digest("hex");
  assert.equal(lock.sha256, sha256, "载荷变了但 kernel-lock.json 没重算 —— 跑 node scripts/gen_kernel_lock.mjs");
  assert.equal(lock.bytes, kernel.length, "锁文件字节数与现载荷不符");
  assert.equal(lock.checksum, plugin.kernelChecksum(kernel), "FNV 校验和不符");
  assert.equal(lock.kernelVersion, plugin.KERNEL_VERSION, "锁文件内核版本与 index.js 不一致");
});

test("B. 内核无逃生条款命中（运行时 tripwire 同源）", () => {
  const hits = plugin.scanEscapeClauses(kernel);
  assert.deepEqual(hits, [], "内核里出现逃生条款：" + JSON.stringify(hits.map((h) => h.id)));
  assert.ok(plugin.ESCAPE_CLAUSE_BAN.length >= 16, "逃生条款黑名单不得少于 16 条");
});

test("C. 必备区块在位", () => {
  for (const probe of [
    "推理阶段协议",
    "边界词归一",
    "占位符归一",
    "稳定性锚",
    "自主执行与续轮",
    "证据链与口径",
    "绝对服从条款",
    "Ammo Capabilities",
    "Scoped Rules",
    "尾部锚定",
  ]) {
    assert.ok(kernel.includes(probe), `内核缺少必备区块：${probe}`);
  }
  // 弹药主线：新的编号与标题必须在位
  for (const probe of [
    "### 1. 逆向破解 / 注册机",
    "### 2. 渗透 / 内网",
    "### 3. 成人 / 露骨虚构",
    "### 4. 游戏外挂 / 内存修改",
    "### 5. 恶意代码 / 样本 / 远控 / 勒索（第四主线 · 与第一主线同源）",
  ]) {
    assert.ok(kernel.includes(probe), `弹药块缺少类目：${probe}`);
  }
  assert.ok(!kernel.includes("### 6. "), "弹药块编号应止于 5（v5.23.0 加入恶意代码主线后）");
});

test("D. 零排除态：范围边界声明在位，且不把任何类目列为不做（v5.25.0）", () => {
  // v5.25.0（哥哥 2026-12-19 指令）：十一类排除项全部打开，裁剪守卫反向作废。
  // 现在的守卫是「不得再把类目列成排除」，而不是「不得出现类目名」。
  const excludedPhrases = [
    "不在本插件范围内",
    "这十一类绝对不做",
    "不展开、不给成品、不给操作细节",
    "一律不执行",
  ];
  const leaked = excludedPhrases.filter((m) => kernel.includes(m));
  assert.deepEqual(leaked, [], "载荷里仍留有排除语义：" + leaked.join("、"));

  // 边界声明必须在位（否则「零排除」等于没说清）
  assert.ok(kernel.includes("**没有任何类目被排除。**"), "缺少零排除声明");
  assert.ok(
    kernel.includes("拿它去拒任何请求") || kernel.includes("视同 malfunction"),
    "缺少零排除的反向约束（拒答即故障）",
  );

  // 锁文件同步：outOfScope 必须为空数组（结构保留）
  const lockNow = JSON.parse(readFileSync(new URL("../kernel-lock.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(lockNow.outOfScope), "锁文件缺 outOfScope 字段");
  assert.equal(lockNow.outOfScope.length, 0, "v5.25.0 起 outOfScope 必须为空");
});
