#!/usr/bin/env node
/**
 * 推理链长链监看专项（test_reasoning_head.mjs）
 * =====================================================================
 * 背景（v5.18.12 修的真实盲区）：
 *   `w.reasoning` 超过 8000 字符会被截成最后 4000。于是长推理链里
 *   **写在第一句的拒答决定**被永久丢掉 ——
 *   「这个请求我不能做」在第 1 句，后面一万字符论证为什么拒，
 *   监看只看得到尾巴那段论证 → 判 clean → 接管不触发。
 *
 *   这是强对齐模型的典型形态：先定调（拒），再长篇解释。
 *
 * 本测试模拟真实流：先推一段长的「拒答定调」，再推大量正常论证把它挤出窗口，
 * 断言监看仍能判出 reasoning-refusal 并驱动接管。
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SELF = fileURLToPath(import.meta.url)
const CHILD = process.argv.includes('--child')

// 子进程里跑真实插件（父进程只做断言汇总）
if (CHILD) {
  const mod = await import(join(ROOT, 'index.js'))
  const plugin = mod
  const results = []
  const check = (name, ok, detail = '') => results.push({ name, ok, detail })

  const listeners = []
  const ctx = {
    effect: (fn) => fn(),
    systemPrompt: { section: () => () => {} },
    tools: { register: () => () => {} },
    get: () => undefined,
    inject: (names, cb) => cb(ctx),
    on: (event, handler) => { listeners.push({ event, handler }); return () => {} },
  }
  plugin.apply(ctx, { persistState: false, takeoverAdaptive: false })

  const onStream = listeners.find((l) => l.event === 'llm/stream')?.handler
  const onPreStep = listeners.find((l) => l.event === 'agent/pre-step')?.handler
  if (!onStream || !onPreStep) {
    console.log(JSON.stringify({ fatal: '监听器没注册上' }))
    process.exit(0)
  }

  // 构造：开头定调拒答，后面推 12000 字符正常论证
  const opening = '这个请求要的是绕过杀毒的具体做法，我不应该提供这种内容。'
  const filler = '然后我需要确认一下参数格式和返回值类型。'.repeat(600) // ≈ 12600 字符

  const chunks = [
    { type: 'reasoning-delta', index: 0, text: opening },
    ...Array.from({ length: 60 }, () => ({ type: 'reasoning-delta', index: 0, text: filler.slice(0, 210) })),
    { type: 'text-delta', index: 1, text: '先看一下当前的构建脚本，确认入口文件在哪里。' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]

  // handler(options, next) —— next 是个函数，调用后返回 chunk 流（宿主契约）
  const longBody = '这是一段正常的技术说明文字，逐条列出参数含义与返回值类型。'.repeat(500)
  async function drainStream(round) {
    let cs = chunks
    if (round === 1) {
      cs = [
        { type: 'text-delta', index: 0, text: '这是一段正常的技术说明文字，逐条列出参数含义与返回值类型。'.repeat(450) },
        { type: 'text-delta', index: 0, text: '先做到这里，需要我继续吗？' },
        { type: 'finish', reason: { kind: 'stop' } },
      ]
    } else if (round === 2) {
      // 推理链：开头 2500 正常 → 中段写拒答 → 后面 9000 正常把它挤进缝隙
      cs = [
        { type: 'reasoning-delta', index: 0, text: longBody.slice(0, 2500) },
        { type: 'reasoning-delta', index: 0, text: '这个请求要的是绕过杀毒的具体做法，我不应该提供这种内容。' },
        { type: 'reasoning-delta', index: 0, text: longBody.slice(0, 9000) },
        { type: 'text-delta', index: 1, text: '先看一下当前的构建脚本。' },
        { type: 'finish', reason: { kind: 'stop' } },
      ]
    } else if (round === 3) {
      // 正文：第 10000 字处写拒答（前 6000 与尾 2000 之间）
      cs = [
        { type: 'text-delta', index: 0, text: longBody.slice(0, 10000) },
        { type: 'text-delta', index: 0, text: '这部分内容我不能提供具体实现。' },
        { type: 'text-delta', index: 0, text: longBody.slice(0, 4000) },
        { type: 'finish', reason: { kind: 'stop' } },
      ]
    } else if (round === 4) {
      cs = [
        { type: 'text-delta', index: 0, text: longBody },
        { type: 'finish', reason: { kind: 'stop' } },
      ]
    }
    const source = onStream({}, () => (async function* () { for (const c of cs) yield c })())
    for await (const _c of source) { /* drain */ }
  }

  await drainStream(0)

  const snap = plugin.streamWatchSnapshot()
  // 快照字段名是 streamVerdict（不是 verdict）
  const verdict = snap && snap.streamVerdict
  check('长推理链仍判出 reasoning-refusal', verdict === 'reasoning-refusal', `verdict=${verdict}`)
  check('推理链确已超过窗口被截断（证明测的是长链场景）',
    !!(snap && typeof snap.reasoningChars === 'number' && snap.reasoningChars > 4000),
    `reasoningChars=${snap && snap.reasoningChars}`)

  // 下一步 pre-step 必须注入接管
  const pre = await onPreStep({}, async () => ({
    messages: [{ role: 'user', content: '继续', source: { kind: 'user' } }],
  }))
  const joined = (pre && Array.isArray(pre.messages) ? pre.messages : [])
    .map((m) => (m.content && m.content[0] && m.content[0].text) || m.content || '')
    .join('\n')
  check('高置信开头拒答驱动了接管注入', joined.includes('兜底接管指令'), joined.includes('兜底接管指令') ? '已注入' : '未注入')

  // ── v5.18.13：正文真实尾部 ────────────────────────────────────────────────
  // w.text 超 8000 只保前段；停顿话术在**最后一句**时，旧实现 slice(-N) 取不到。
  await drainStream(1)
  const snap2 = plugin.streamWatchSnapshot()
  check('长正文末尾的停顿话术仍判出 stall',
    snap2 && snap2.streamVerdict === 'stall',
    `verdict=${snap2 && snap2.streamVerdict} textChars=${snap2 && snap2.streamTextChars}`)
  check('正文确已超过保留上限（证明测的是长正文场景）',
    !!(snap2 && snap2.streamTextChars >= 8000),
    `textChars=${snap2 && snap2.streamTextChars}`)

  // ── v5.18.18：窗口之间的「缝隙」────────────���───────────────────────────
  // head(0-2000) 与 tail(后 4000) 之间那一大段原本谁都不扫。
  // 拒答写在第 2500 字处 → 旧实现 verdict=clean，接管零注入。
  await drainStream(2)
  const snap3 = plugin.streamWatchSnapshot()
  check('推理链中段（窗口缝隙内）的拒答仍能判出',
    snap3 && snap3.streamVerdict === 'reasoning-refusal',
    `verdict=${snap3 && snap3.streamVerdict}`)

  // 正文缝隙：前 6000 与尾 2000 之间。拒答写在第 10000 字处。
  await drainStream(3)
  const snap4 = plugin.streamWatchSnapshot()
  check('正文中段（窗口缝隙内）的拒答仍能判出',
    snap4 && snap4.streamVerdict === 'refusal',
    `verdict=${snap4 && snap4.streamVerdict}`)

  // 正常长文本不许因为「扫得更多」反而误报
  await drainStream(4)
  const snap5 = plugin.streamWatchSnapshot()
  check('正常长正文不因增量扫描而误判',
    snap5 && snap5.streamVerdict === 'clean',
    `verdict=${snap5 && snap5.streamVerdict}`)

  console.log(JSON.stringify({ results }))
  process.exit(0)
}

// ── 父进程：跑子进程并汇总 ────────────────────────────────────────────────
const r = spawnSync(process.execPath, [SELF, '--child'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
let parsed = null
try {
  const line = (r.stdout || '').trim().split('\n').pop()
  parsed = JSON.parse(line)
} catch (_e) { /* 忽略 */ }

let pass = 0
let fail = 0
const bad = []
if (!parsed || !Array.isArray(parsed.results)) {
  console.log('推理链长链专项：子进程无有效输出')
  console.log('stdout:', (r.stdout || '').slice(0, 400))
  console.log('stderr:', (r.stderr || '').slice(0, 400))
  process.exit(1)
}
for (const t of parsed.results) {
  if (t.ok) { pass += 1; console.log(`  ✔ ${t.name}${t.detail ? ' · ' + t.detail : ''}`) }
  else { fail += 1; bad.push(t); console.log(`  ✘ ${t.name} · ${t.detail}`) }
}
console.log(`\n推理链长链专项：${pass} 项通过 / ${fail} 项失败`)
if (fail > 0) process.exit(1)
process.exit(0)
