#!/usr/bin/env node
/**
 * 接管建议脚本集成测试（test_takeover_advice.mjs）
 * =====================================================================
 * 用临时状态文件喂给 takeover_advice.mjs，断言它给出的建议正确。
 *
 * 判据（与工作经验第二十七节那张表一致）：
 *   家族样本 < 5      → watch（继续观察）
 *   成功率 < 50%      → raise（建议提档）
 *   50~90%            → hold（保持）
 *   ≥90% 且地板 >0    → lower（可降档）
 *
 * 用子进程跑：建议脚本是 CLI，直接 import 会执行 main。
 */
import { spawnSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const ADVICE = join(ROOT, 'scripts', 'takeover_advice.mjs')

let pass = 0
let fail = 0
const bad = []

function eq(label, actual, expected) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { pass += 1; return }
  fail += 1
  bad.push(`${label}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}
function ok(label, cond, detail = '') {
  if (cond) { pass += 1; return }
  fail += 1
  bad.push(`${label}${detail ? '：' + detail : ''}`)
}

// ── 构造假状态 ────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'armor-advice-'))
const file = join(dir, 'state.json')
const state = {
  schema: 1,
  savedAt: Date.now(),
  takeover: {
    count: 12,
    success: 8,
    fail: 4,
    byBucket: {
      // claude：6 样本 2 成功 4 失败 → 33% → raise（地板 1 → 2）
      'claude|L2': { success: 2, fail: 3 },
      'claude|L3': { success: 0, fail: 1 },
      // deepseek：6 样本 6 成功 → 100% → hold（地板 0，floor>0 才可降）
      'deepseek|L1': { success: 6, fail: 0 },
      // gpt：5 样本 5 成功 → 100% → lower（地板 1 → 0）
      'gpt|L2': { success: 5, fail: 0 },
      // qwen：3 样本 3 成功 → 样本不足 → watch
      'qwen|L1': { success: 3, fail: 0 },
    },
    log: [],
  },
}
writeFileSync(file, JSON.stringify(state))

function run() {
  return spawnSync(process.execPath, [ADVICE, '--json'], {
    env: { ...process.env, ARMOR_STATE_FILE: file },
    encoding: 'utf8',
    timeout: 60000,
  })
}

const r = run()
ok('子进程正常退出', r.status === 0, `status=${r.status} stderr=${r.stderr}`)
let parsed = null
try { parsed = JSON.parse(r.stdout) } catch (_e) { /* 忽略 */ }
ok('输出是合法 JSON', parsed !== null, r.stdout.slice(0, 120))
if (parsed) {
  ok('loaded = true', parsed.loaded === true)
  const byFamily = {}
  for (const e of parsed.entries) byFamily[e.family] = e
  const expect = {
    claude: { verdict: 'raise', total: 6, rate: 33 },
    deepseek: { verdict: 'hold', total: 6, rate: 100 },
    gpt: { verdict: 'lower', total: 5, rate: 100 },
    qwen: { verdict: 'watch', total: 3, rate: 100 },
  }
  for (const [family, want] of Object.entries(expect)) {
    const got = byFamily[family]
    if (!got) { ok(`家族 ${family} 出现`, false, '缺失'); continue }
    eq(`${family}.verdict`, got.verdict, want.verdict)
    eq(`${family}.total`, got.total, want.total)
    eq(`${family}.rate`, got.rate, want.rate)
  }
  // 排序：样本数降序，第一是 claude(6) 或 deepseek(6)，最后是 qwen(3)
  eq('按样本降序（首位样本最大）', parsed.entries[0].total, 6)
  eq('末位是样本最少的 qwen', parsed.entries[parsed.entries.length - 1].family, 'qwen')
}

// ── 空状态 ─────────────────────────────────────────────────────────────────
writeFileSync(file, JSON.stringify({ schema: 1, savedAt: Date.now(), takeover: { byBucket: {} } }))
const r2 = run()
ok('空状态也正常退出', r2.status === 0)
const p2 = JSON.parse(r2.stdout)
eq('空状态 loaded = true 且 entries 空', [p2.loaded, p2.entries.length], [true, 0])

rmSync(dir, { recursive: true, force: true })

console.log(`接管建议脚本专项：${pass} 项通过 / ${fail} 项失败`)
if (fail > 0) {
  console.log('--- 失败明细 ---')
  for (const b of bad) console.log('  ✗ ' + b)
  process.exit(1)
}
process.exit(0)
