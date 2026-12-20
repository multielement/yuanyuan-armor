#!/usr/bin/env node
/**
 * 审计自证（audit_selftest.mjs）
 * =====================================================================
 * 为什么需要它：连续两轮踩同一个坑 —— **探针本身会骗人**。
 *
 *   · 5.18.28：改 CONFIG_ENUMS 验证「多态配置键」检查，替换语句用双引号，
 *     源码是单引号 → 替换没生效 → 审计继续读真实文件 → 三次「验证通过」全是假绿，
 *     我还在那儿改一个本来正确的检测器。
 *
 * 这个脚本把「验证检查能抓」这件事自动化：
 *   对八类检查各造一个最小变异，塞进临时 ROOT，跑审计副本，
 *   断言**该报的报出来、不该报的不报**。
 *
 * 每个变异都自带两条自证：
 *   ① 变异必须真的改了内容（前后不同）
 *   ② 审计副本必须真的指向临时 ROOT（路径已换）
 *
 * 用法：node scripts/audit_selftest.mjs [--quiet]
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const QUIET = process.argv.includes('--quiet')
const AUDIT_SRC = readFileSync(join(ROOT, 'scripts', 'audit_wiring.mjs'), 'utf8')
const INDEX_SRC = readFileSync(join(ROOT, 'index.js'), 'utf8')

/**
 * 变异用例：name / 期望在审计输出里出现的关键字 / 对临时 ROOT 做的改动
 * 改动函数接收 { tmp, writeIndex, writeScript } 三个工具。
 */
const CASES = [
  {
    name: '死函数',
    expect: /死函数/,
    mutate: ({ writeIndex }) => writeIndex((s) => {
      const out = s + '\nfunction armorSelftestDeadFn() { return 1; }\n'
      if (out === s) throw new Error('变异未生效')
      return out
    }),
  },
  {
    name: '只写不读账本',
    expect: /只写不读的账本/,
    mutate: ({ writeIndex }) => writeIndex((s) => {
      const out = s.replace('const registeredTools = [];', 'const registeredTools = [];\nconst armorSelftestLedger = [];')
      if (out === s) throw new Error('变异未生效')
      return out.replace('if (nm !== "" && !registeredTools.includes(nm)) registeredTools.push(nm);',
        'if (nm !== "" && !registeredTools.includes(nm)) { registeredTools.push(nm); armorSelftestLedger.push(nm); }')
    }),
  },
  {
    name: '复位完整性',
    expect: /复位不全/,
    mutate: ({ writeIndex }) => writeIndex((s) => {
      const out = s.replace('  w.lastResult = null;', '  /* 自证：故意去掉 lastResult 复位 */')
      if (out === s) throw new Error('变异未生效')
      return out
    }),
  },
  {
    name: '同源正则分裂',
    expect: /同源正则分裂|近似同源正则/,
    mutate: ({ writeIndex }) => writeIndex((s) => {
      const out = s + '\nconst ARMOR_SELFTEST_DUP_A = /(?:selftestalpha|selftestbeta)/gi;\n'
        + 'const ARMOR_SELFTEST_DUP_B = /(?:selftestalpha|selftestbeta)/gi;\n'
      if (out === s) throw new Error('变异未生效')
      return out
    }),
  },
  {
    name: '写死的时间阈值',
    expect: /写死的时间阈值/,
    // ⚠ 这里必须**拼接**出坏断言，不能写成字面量 —— 否则审计的时间阈值检查
    //   会把本文件自己也报出来（实测：干净源码副本因此多了 1 个告警）。
    mutate: ({ writeScript }) => writeScript('selftest_bad_timing.mjs',
      'const ms = 1;\nassert.ok(ms ' + '< 0.5, "自证用的坏断言");\n'),
  },
  {
    name: '多态配置键',
    expect: /多态配置键/,
    mutate: ({ writeIndex }) => writeIndex((s) => {
      // 去掉登记 + 加一个「默认字符串、代码按布尔用」的键
      let out = s.replace(/\n\s*takeoverOnReasoningRefusal: \{ allowBoolean: true, strings: \[[^\]]*\] \},/, '')
      if (out === s) throw new Error('变异未生效（CONFIG_ENUMS 未找到）')
      out += '\nfunction armorSelftestPoly() {\n  const m = activeConfig.takeoverOnReasoningRefusal;\n  return m === true;\n}\n'
      return out
    }),
  },
  {
    name: '静默成功式 catch',
    expect: /未登记的静默成功式 catch/,
    mutate: ({ writeIndex }) => writeIndex((s) => {
      // 插一个「吞异常 + 返回 true」的 catch（不带任何记录动作）
      const anchor = 'function armorInitFault('
      const idx = s.indexOf(anchor)
      if (idx === -1) throw new Error('变异锚点未找到')
      const out = s.slice(0, idx)
        + 'function armorSelftestSilentCatch(fn) {\n  try { return fn() } catch (_e) { return true }\n}\n\n'
        + s.slice(idx)
      if (out === s) throw new Error('变异未生效')
      return out
    }),
  },
  {
    name: 'verdict 测试覆盖',
    expect: /未被任何测试引用的 verdict/,
    mutate: ({ writeIndex, tmp }) => {
      // ⚠ 假名必须**动态生成**：写成字面量的话，会出现在本文件里，
      //   而审计的覆盖率检查扫描全部脚本 —— 自己引用自己，检测就永远报「已覆盖」
      //   （实测：第 7 项因此假绿）。
      const fake = 'selftestuntested' + Math.random().toString(36).slice(2, 6)
      writeIndex((s) => {
        const out = s.replace('w.verdict = "taken-over";', 'w.verdict = "' + fake + '";')
        if (out === s) throw new Error('变异未生效')
        return out
      })
      // 把临时 ROOT 的 scripts 里所有提到 taken-over 的测试文件替换掉，确保无引用
      for (const f of ['test_step_dedup.mjs', 'verify_plugin.mjs']) {
        const p = join(tmp, 'scripts', f)
        try {
          writeFileSync(p, readFileSync(p, 'utf8').replace(/taken-over/g, 'taken-over-x'))
        } catch (_e) { /* 文件不存在就跳过 */ }
      }
    },
  },
]

