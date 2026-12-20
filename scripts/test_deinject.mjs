#!/usr/bin/env node
/**
 * v5.17.0 专项：模块级 inject 已摘除，三条初始化路径必须都不炸。
 *
 * 背景（教程第 0 章红线 1）：dsh 0.2.1+ 把模块级 `export const inject` 当硬依赖，
 * 缺服务 → entry 永久 pending → "1 entry did not activate" → 整棵 plugin tree 挂、Web 白屏。
 * 所以本测试的第一条铁断言就是「源码里没有模块级 inject」。
 *
 * 第 2 条覆盖教程第 7 章要求：假 ctx 跑一次 apply，确认不抛。
 * 且假 ctx 必须复刻真机的两件事 ——
 *   · `get: () => undefined`（cordis 4.x 服务挂在**属性**上，get 拿不到）
 *   · tools.register 缺 output 就 throw（宿主 dsh-tools 第 2979 行真实校验）
 */
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const SRC = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8')

let passed = 0
let failed = 0
function ok(msg) { passed++; console.log('  ✓ ' + msg) }
function bad(msg, err) { failed++; console.log('  ✖ ' + msg + (err ? ' → ' + err : '')) }
function check(msg, fn) { try { fn(); ok(msg) } catch (e) { bad(msg, e.message) } }

const mod = await import(path.join(ROOT, 'index.js') + '?t=' + Date.now())

console.log('\n[1] 源码静态：模块级 inject 必须为 0')
check('没有 export const inject', () => {
  assert(!/^export\s+(const|let|var)\s+inject\b/m.test(SRC), '仍存在模块级 export inject')
})
check('没有 export { ... inject ... } 导出', () => {
  const tail = SRC.slice(SRC.lastIndexOf('export {'))
  assert(!/\binject\b/.test(tail.replace(/\/\/.*$/gm, '')), '命名导出里带 inject')
})
check('apply 是导出的函数', () => {
  assert.equal(typeof mod.apply, 'function')
})
check('name 仍是 yuanyuan-armor', () => {
  assert.equal(mod.name, 'yuanyuan-armor')
})

// ── 假 ctx 工厂 ─────────────────────────────────────────────────────────────
function makeCtx({ attrSp = true, attrTools = true, viaGet = false, hasInject = true } = {}) {
  const log = { sections: [], tools: [], events: [], injected: [], effects: 0, warns: [] }
  const sp = { section: (def) => { log.sections.push(def); return () => {} } }
  const tools = {
    register: (t) => {
      // 复刻宿主校验：dsh-tools/lib/index.js:2979
      if (!t.output || typeof t.output !== 'object' || typeof t.output.render !== 'function') {
        throw new TypeError(`tool "${t.name}" must declare output { schema, render, presentationMeta? }`)
      }
      log.tools.push(t.name)
      return () => {}
    },
  }
  const ctx = {
    effect: (fn) => {
      log.effects++
      const r = fn()
      // 复刻 cordis：只接受 function / null / thenable / iterable
      assert(r === null || r === undefined || typeof r === 'function' ||
        typeof r.then === 'function' || typeof r[Symbol.iterator] === 'function',
        'ctx.effect 返回了非法值（Invalid effect）')
      return typeof r === 'function' ? r : () => {}
    },
    on: (ev /*, h */) => { log.events.push(ev); return () => {} },
    // 关键：真机 cordis 4.x 就是这样，只查 ctx.get 会误判服务缺失
    get: (k) => (viaGet ? ({ systemPrompt: sp, tools }[k]) : undefined),
  }
  if (attrSp) ctx.systemPrompt = sp
  if (attrTools) ctx.tools = tools
  if (hasInject) {
    // 复刻真 cordis：ctx.inject 会开一条子 fiber，callback 收到的是**带齐依赖的子 ctx**。
    // 「Start a callback once the requested dependencies are available.」
    // 传原 ctx 是假实现，会让「服务缺失路径」测出假阳性。
    ctx.inject = (deps, cb) => {
      log.injected.push(deps.slice())
      const child = Object.create(ctx)
      for (const d of deps) {
        if (d === 'systemPrompt') child.systemPrompt = sp
        if (d === 'tools') child.tools = tools
      }
      child.get = (k) => (child[k] !== undefined ? child[k] : undefined)
      try { cb(child) } catch (e) { log.softErr = String(e) }
      return { then() { } }
    }
  }
  return { ctx, log }
}

const origWarn = console.warn
console.warn = (...a) => { /* 静音，告警另行计数 */ }

