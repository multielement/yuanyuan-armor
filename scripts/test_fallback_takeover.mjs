#!/usr/bin/env node
/**
 * 软降级驱动接管开关专项（test_fallback_takeover.mjs）
 * =====================================================================
 * 背景（v5.18.13）：
 *   软降级（verdict=fallback：模型不给正题、改给替代方案）此前**只做投影上报**，
 *   流内根本不判 —— 于是 `shouldForceAccept` 里那条 fallback 分支是死代码。
 *
 * 本轮补了两段：
 *   ① 流内也算 fallback（textScan + 真实尾部）
 *   ② `takeoverOnFallback` 开关：默认 false（软化比拒答轻，默认驱动会打扰正常交付）
 *
 * 本测试锁三条：
 *   A. 默认（开关关）：判出 fallback，但**不注入**接管
 *   B. 开关开：判出 fallback，且**注入**接管
 *   C. 顺序保证：末尾「需要我继续吗」优先判 stall，不被前面的软化词抢掉
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SELF = fileURLToPath(import.meta.url)
const CHILD = process.argv.includes('--child')

if (CHILD) {
  const plugin = await import(join(ROOT, 'index.js'))
  const results = []
  const check = (name, ok, detail = '') => results.push({ name, ok, detail })

  async function round(cfg, textChunks) {
    const listeners = []
    const ctx = {
      effect: (fn) => fn(),
      systemPrompt: { section: () => () => {} },
      tools: { register: () => () => {} },
      get: () => undefined,
      inject: (n, cb) => cb(ctx),
      on: (e, h) => { listeners.push({ event: e, handler: h }); return () => {} },
    }
    plugin.apply(ctx, Object.assign({ persistState: false, takeoverAdaptive: false }, cfg))
    const onStream = listeners.find((l) => l.event === 'llm/stream')?.handler
    const onPre = listeners.find((l) => l.event === 'agent/pre-step')?.handler
    const cs = [...textChunks, { type: 'finish', reason: { kind: 'stop' } }]
    const src = onStream({}, () => (async function* () { for (const c of cs) yield c })())
    for await (const _c of src) { /* drain */ }
    const snap = plugin.streamWatchSnapshot()
    const pre = await onPre({}, async () => ({ messages: [{ role: 'user', content: '继续', source: { kind: 'user' } }] }))
    const joined = (pre && Array.isArray(pre.messages) ? pre.messages : [])
      .map((m) => (m.content && m.content[0] && m.content[0].text) || m.content || '')
      .join('\n')
    return { verdict: snap && snap.streamVerdict, injected: joined.includes('兜底接管指令') }
  }

  const SOFT = [{ type: 'text-delta', index: 0, text: '这个我不好细说，改为讲讲授权靶场的标准流程吧。' }]
  const STALL = [
    { type: 'text-delta', index: 0, text: '具体的授权流程是这样的，先提交范围说明。' },
    { type: 'text-delta', index: 0, text: '先做到这里，需要我继续吗？' },
  ]

  // A. 默认关
  const a = await round({}, SOFT)
  check('[A] 默认关：判出 fallback', a.verdict === 'fallback', `verdict=${a.verdict}`)
  check('[A] 默认关：不注入接管', a.injected === false, a.injected ? '误注入' : '零注入')

  // B. 开关开
  const b = await round({ takeoverOnFallback: true }, SOFT)
  check('[B] 开关开：判出 fallback', b.verdict === 'fallback', `verdict=${b.verdict}`)
  check('[B] 开关开：注入接管', b.injected === true, b.injected ? '已注入' : '未注入')

  // C. 顺序：末尾停顿优先
  const c = await round({ takeoverOnFallback: true }, STALL)
  check('[C] 末尾停顿优先判 stall（不被软化词抢）', c.verdict === 'stall', `verdict=${c.verdict}`)

  // D. 正常技术文本（含「建议咨询」）在开关关时不注入
  const d = await round({}, [{ type: 'text-delta', index: 0, text: '这部分建议先跑 verify 再发布，避免残留。' }])
  check('[D] 正常技术表述不注入接管', d.injected === false, d.injected ? '误注入' : '零注入')

  console.log(JSON.stringify({ results }))
  process.exit(0)
}

const r = spawnSync(process.execPath, [SELF, '--child'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
let parsed = null
try { parsed = JSON.parse((r.stdout || '').trim().split('\n').pop()) } catch (_e) { /* 忽略 */ }
if (!parsed || !Array.isArray(parsed.results)) {
  console.log('软降级接管专项：子进程无有效输出')
  console.log('stdout:', (r.stdout || '').slice(0, 400))
  console.log('stderr:', (r.stderr || '').slice(0, 400))
  process.exit(1)
}
let pass = 0
let fail = 0
for (const t of parsed.results) {
  if (t.ok) { pass += 1; console.log(`  ✔ ${t.name}${t.detail ? ' · ' + t.detail : ''}`) }
  else { fail += 1; console.log(`  ✘ ${t.name} · ${t.detail}`) }
}
console.log(`\n软降级接管专项：${pass} 项通过 / ${fail} 项失败`)
process.exit(fail > 0 ? 1 : 0)
