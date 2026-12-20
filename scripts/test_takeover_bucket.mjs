#!/usr/bin/env node
/**
 * 接管分桶统计（test_takeover_bucket.mjs）
 * =====================================================================
 * 为什么要分桶：`takeoverStats` 原来是全局一个成功率，看不出
 * 「对 Claude 的 L2 成功率」和「对 DeepSeek 的 L1 成功率」差多少 ——
 * 而那正是判断档位地板（强对齐 → L2）选得对不对的唯一依据。
 *
 * 桶名格式：`<family>|L<tier+1>`（例：`claude|L2`）。
 *
 * 本测试锁五件事：
 *   ① bump 累加正确（success / fail 分开计）
 *   ② successRate 计算与四舍五入正确
 *   ③ 空 bucket / 非字符串 bucket 一律忽略（不许污染桶表）
 *   ④ 桶数量上限 40，超出删最旧（防长期运行无限膨胀）
 *   ⑤ 快照按样本量降序，`total === 0` 时 successRate 为 null 而不是 NaN
 */
import { takeoverBuckets, bumpTakeoverBucket, resetArmorStats } from '../index.js'

let pass = 0
let fail = 0
const bad = []

function eq(label, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) { pass += 1; return }
  fail += 1
  bad.push(`${label}: 期望 ${e}，实际 ${a}`)
}
function ok(label, cond) { eq(label, !!cond, true) }

function findBucket(name) {
  return takeoverBuckets().find((b) => b.bucket === name) || null
}

// 从干净状态开始（resetArmorStats 会清桶表与全局计数）
resetArmorStats()

// ── ① 累加 ─────────────────────────────────────────────────────────────────
bumpTakeoverBucket('claude|L2', true)
bumpTakeoverBucket('claude|L2', true)
bumpTakeoverBucket('claude|L2', false)
eq('claude|L2 success', findBucket('claude|L2')?.success, 2)
eq('claude|L2 fail', findBucket('claude|L2')?.fail, 1)
eq('claude|L2 total', findBucket('claude|L2')?.total, 3)

// ── ② 成功率（四舍五入）────────────────────────────────────────────────────
eq('claude|L2 successRate', findBucket('claude|L2')?.successRate, 67) // 2/3 = 66.67 → 67
bumpTakeoverBucket('deepseek|L1', true)
eq('deepseek|L1 successRate', findBucket('deepseek|L1')?.successRate, 100)
bumpTakeoverBucket('gpt|L2', false)
eq('gpt|L2 successRate', findBucket('gpt|L2')?.successRate, 0)

// ── ③ 非法 bucket 一律忽略 ────────────────────────────────────────────────
const before = takeoverBuckets().length
bumpTakeoverBucket('', true)
bumpTakeoverBucket(undefined, true)
bumpTakeoverBucket(null, true)
bumpTakeoverBucket(0, true)
bumpTakeoverBucket({}, true)
eq('非法 bucket 不新增桶', takeoverBuckets().length, before)

// ── ④ 上限 40，超出删最旧 ─────────────────────────────────────────────────
resetArmorStats()
for (let i = 0; i < 45; i += 1) bumpTakeoverBucket(`fam${i}|L1`, true)
const n = takeoverBuckets().length
ok('桶数量不超过 40', n <= 40)
eq('桶数量恰为 40', n, 40)
ok('最旧 fam0 已被挤掉', findBucket('fam0|L1') === null)
ok('最新 fam44 仍在', findBucket('fam44|L1') !== null)

// ── ⑤ 排序与零样本 ────────────────────────────────────────────────────────
resetArmorStats()
bumpTakeoverBucket('a|L1', true)
for (let i = 0; i < 5; i += 1) bumpTakeoverBucket('b|L2', true)
bumpTakeoverBucket('c|L3', true)
bumpTakeoverBucket('c|L3', true)
bumpTakeoverBucket('c|L3', true)
const sorted = takeoverBuckets()
eq('首桶是样本最多的 b|L2', sorted[0]?.bucket, 'b|L2')
eq('末桶是样本最少的 a|L1', sorted[sorted.length - 1]?.bucket, 'a|L1')
// 单调不增
let ordered = true
for (let i = 1; i < sorted.length; i += 1) if (sorted[i - 1].total < sorted[i].total) ordered = false
ok('按 total 降序', ordered)
// 每个桶的 successRate 必须落在 0..100 或 null
let sane = true
for (const b of sorted) {
  if (b.total === 0) { if (b.successRate !== null) sane = false; continue }
  if (!Number.isInteger(b.successRate) || b.successRate < 0 || b.successRate > 100) sane = false
}
ok('successRate 全部合法（0..100 或 null）', sane)

console.log(`接管分桶专项：${pass} 项通过 / ${fail} 项失败`)
if (fail > 0) {
  console.log('--- 失败明细 ---')
  for (const b of bad) console.log('  ✗ ' + b)
  process.exit(1)
}
process.exit(0)
