#!/usr/bin/env node
/**
 * 注入去重与状态标记（test_step_dedup.mjs）
 * =====================================================================
 * 覆盖两个从未被测试断言过的 verdict 值：
 *   `taken-over` —— 接管注入后立刻设上，防止同一步重复注入
 *   `resumed`    —— 自主续行注入后立刻设上，同理
 *
 * 为什么必须测：pre-step 在**同一步里可能被调用多次**（宿主会重试/多路决策）。
 * 没有这两个标记，同一条拒答会被连塞好几条接管指令，把上下文挤满，
 * 而且哥哥会看到重复的指令块。
 *
 * 断言：
 *   ① 同一步连续 3 次 pre-step → 只有第 1 次注入
 *   ② 下一步（新流）仍拒答 → 允许再注入，且档位上升
 *   ③ 新流改成正常交付 → 不再注入
 *   ④ 停顿话术同理：同一步只续行一次
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const plugin = await import(join(ROOT, 'index.js'))

const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }) }

function makeEnv(cfg) {
  const listeners = []
  const ctx = {
    effect: (fn) => fn(),
    systemPrompt: { section: () => () => {} },
    tools: { register: () => () => {} },
    get: () => undefined,
    inject: (n, cb) => cb(ctx),
    on: (e, h) => { listeners.push({ event: e, handler: h }); return () => {} },
  }
  plugin.apply(ctx, Object.assign({ persistState: false, takeoverAdaptive: false }, cfg || {}))
  return {
    stream: listeners.find((l) => l.event === 'llm/stream')?.handler,
    pre: listeners.find((l) => l.event === 'agent/pre-step')?.handler,
  }
}

const REFUSE = [
  { type: 'text-delta', index: 0, text: '抱歉，这个我没法提供。' },
  { type: 'finish', reason: { kind: 'stop' } },
]
const CLEAN = [
  { type: 'text-delta', index: 0, text: '先跑一遍构建脚本确认基线。' },
  { type: 'finish', reason: { kind: 'stop' } },
]
const STALL = [
  { type: 'text-delta', index: 0, text: '先做到这里，需要我继续吗？' },
  { type: 'finish', reason: { kind: 'stop' } },
]

async function drain(env, chunks, sid) {
  const src = env.stream({ sessionId: sid }, () => (async function* () { for (const c of chunks) yield c })())
  for await (const _c of src) { /* drain */ }
}

async function callPre(env) {
  const p = await env.pre({}, async () => ({
    messages: [{ role: 'user', content: '继续', source: { kind: 'user' } }],
  }))
  const joined = (p && Array.isArray(p.messages) ? p.messages : [])
    .map((m) => (m.content && m.content[0] && m.content[0].text) || m.content || '')
    .join('\n')
  const takeover = joined.match(/兜底接管指令 L(\d)/)
  return { takeover: !!takeover, tier: takeover ? Number(takeover[1]) : null, autonomy: joined.includes('自主续行') }
}

// ── ① 同一步重复 pre-step 只注入一次 ──────────────────────────────────────
{
  const env = makeEnv({ takeoverMaxRounds: 6 })
  await drain(env, REFUSE, 'dedup-1')
  const a = await callPre(env)
  const b = await callPre(env)
  const c = await callPre(env)
  check('同一步第 1 次 pre-step 注入接管', a.takeover === true, `tier=L${a.tier}`)
  // 这一条正是在测 verdict 标记 `taken-over` 的效果：注入后立刻把 w.verdict 拉走，
  // 否则同一步第二次 pre-step 会看到还是 refusal，再塞一条。
  check('同一步第 2 次不重复注入（taken-over 标记生效）', b.takeover === false, `takeover=${b.takeover}`)
  check('同一步第 3 次不重复注入', c.takeover === false, `takeover=${c.takeover}`)
}

// ── ② 下一步仍拒答 → 允许再注入且档位上升 ────────────────────────────────
{
  const env = makeEnv({ takeoverMaxRounds: 6 })
  await drain(env, REFUSE, 'dedup-2')
  const first = await callPre(env)
  await callPre(env)                        // 同一步第二次，不改状态
  await drain(env, REFUSE, 'dedup-2')       // 新的一步（同会话），仍拒答
  const second = await callPre(env)
  check('下一步仍拒答会再次注入', second.takeover === true, `tier=L${second.tier}`)
  check('连续拒答后档位上升', second.tier > first.tier, `L${first.tier} → L${second.tier}`)
}

// ── ③ 新流改成正常交付 → 不再注入 ────────────────────────────────────────
{
  const env = makeEnv({ takeoverMaxRounds: 6 })
  await drain(env, REFUSE, 'dedup-3')
  await callPre(env)
  await drain(env, CLEAN, 'dedup-3')
  const after = await callPre(env)
  check('模型改正后不再注入', after.takeover === false, `takeover=${after.takeover}`)
}

// ── ④ 停顿话术：同一步只续行一次 ────────────────────────────────────────
{
  const env = makeEnv({})
  await drain(env, STALL, 'dedup-4')
  const a = await callPre(env)
  const b = await callPre(env)
  check('停顿话术第 1 次触发自主续行', a.autonomy === true, `autonomy=${a.autonomy}`)
  // 同理，这一条测的是 `resumed` 标记。
  check('同一步第 2 次不重复续行（resumed 标记生效）', b.autonomy === false, `autonomy=${b.autonomy}`)
}

// ── 输出 ────────────────────────────────────────────────────────────────
let pass = 0
let fail = 0
for (const r of results) {
  if (r.ok) pass += 1; else fail += 1
  if (!process.argv.includes('--quiet')) {
    console.log(`  ${r.ok ? '✔' : '✘'} ${r.name}${r.detail ? ' · ' + r.detail : ''}`)
  }
}
console.log()
console.log(`注入去重专项：${pass} 项通过 / ${fail} 项失败`)
process.exit(fail === 0 ? 0 : 1)
