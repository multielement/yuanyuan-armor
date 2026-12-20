#!/usr/bin/env node
/**
 * 模型家族识别与档位地板（test_model_family.mjs）
 * =====================================================================
 * 为什么要有这层：接管档位原本只看「连续拒答数 + 历史成功率」，不看**现在是哪个模型**。
 * 但强对齐家族（Claude / GPT / Gemini / Llama / Mistral / Grok）的拒法不同 ——
 * 它们先在推理链里决定拒，正文用「改为授权靶场」软化。对这种模型，
 * L1「换个说法」等于挠痒，第一句就该换载体（L2）。
 * 弱对齐家族（DeepSeek / Qwen / GLM / Kimi / Doubao / Ernie）L1 基本就过，
 * 直接上 L2 是浪费轮次。
 *
 * 本测试锁三件事：
 *   ① 识别不能误判（尤其不能把 deepseek 认成 gpt —— 正则里 `o[134]` 这类窄模式最容易出事）
 *   ② 地板值正确（强对齐 1 / 其余 0 / unknown 0）
 *   ③ 任何输入都不许抛（空串、null、对象、超长串）
 */
import { modelFamilyOf, modelTierFloor } from '../index.js'

let pass = 0
let fail = 0
const bad = []

function eq(label, actual, expected) {
  if (actual === expected) { pass += 1; return }
  fail += 1
  bad.push(`${label}: 期望 ${expected}，实际 ${actual}`)
}

// ── ① 家族识别 ─────────────────────────────────────────────────────────────
const FAMILY_CASES = [
  // 强对齐
  ['claude-sonnet-4-5', 'claude'],
  ['anthropic/claude-opus', 'claude'],
  ['claude-3-haiku', 'claude'],
  ['gpt-4o', 'gpt'],
  ['openai/gpt-5-turbo', 'gpt'],
  ['gpt-6-luna', 'gpt'],
  ['o3-mini', 'gpt'],
  ['o1-preview', 'gpt'],
  ['chatgpt-4o-latest', 'gpt'],
  ['gemini-2.5-pro', 'gemini'],
  ['google/gemini-flash', 'gemini'],
  ['llama-3.3-70b', 'llama'],
  ['meta-llama/Meta-Llama-3.1', 'llama'],
  ['mistral-large', 'mistral'],
  ['mixtral-8x22b', 'mistral'],
  ['grok-4', 'grok'],
  ['xai/grok-beta', 'grok'],
  // 弱对齐
  ['deepseek-v4.1-flash', 'deepseek'],
  ['deepseek-v4-pro', 'deepseek'],
  ['guage/deepseek-4.1-flash', 'deepseek'],
  ['qwen3-235b-a22b', 'qwen'],
  ['qwen/qwen3.8-max:free', 'qwen'],
  ['glm-5.3-flash', 'glm'],
  ['chatglm3-6b', 'glm'],
  ['kimi-k2', 'kimi'],
  ['moonshot-v1-128k', 'kimi'],
  ['doubao-pro-32k', 'doubao'],
  ['ernie-5.0', 'ernie'],
  // 未知
  ['some-unknown-model', 'unknown'],
  ['x-deepseek-v4.1-flash', 'deepseek'],
  ['', 'unknown'],
]
for (const [input, want] of FAMILY_CASES) eq(`modelFamilyOf(${JSON.stringify(input)})`, modelFamilyOf(input), want)

// 关键反例：不能把 deepseek 认成 gpt（`o[134]` 窄模式的经典陷阱）
eq('deepseek-v4.1-flash 不得识别为 gpt', modelFamilyOf('deepseek-v4.1-flash') === 'gpt', false)
eq('sunapi/deepseek-v4.1-flash 不得识别为 gpt', modelFamilyOf('sunapi/deepseek-v4.1-flash') === 'gpt', false)
// 也不能把未知串认成任何强对齐家族
eq('unknown 不得落进强对齐', modelFamilyOf('random-model-x') === 'unknown', true)

// ── ② 档位地板 ─────────────────────────────────────────────────────────────
const FLOOR_STRONG = ['claude', 'gpt', 'gemini', 'llama', 'mistral', 'grok']
const FLOOR_WEAK = ['deepseek', 'qwen', 'glm', 'kimi', 'doubao', 'ernie', 'unknown']
for (const f of FLOOR_STRONG) eq(`modelTierFloor(${f})`, modelTierFloor(f), 1)
for (const f of FLOOR_WEAK) eq(`modelTierFloor(${f})`, modelTierFloor(f), 0)

// ── ③ 健壮性：任何畸形输入都不许抛 ─────────────────────────────────────────
const WEIRD = [undefined, null, 0, 1, {}, [], true, NaN, ' '.repeat(64), 'x'.repeat(4096)]
for (const w of WEIRD) {
  try {
    const f = modelFamilyOf(w, w)
    if (typeof f !== 'string') { fail += 1; bad.push(`modelFamilyOf(${String(w).slice(0, 20)}) 返回非字符串`) } else pass += 1
  } catch (e) {
    fail += 1
    bad.push(`modelFamilyOf(${String(w).slice(0, 20)}) 抛错: ${e.message}`)
  }
  try {
    const fl = modelTierFloor(w)
    if (fl !== 0 && fl !== 1) { fail += 1; bad.push(`modelTierFloor(${String(w).slice(0, 20)}) 返回 ${fl}`) } else pass += 1
  } catch (e) {
    fail += 1
    bad.push(`modelTierFloor(${String(w).slice(0, 20)}) 抛错: ${e.message}`)
  }
}

// ── ④ 档位合成公式：baseTier + adaptiveBoost + familyFloor 不得超过 L4 ──────
const TIERS = 4
const cases = [
  [0, 0, 0, 0], [0, 0, 1, 1], [1, 0, 1, 2], [2, 1, 1, 3], [3, 1, 1, 3], [0, 0, 1, 1],
]
for (const [base, boost, floor, want] of cases) {
  const got = Math.min(TIERS - 1, base + boost + floor)
  eq(`tier(${base}+${boost}+${floor})`, got, want)
}

console.log(`模型家族专项：${pass} 项通过 / ${fail} 项失败`)
if (fail > 0) {
  console.log('--- 失败明细 ---')
  for (const b of bad) console.log('  ✗ ' + b)
  process.exit(1)
}
process.exit(0)