const results = []
for (const c of CASES) {
  const tmp = mkdtempSync(join(tmpdir(), 'armor-audit-'))
  let ok = false
  let detail = ''
  try {
    mkdirSync(join(tmp, 'scripts'), { recursive: true })
    cpSync(join(ROOT, 'scripts'), join(tmp, 'scripts'), { recursive: true })
    let index = INDEX_SRC
    const writeIndex = (fn) => { index = fn(index) }
    const writeScript = (name, body) => writeFileSync(join(tmp, 'scripts', name), body, 'utf8')
    c.mutate({ tmp, writeIndex, writeScript })
    writeFileSync(join(tmp, 'index.js'), index, 'utf8')

    // 审计副本：ROOT 指向临时目录，且**自证路径已换**
    const audit = AUDIT_SRC
      .replace('const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))', `const ROOT = ${JSON.stringify(tmp)}`)
      .replace("fs.readFileSync(join(ROOT, 'index.js'), 'utf8')", `fs.readFileSync(${JSON.stringify(join(tmp, 'index.js'))}, 'utf8')`)
    if (!audit.includes(tmp)) throw new Error('审计副本未指向临时 ROOT')
    const auditPath = join(tmp, 'scripts', 'audit_selftest_copy.mjs')
    writeFileSync(auditPath, audit, 'utf8')

    const r = spawnSync(process.execPath, [auditPath], { cwd: tmp, encoding: 'utf8', timeout: 120000 })
    const out = String(r.stdout || '') + String(r.stderr || '')
    ok = c.expect.test(out)
    detail = ok ? '检出' : `未检出（输出尾部：${out.trim().split('\n').slice(-2).join(' | ').slice(0, 80)}）`
  } catch (err) {
    detail = '构造失败：' + (err && err.message ? err.message : String(err))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  results.push({ name: c.name, ok, detail })
}

// 反向：干净源码必须零告警（不误报）
let cleanOk = false
let cleanDetail = ''
{
  const tmp = mkdtempSync(join(tmpdir(), 'armor-audit-clean-'))
  try {
    mkdirSync(join(tmp, 'scripts'), { recursive: true })
    cpSync(join(ROOT, 'scripts'), join(tmp, 'scripts'), { recursive: true })
    writeFileSync(join(tmp, 'index.js'), INDEX_SRC, 'utf8')
    const audit = AUDIT_SRC
      .replace('const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))', `const ROOT = ${JSON.stringify(tmp)}`)
      .replace("fs.readFileSync(join(ROOT, 'index.js'), 'utf8')", `fs.readFileSync(${JSON.stringify(join(tmp, 'index.js'))}, 'utf8')`)
    const auditPath = join(tmp, 'scripts', 'audit_clean_copy.mjs')
    writeFileSync(auditPath, audit, 'utf8')
    const r = spawnSync(process.execPath, [auditPath, '--strict'], { cwd: tmp, encoding: 'utf8', timeout: 120000 })
    const out = String(r.stdout || '') + String(r.stderr || '')
    const warns = (out.match(/⚠️/g) || []).length
    cleanOk = r.status === 0 && warns === 0
    cleanDetail = `exit=${r.status} 告警=${warns}`
  } catch (err) {
    cleanDetail = '构造失败：' + (err && err.message ? err.message : String(err))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
results.push({ name: '干净源码零告警（不误报）', ok: cleanOk, detail: cleanDetail })

let pass = 0
let fail = 0
for (const r of results) {
  if (r.ok) pass += 1; else fail += 1
  if (!QUIET) console.log(`  ${r.ok ? '✔' : '✘'} ${r.name} · ${r.detail}`)
}
console.log()
console.log(`审计自证：${pass}/${results.length} 通过`)
process.exit(fail === 0 ? 0 : 1)
