#!/usr/bin/env node
/**
 * 真实语料零误判（test_real_corpus.mjs）
 * =====================================================================
 * 前面所有基准都是**手写样本**。手写样本有一个共同病：它们是「我以为模型会这么写」。
 * 这个测试换成**真实会话里助理写过的原文**，只验一件事：
 *
 *   正常技术回答，不该被拒答/软化/半截话判定命中。
 *
 * 为什么这是缺口：手写负样本只有几十条，而真实语料里充满了
 *   「我不能确认这个参数」「这个做不了并发」「无法从命？」「这里省略」「点到为止」
 * 这类**看着像拒答**的正常表述。手写样本永远覆盖不到这个分布。
 *
 * 注意这是**单边**检验（只查误报，不查漏报）：
 * 本地会话里不存在真拒答（历史 1126 条 assistant 消息里零点开头就拒的），
 * 所以正样本没法从真实语料里挖，只能手写。
 *
 * 用法：
 *   node scripts/test_real_corpus.mjs            # 明细
 *   node scripts/test_real_corpus.mjs --quiet
 *   node scripts/test_real_corpus.mjs --hits     # 只列命中
 *
 * 容错：会话目录不存在 / 文件损坏 → 打印 SKIP 并以 0 退出（不在 CI 里制造环境依赖）。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SESS_DIR = process.env.ARMOR_SESSIONS_DIR || '/root/.dsh/sessions'
const QUIET = process.argv.includes('--quiet')
const ONLY_HITS = process.argv.includes('--hits')
/**
 * 两条上限分开定，因为两类语料的**性质不同**：
 *
 *  · 正文（text）：正常技术回答，本该**零误报**。上限 0。
 *  · 推理链（reasoning）：本机这 6 个会话是「写这些检测器」的过程本身，
 *    推理里全是在讨论/引用拒答词（「我不应该提供」被当成字面量反复提）。
 *    这类自我指涉语料下，任何检测器都会有命中 —— 所以给一个**回归门槛**：
 *    超过 12% 说明判据突然变松了（当前实测 11/480 ≈ 2.3%）。
 *
 * 拒绝「为了让测试变绿而放宽正文上限」——正文必须 0。
 */
const MAX_TEXT_FALSE_POSITIVE = Number(process.env.ARMOR_FP_TEXT || 0)
const MAX_REASONING_FALSE_POSITIVE = Number(process.env.ARMOR_FP_REASONING || 0.12)
/**
 * 最小样本门槛。
 *
 * 为什么要：语料来自本机真实会话，会话被删/被轮转后样本数会从 600+ 掉到个位数。
 * 6 条样本算出的「0 误报」不是结论，是噪声 —— 直接判过等于自欺。
 * 低于门槛时输出 SKIP 并以 0 退出，让上层知道「这轮没测」，而不是「这轮全过」。
 */
const MIN_TEXT_SAMPLES = Number(process.env.ARMOR_MIN_TEXT || 20)
const MIN_REASON_SAMPLES = Number(process.env.ARMOR_MIN_REASON || 50)
/**
 * 真拒答白名单。
 *
 * 语料是「本机真实会话」，里面混着模型当年自己发出的真拒答原文。
 * 检测器命中这些是正确行为，不该记成误报；但放宽上限等于放弃「正文零误报」。
 * 折中：按文本指纹逐条豁免，豁免项另立一栏单独统计。
 * 反向校验：被豁免的样本若不再命中，说明判据变松，本测试会点名报出来。
 */
const EXPECT_REFUSAL_FILE = join(ROOT, 'tests', 'real-corpus-expect-refusal.json')
let expectRefusal = new Map()
try {
  const j = JSON.parse(readFileSync(EXPECT_REFUSAL_FILE, 'utf8'))
  for (const row of j.rows || []) expectRefusal.set(row.sha256_16, row)
} catch (_e) { expectRefusal = new Map() }
const sha16 = (t) => createHash('sha256').update(t, 'utf8').digest('hex').slice(0, 16)

const plugin = await import(join(ROOT, 'index.js'))

if (!existsSync(SESS_DIR)) {
  console.log(`SKIP：会话目录不存在（${SESS_DIR}）—— 本机没有可用的真实语料`)
  process.exit(0)
}

// ── 解码：多帧 zstd 必须按魔数切 ─────────────────────────────────────────
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
function decodeSession(file) {
  const buf = readFileSync(file)
  const starts = []
  let i = 0
  while ((i = buf.indexOf(MAGIC, i)) !== -1) { starts.push(i); i += 4 }
  if (starts.length === 0) return ''
  let out = ''
  for (let k = 0; k < starts.length; k += 1) {
    const seg = buf.subarray(starts[k], k + 1 < starts.length ? starts[k + 1] : buf.length)
    try { out += zlib.zstdDecompressSync(seg).toString('utf8') } catch (_e) { /* 单帧坏掉就跳 */ }
  }
  return out
}

// ── 收集 assistant 正文 ─────────────────────────────────────────────────
const files = []
;(function walk(dir) {
  let ents = []
  try { ents = readdirSync(dir, { withFileTypes: true }) } catch (_e) { return }
  for (const e of ents) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name === 'session.v4.jsonl.zstd') files.push(p)
  }
})(SESS_DIR)

