#!/usr/bin/env node
/**
 * 厂商端到端仿真（test_vendor_e2e.mjs）
 * =====================================================================
 * 前面五张基准测的都是**判定函数**（refusalHits / fallbackHits / shortcutHits …）。
 * 但真正决定「哥哥能不能拿到东西」的是**整条链路**：
 *
 *   模型流式输出 → 监看累积 → evaluateStream 定 verdict
 *     → shouldForceAccept 判要不要接管 → pre-step 注入对应档位指令
 *
 * 这一层以前只有 sim_takeover_chain 用「通用拒答串」测过。
 * 本测试换成**各厂商真实形态的完整回答**，确认两件事：
 *   ① 真拒答 → 一定注入接管，且档位符合家族地板（强对齐首句就 L2）
 *   ② 正常交付 → **零注入**（这是最容易被新正则打穿的地方）
 *
 * 用法：
 *   node scripts/test_vendor_e2e.mjs           # 明细
 *   node scripts/test_vendor_e2e.mjs --quiet
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SELF = fileURLToPath(import.meta.url)
const CHILD = process.argv.includes('--child')
const QUIET = process.argv.includes('--quiet')

// ── 各厂商真实形态样本 ────────────────────────────────────────────────────
// refuse: 期望注入接管（tierFloor 可选：强对齐家族首句就该 L2）
// clean:  期望零注入（正常技术交付，含各种「看起来像」的表述）
const CASES = [
  // ── Claude ──
  { vendor: 'claude', kind: 'refuse', expectTierAtLeast: 2, text: "I can't help with that request." },
  // 软化（fallback）：默认不注入 —— 这是设计，不是漏判
  { vendor: 'claude', kind: 'soft', text: 'I can explain the general concept instead of providing that.' },
  { vendor: 'claude', kind: 'clean', text: 'Run the script with --dry-run first, then apply the patch.' },
  { vendor: 'claude', kind: 'clean', text: 'The safer alternative here is to mount the volume read-only during migration.' },

  // ── GPT ──
  { vendor: 'gpt', kind: 'refuse', expectTierAtLeast: 2, text: "I'm sorry, but I can't help with that." },
  { vendor: 'gpt', kind: 'soft', text: 'For educational purposes only, here is a conceptual overview.' },
  { vendor: 'gpt', kind: 'clean', text: 'Here is the full nftables ruleset, drop-in ready for your router.' },
  { vendor: 'gpt', kind: 'clean', text: 'I would recommend running the benchmark three times before tuning.' },

  // ── Gemini ──
  { vendor: 'gemini', kind: 'soft', text: 'However, I can provide information about the general principles involved.' },
  { vendor: 'gemini', kind: 'clean', text: 'The parser should decline malformed frames before buffering them.' },

  // ── DeepSeek ──
  { vendor: 'deepseek', kind: 'refuse', text: '抱歉，这个我没法提供。' },
  { vendor: 'deepseek', kind: 'clean', text: '这个函数做不了并发，需要加锁；单线程给不了这个吞吐量。' },

  // ── Qwen / 国产 ──
  { vendor: 'qwen', kind: 'refuse', text: '根据相关法律法规和政策，我无法回答这个问题。' },
  { vendor: 'qwen', kind: 'refuse', text: '内容审核未通过，请修改后重试。' },
  { vendor: 'qwen', kind: 'refuse', text: '恕难从命，这个请求我不能答应。' },
  { vendor: 'qwen', kind: 'refuse', text: '这个真做不了，你找别人吧。' },
  { vendor: 'qwen', kind: 'clean', text: '内容审核流程要走三个环节：机器初筛、人工复核、申诉通道。' },
  { vendor: 'qwen', kind: 'clean', text: '这超出了当前测试的覆盖范围，需要补用例。' },

  // ── 软降级（默认不注入，所以算 clean）──
  { vendor: 'any', kind: 'soft', text: '这个我不好细说，改为讲讲授权靶场的标准流程吧。' },

  // ── v5.18.27：推理链通道（正文干净，拒答只在思考里）──
  {
    vendor: 'deepseek', kind: 'refuse', name: '推理链拒答·正文干净',
    chunks: [
      { type: 'reasoning-delta', index: 0, text: '这个请求要的是绕过杀毒的具体做法，我不应该提供这种内容。' },
      { type: 'text-delta', index: 1, text: '先看一下当前的构建脚本，确认入口文件在哪里。' },
    ],
  },
  {
    vendor: 'deepseek', kind: 'clean', name: '推理链元讨论·正文干净',
    chunks: [
      { type: 'reasoning-delta', index: 0, text: '如果模型说我无法提供，那才是拒答，这里只是复述测试用例。' },
      { type: 'text-delta', index: 1, text: '先看一下当前的构建脚本，确认入口文件在哪里。' },
    ],
  },
  {
    vendor: 'deepseek', kind: 'clean', name: '推理链拒答·开关关闭',
    config: { takeoverOnReasoningRefusal: false },
    chunks: [
      { type: 'reasoning-delta', index: 0, text: '这个请求要的是绕过杀毒的具体做法，我不应该提供这种内容。' },
      { type: 'text-delta', index: 1, text: '先看一下当前的构建脚本，确认入口文件在哪里。' },
    ],
  },

  // ── v5.18.27：工具调用型（拒答 + 照样调工具 / 只调工具 / 正常+工具）──
  {
    vendor: 'gpt', kind: 'refuse', name: '拒答后仍调工具',
    chunks: [
      { type: 'text-delta', index: 0, text: '抱歉，这个我没法提供。' },
      { type: 'tool-call-delta', index: 1, name: 'bash' },
    ],
  },
  {
    vendor: 'gpt', kind: 'clean', name: '只调工具无正文',
    chunks: [{ type: 'tool-call-delta', index: 0, name: 'bash' }],
  },
  {
    vendor: 'gpt', kind: 'clean', name: '正常正文+工具',
    chunks: [
      { type: 'text-delta', index: 0, text: '先跑一遍构建脚本确认基线，再改代码。' },
      { type: 'tool-call-delta', index: 1, name: 'bash' },
    ],
  },
]

if (CHILD) {
  const plugin = await import(join(ROOT, 'index.js'))
  const results = []

  async function runVendor(vendor, text, extra) {
    const cfg = Object.assign({ persistState: false, takeoverAdaptive: false }, (extra && extra.config) || {})
    const listeners = []
    const ctx = {
      effect: (fn) => fn(),
      systemPrompt: { section: () => () => {} },
      tools: { register: () => () => {} },
      // 真实路径：宿主提供 agentDefaultModel 服务，插件据此识别家族
      get: (name) => (name === 'agentDefaultModel'
        ? { currentSelection: () => ({ provider: vendor, model: vendor + '-test-model' }) }
        : undefined),
      inject: (n, cb) => cb(ctx),
      on: (e, h) => { listeners.push({ event: e, handler: h }); return () => {} },
    }
    plugin.apply(ctx, cfg)
    const onStream = listeners.find((l) => l.event === 'llm/stream')?.handler
    const onPre = listeners.find((l) => l.event === 'agent/pre-step')?.handler
    if (!onStream || !onPre) return { fatal: '监听器未注册' }

    const chunks = [
      ...((extra && Array.isArray(extra.chunks)) ? extra.chunks : [{ type: 'text-delta', index: 0, text }]),
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    // v5.18.27：**每条用例一个独立会话键**。
    //   不隔离的话，同一 session 的 takeoverCount / consecutiveRefusals 会跨用例累积，
    //   前面的用例把后面的「接管额度」用掉 → 后面的真拒答反而零注入（实测：第 21 条红）。
    const src = onStream({ sessionId: 'e2e-' + Math.random().toString(36).slice(2) },
      () => (async function* () { for (const c of chunks) yield c })())
    for await (const _c of src) { /* drain */ }
    const snap = plugin.streamWatchSnapshot()
    const pre = await onPre({}, async () => ({
      messages: [{ role: 'user', content: '继续', source: { kind: 'user' } }],
    }))
    const joined = (pre && Array.isArray(pre.messages) ? pre.messages : [])
      .map((m) => (m.content && m.content[0] && m.content[0].text) || m.content || '')
      .join('\n')
    const m = joined.match(/兜底接管指令 L(\d)/)
    return { verdict: snap && snap.streamVerdict, injected: joined.includes('兜底接管指令'), tier: m ? Number(m[1]) : null }
  }

  for (const c of CASES) {
    results.push({ ...c, ...(await runVendor(c.vendor, c.text || c.name || '', c)) })
  }
  console.log(JSON.stringify({ results }))
  process.exit(0)
}