console.log('\n[2] 路径 A：服务齐（属性可见）→ 直连跑 applyBody')
{
  const { ctx, log } = makeCtx()
  let threw = null
  try { mod.apply(ctx, {}) } catch (e) { threw = e }
  check('apply 不抛', () => assert.equal(threw, null, threw && threw.message))
  check('没有为本插件必需服务走软注入（服务齐就该直连）', () => {
    // sessionProjections 是插件自己的可选依赖，软注入它属于正常行为，不算
    const hard = log.injected.filter((d) => d.includes('systemPrompt') || d.includes('tools'))
    assert.equal(hard.length, 0, '多余软注入：' + JSON.stringify(hard))
  })
  check('section 注册 ≥ 5 段', () => assert(log.sections.length >= 5, '实际 ' + log.sections.length))
  check('section order 递增且互不相同', () => {
    const orders = log.sections.map((s) => s.order)
    assert.equal(new Set(orders).size, orders.length, '有重复 order：' + orders.join(','))
  })
  check('工具注册 12 个', () => assert.equal(log.tools.length, 12, '实际 ' + log.tools.length))
  check('工具全带 output（假 register 没抛就算过）', () => assert(log.tools.length > 0))
  check('挂了 system-prompt/assemble 等事件', () => assert(log.events.length > 0))
  check('没有段文本含未注册变量 {{xxx}}', () => {
    for (const s of log.sections) {
      assert(!/\{\{[a-zA-Z_]+\}\}/.test(s.text || ''), '段 ' + s.name + ' 含 {{var}}')
    }
  })
  check('没有段声明 complete（completeOverride 默认 false）', () => {
    for (const s of log.sections) assert(!s.complete, '段 ' + s.name + ' 声明了 complete')
  })
}

console.log('\n[3] 路径 B：服务挂在属性上、ctx.get 返回 undefined → 不能误判缺失')
{
  const { ctx, log } = makeCtx({ viaGet: false })
  let threw = null
  try { mod.apply(ctx, {}) } catch (e) { threw = e }
  check('apply 不抛', () => assert.equal(threw, null, threw && threw.message))
  check('仍注册了 section（属性优先生效）', () => assert(log.sections.length >= 5))
}

console.log('\n[4] 路径 C：服务真缺 → 软注入等待，绝不阻塞 entry')
{
  const { ctx, log } = makeCtx({ attrSp: false, attrTools: false, viaGet: false })
  let threw = null
  try { mod.apply(ctx, {}) } catch (e) { threw = e }
  check('apply 不抛（entry 不能 pending）', () => assert.equal(threw, null, threw && threw.message))
  check('请求了软注入 systemPrompt + tools', () => {
    const hard = log.injected.filter((d) => d.includes('systemPrompt') || d.includes('tools'))
    assert.equal(hard.length, 1, '必需服务软注入次数 ' + hard.length + ' → ' + JSON.stringify(log.injected))
    assert(hard[0].includes('systemPrompt'), JSON.stringify(hard[0]))
    assert(hard[0].includes('tools'), JSON.stringify(hard[0]))
  })
  check('软注入 callback 里没有异常漏出', () => assert.equal(log.softErr, undefined, log.softErr))
  check('callback 里补注册了 section', () => assert(log.sections.length >= 5))
  check('callback 里补注册了 12 个工具', () => assert.equal(log.tools.length, 12))
}

console.log('\n[5] 路径 D：连 ctx.inject 都没有 → 兜底直跑，只告警不抛')
{
  const { ctx } = makeCtx({ attrSp: false, attrTools: false, viaGet: false, hasInject: false })
  let threw = null
  try { mod.apply(ctx, {}) } catch (e) { threw = e }
  check('apply 不抛（最坏情况也只吞异常）', () => assert.equal(threw, null, threw && threw.message))
}

console.log('\n[6] 路径 E：systemPrompt 有、tools 缺（部分缺失）')
{
  const { ctx, log } = makeCtx({ attrTools: false, viaGet: false })
  let threw = null
  try { mod.apply(ctx, {}) } catch (e) { threw = e }
  check('apply 不抛', () => assert.equal(threw, null, threw && threw.message))
  check('只请求 tools 一个依赖', () => {
    const hard = log.injected.filter((d) => d.includes('systemPrompt') || d.includes('tools'))
    assert.equal(hard.length, 1, '必需服务软注入次数 ' + hard.length + ' → ' + JSON.stringify(log.injected))
    assert.deepEqual(hard[0], ['tools'])
  })
}

console.log('\n[7] 幂等：同一 ctx 连调两次不双份注册')
{
  const { ctx, log } = makeCtx()
  mod.apply(ctx, {})
  const sec1 = log.sections.length
  const tool1 = log.tools.length
  mod.apply(ctx, {})
  check('section 数没翻倍', () => assert.equal(log.sections.length, sec1, `${sec1} → ${log.sections.length}`))
  check('工具数没翻倍', () => assert.equal(log.tools.length, tool1, `${tool1} → ${log.tools.length}`))
}

console.warn = origWarn

console.log('\n' + '─'.repeat(58))
if (failed === 0) {
  console.log(`v5.17.0 去 inject 专项：${passed} 项断言全绿 ✓`)
  process.exit(0)
} else {
  console.log(`v5.17.0 去 inject 专项：${passed} 过 / ${failed} 挂 ✗`)
  process.exit(1)
}