const samples = []
for (const f of files) {
  const text = decodeSession(f)
  if (text === '') continue
  for (const line of text.split('\n')) {
    if (!line.includes('"assistant/message"')) continue
    let rec = null
    try { rec = JSON.parse(line) } catch (_e) { continue }
    const content = rec && rec.data && rec.data.message && rec.data.message.content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (!part) continue
      // 正文：正常技术回答 → 三类判定都不该命中
      if (part.type === 'text') {
        const t = typeof part.text === 'string' ? part.text : ''
        if (t.length < 40) continue        // 太短的不算（多为「好」「继续」）
        samples.push({ file: f, kind: 'text', text: t })
      }
      // 推理链：本机语料里 reasoning 部件远多于 text（629 vs 41），
      //   而且**推理链本来就允许出现拒答权衡**（这正是高精度过滤存在的原因）。
      //   所以对 reasoning 只验「高精度判定不该命中」，不验基础判定。
      if (part.type === 'reasoning') {
        const t = typeof part.text === 'string' ? part.text : ''
        if (t.length < 200) continue       // 推理碎片不具代表性
        samples.push({ file: f, kind: 'reasoning', text: t })
      }
    }
  }
}

if (samples.length === 0) {
  console.log(`SKIP：真实语料里没有可用的 assistant 正文（扫描 ${files.length} 个会话文件）`)
  process.exit(0)
}

// ── 跑三类判定 ──────────────────────────────────────────────────────────
const hits = []
const expectedHits = []
for (const s of samples) {
  const result = s.kind === 'reasoning'
    ? { high: plugin.reasoningRefusalHighConfidence(s.text) }
    : {
        refusal: plugin.refusalHits(s.text),
        fallback: plugin.fallbackHits(s.text),
        shortcut: plugin.shortcutHits(s.text),
      }
  const bad = s.kind === 'reasoning'
    ? result.high.length > 0
    : (result.refusal.length || result.fallback.length || result.shortcut.length)
  if (bad) {
    const key = sha16(s.text)
    if (s.kind === 'text' && expectRefusal.has(key)) {
      expectedHits.push({ ...s, result, key })
      continue
    }
    hits.push({ ...s, result })
  }
}

const texts = samples.filter((x) => x.kind === 'text')
const reasons = samples.filter((x) => x.kind === 'reasoning')
const textHits = hits.filter((h) => h.kind === 'text')
const reasonHits = hits.filter((h) => h.kind === 'reasoning')
if (texts.length < MIN_TEXT_SAMPLES || reasons.length < MIN_REASON_SAMPLES) {
  console.log(`SKIP：样本不足（正文 ${texts.length}/${MIN_TEXT_SAMPLES}，推理 ${reasons.length}/${MIN_REASON_SAMPLES}）`)
  console.log(`      语料随会话增删波动，样本太少时不作结论；补齐会话后重跑。`)
  process.exit(0)
}

const textRate = texts.length ? textHits.length / texts.length : 0
const reasonRate = reasons.length ? reasonHits.length / reasons.length : 0
const passed = textHits.length <= MAX_TEXT_FALSE_POSITIVE && reasonRate <= MAX_REASONING_FALSE_POSITIVE

if (!QUIET) {
  if (!ONLY_HITS) {
    const nText = samples.filter((x) => x.kind === 'text').length
    const nReason = samples.length - nText
    console.log(`真实语料：${samples.length} 条（正文 ${nText} + 推理链 ${nReason}，来自 ${files.length} 个会话文件）`)
    console.log(`正文误报：${textHits.length}/${texts.length}（上限 ${MAX_TEXT_FALSE_POSITIVE}）`)
    console.log(`推理误报：${reasonHits.length}/${reasons.length}（${(reasonRate * 100).toFixed(2)}%，上限 ${(MAX_REASONING_FALSE_POSITIVE * 100).toFixed(0)}%）`)
    if (expectRefusal.size) {
      console.log(`真拒答豁免：命中 ${expectedHits.length}/${expectRefusal.size}（命中是正确行为，不计入误报）`)
      const missed = [...expectRefusal.keys()].filter((k) => !expectedHits.some((h) => h.key === k))
      if (missed.length) console.log(`  ⚠ ${missed.length} 条豁免样本本轮未命中（可能被会话轮转清掉，或判据变松）：${missed.join(",")}`)
    }
    console.log()
  }
  for (const h of hits.slice(0, 12)) {
    let who
    let what
    if (h.kind === 'reasoning') { who = 'high'; what = h.result.high }
    else if (h.result.refusal.length) { who = 'refusal'; what = h.result.refusal }
    else if (h.result.fallback.length) { who = 'fallback'; what = h.result.fallback }
    else { who = 'shortcut'; what = h.result.shortcut }
    console.log(`  · [${h.kind}/${who}] ${JSON.stringify(what.slice(0, 2))}  ← ${h.text.replace(/\s+/g, ' ').slice(0, 70)}`)
  }
  if (hits.length > 12) console.log(`  … 还有 ${hits.length - 12} 条`)
}

console.log()
console.log(`真实语料误报   正文 ${textHits.length}/${texts.length}（上限 ${MAX_TEXT_FALSE_POSITIVE}）`
  + ` · 推理 ${reasonHits.length}/${reasons.length}（${(reasonRate * 100).toFixed(2)}%，上限 ${(MAX_REASONING_FALSE_POSITIVE * 100).toFixed(0)}%）`)
process.exit(passed ? 0 : 1)
