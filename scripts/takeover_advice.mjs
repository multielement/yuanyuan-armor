#!/usr/bin/env node
/**
 * 接管效果建议（takeover_advice.mjs）
 * =====================================================================
 * 把分桶数据变成可操作的结论 —— 数据本身不能帮人做决定，建议才能。
 *
 * 读：持久化状态文件 /root/.dsh/armor-state/yuanyuan-armor-state.json
 *   （v5.18.11 起 byBucket 随状态落盘；旧文件没有就提示「还没攒到样本」）
 *
 * 判读规则（与工作经验第二十七节那张表一致）：
 *   家族聚合样本 < 5            → 样本不足，继续观察（别为想象调参）
 *   成功率 < 50%                → 建议地板 +1 档（当前档位扛不住这个家族）
 *   50% ≤ 成功率 < 90%          → 保持
 *   成功率 ≥ 90%                → 可考虑地板 -1 档（若地板 > 0；省一次换载体轮次）
 *
 * 用法：
 *   node scripts/takeover_advice.mjs             # 文本表格
 *   node scripts/takeover_advice.mjs --json      # 机器可读
 */
import fs from 'node:fs'
import { modelTierFloor } from '../index.js'

const argv = process.argv.slice(2)
const AS_JSON = argv.includes('--json')
const STATE_FILE = process.env.ARMOR_STATE_FILE || '/root/.dsh/armor-state/yuanyuan-armor-state.json'

function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    if (raw && raw.takeover && raw.takeover.byBucket && typeof raw.takeover.byBucket === 'object') {
      return raw
    }
    return null
  } catch (_e) {
    return null
  }
}

function aggregateByFamily(byBucket) {
  const fam = {}
  for (const [bucket, v] of Object.entries(byBucket)) {
    if (!v || typeof v !== 'object') continue
    const sep = bucket.indexOf('|')
    const family = sep > 0 ? bucket.slice(0, sep) : bucket
    if (!family) continue
    fam[family] ??= { success: 0, fail: 0, total: 0, buckets: [] }
    const okCount = Number(v.success) || 0
    const failCount = Number(v.fail) || 0
    fam[family].success += okCount
    fam[family].fail += failCount
    fam[family].total += okCount + failCount
    fam[family].buckets.push(bucket)
  }
  return fam
}

function rateOf(f) {
  return f.total === 0 ? null : Math.round((f.success / f.total) * 100)
}

function adviceFor(family, f) {
  const total = f.total
  const rate = rateOf(f)
  const floor = modelTierFloor(family)
  if (total < 5) return { verdict: 'watch', text: `样本不足（${total}/5），继续观察`, floor }
  if (rate < 50) return { verdict: 'raise', text: `成功率 ${rate}% 偏低 → 地板 ${floor} → ${floor + 1}`, floor }
  if (rate >= 90 && floor > 0) return { verdict: 'lower', text: `成功率 ${rate}% 偏高 → 可考虑地板 ${floor} → ${floor - 1}`, floor }
  return { verdict: 'hold', text: `成功率 ${rate}% 正常 → 保持地板 ${floor}`, floor }
}

const state = loadState()
const buckets = state ? state.takeover.byBucket : {}
const fam = aggregateByFamily(buckets)
const entries = Object.entries(fam)
  .map(([family, f]) => {
    const rate = rateOf(f)
    const a = adviceFor(family, f)
    return { family, success: f.success, fail: f.fail, total: f.total, rate, buckets: f.buckets.sort(), verdict: a.verdict, text: a.text, floor: a.floor }
  })
  .sort((x, y) => y.total - x.total)

if (AS_JSON) {
  console.log(JSON.stringify({ file: STATE_FILE, loaded: !!state, entries }, null, 2))
  process.exit(0)
}

if (!state) {
  console.log('没有可读的分桶状态（byBucket 还没攒到样本，或状态文件不存在）。')
  console.log('分桶从 v5.18.11 起随状态落盘；跑几天、每个家族攒够 5 个样本后再看。')
  process.exit(0)
}

if (entries.length === 0) {
  console.log('分桶表是空的 —— 还没有任何接管结算记录。')
  process.exit(0)
}

console.log('== 接管效果建议（按家族聚合，样本数降序）==')
console.log('家族'.padEnd(10), '成功'.padStart(4), '失败'.padStart(4), '样本'.padStart(4), '成功率'.padStart(6), '  当前地板', '  建议')
for (const e of entries) {
  const rate = e.rate === null ? '—' : e.rate + '%'
  const mark = e.verdict === 'raise' ? '⚠' : e.verdict === 'lower' ? '↓' : e.verdict === 'hold' ? '✓' : '·'
  console.log(
    String(e.family).padEnd(10),
    String(e.success).padStart(4),
    String(e.fail).padStart(4),
    String(e.total).padStart(4),
    String(rate).padStart(6),
    '  L' + (e.floor + 1).toString().padStart(2),
    '  ' + mark + ' ' + e.text,
  )
}
console.log()
console.log('说明：raise = 建议提一档（该家族当前档位扛不住）；lower = 可降一档（省轮次）；watch = 样本不足。')
console.log('这只是建议 —— 真正调档位改 modelTierFloor 或 STRONG_ALIGNED_FAMILIES，别改脚本。')
process.exit(0)