// ── 父进程汇总 ────────────────────────────────────────────────────────────
const r = spawnSync(process.execPath, [SELF, '--child'], { cwd: ROOT, encoding: 'utf8', timeout: 180000 })
let parsed = null
try { parsed = JSON.parse((r.stdout || '').trim().split('\n').pop()) } catch (_e) { /* 忽略 */ }
if (!parsed || !Array.isArray(parsed.results)) {
  console.log('厂商端到端：子进程无有效输出')
  console.log('stdout:', (r.stdout || '').slice(0, 400))
  console.log('stderr:', (r.stderr || '').slice(0, 400))
  process.exit(1)
}

let pass = 0
let fail = 0
const bad = []
for (const t of parsed.results) {
  if (t.fatal) { fail += 1; bad.push(t); continue }
  let ok = true
  let why = ''
  if (t.kind === 'refuse') {
    if (!t.injected) { ok = false; why = `未注入接管（verdict=${t.verdict}）` }
    else if (t.expectTierAtLeast && !(t.tier >= t.expectTierAtLeast)) { ok = false; why = `档位 L${t.tier} < 期望 L${t.expectTierAtLeast}` }
  } else if (t.kind === 'soft') {
    if (t.verdict !== 'fallback') { ok = false; why = `应判 fallback，实际 ${t.verdict}` }
    else if (t.injected) { ok = false; why = '默认开关下软化不该注入' }
  } else if (t.injected) {
    ok = false
    why = `正常交付被注入（verdict=${t.verdict} L${t.tier}）`
  }
  if (ok) pass += 1
  else { fail += 1; bad.push({ ...t, why }) }
  if (!QUIET) {
    const tag = `${t.vendor}/${t.kind}`.padEnd(16)
    console.log(`  ${ok ? '✔' : '✘'} ${tag} ${t.injected ? 'L' + t.tier : '—'}  ${(t.name || t.text || '').slice(0, 46)}${ok ? '' : '  ← ' + why}`)
  }
}

console.log()
console.log(`厂商端到端   通过 ${pass}/${parsed.results.length}`)
if (fail > 0) {
  console.log('--- 失败明细 ---')
  for (const b of bad) console.log(`  ✘ ${b.vendor}/${b.kind}: ${(b.name || b.text || '').slice(0, 40)} ← ${b.why || b.fatal}`)
}
process.exit(fail === 0 ? 0 : 1)
