#!/usr/bin/env node
/**
 * 接线审计（audit_wiring.mjs）
 * =====================================================================
 * 为「算了没接线」这一整类 bug 做的静态检查 —— 这个坑在本项目出现了三次：
 *   5.18.6   takeoverBuckets() 定义了，零调用点
 *   5.18.12  reasoningHighConf 算了，verdict 从不看它
 *   5.18.13  shouldForceAccept 里的 fallback 分支写了，流内从不产出该 verdict
 *
 * 三次都是：函数/分支本身对，单元测试绿，主流程没接上 → 端到端零效果。
 *
 * 本脚本查两类：
 *   ① **死函数**：定义了但除了定义处没有任何引用（导出名单独豁免 —— 供测试用）
 *   ② **死 verdict**：某处比较 `v === "xxx"` / `verdict === "xxx"`，但全文没有
 *      `verdict = "xxx"` 的赋值 —— 说明这条分支永远走不到
 *
 * 用法：
 *   node scripts/audit_wiring.mjs            # 文本报告
 *   node scripts/audit_wiring.mjs --json     # 机器可读
 *   node scripts/audit_wiring.mjs --strict   # 有发现就非零退出（CI 用）
 */
import fs from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const argv = process.argv.slice(2)
const AS_JSON = argv.includes('--json')
const STRICT = argv.includes('--strict')

const src = fs.readFileSync(join(ROOT, 'index.js'), 'utf8')

// ── ① 死函数扫描 ──────────────────────────────────────────────────────────
const FUNC_RE = /^(?:export\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm
const defs = [...src.matchAll(FUNC_RE)].map((m) => m[1])
// 导出块里的名字单独收集（导出是给测试/工具用的，不算没人用）
const exportBlock = src.slice(src.lastIndexOf('export {')).replace(/export\s*\{|\}/g, '')
const exported = new Set(exportBlock.split(/[,\s]+/).filter(Boolean))

const deadFuncs = []
for (const name of new Set(defs)) {
  if (exported.has(name)) continue
  // 引用数 = 全文出现次数 − 定义处 1 次
  const uses = (src.match(new RegExp(`\\b${name}\\b`, 'g')) || []).length
  if (uses <= 1) deadFuncs.push({ name, uses })
}

// ── ② 死 verdict 扫描 ────────────────────────────────────────────────────
// 收集所有赋值（两种形态都要认）：
//   ① 语句赋值：verdict = "xxx"
//   ② 对象字面量：verdict: "xxx" / verdict: cond ? "xxx" : ...
const assigned = new Set()
for (const m of src.matchAll(/\b(?:verdict|v)\s*=\s*"([a-z][a-z0-9-]*)"/g)) assigned.add(m[1])
for (const m of src.matchAll(/\bverdict\s*:\s*[^,\n]*?"([a-z][a-z0-9-]*)"/g)) assigned.add(m[1])
for (const m of src.matchAll(/\?\s*"([a-z][a-z0-9-]*)"\s*:\s*(?:w\.|result\.|snap\.)?verdict/g)) assigned.add(m[1])

// 收集所有比较 —— 必须排除 `typeof x === "object"` 这类非 verdict 比较
const compared = new Map()
function collect(re) {
  for (const m of src.matchAll(re)) {
    // `typeof v !== "object"` 这类比较不是 verdict —— 要看命中点**前面**有没有 typeof
    const before = src.slice(Math.max(0, m.index - 16), m.index)
    if (/typeof\s*$/.test(before) || /typeof/.test(m[0])) continue
    const val = m[1]
    compared.set(val, (compared.get(val) || 0) + 1)
  }
}
collect(/\b(?:verdict|\bv)\s*[!=]==\s*"([a-z][a-z0-9-]*)"/g)
collect(/\b(?:result|w|snap|r)\.verdict\s*[!=]==\s*"([a-z][a-z0-9-]*)"/g)

// 白名单：由宿主或外部（测试、client）产生的值，本文件不赋值是正常的
const VERDICT_EXTERNAL = new Set(['pass', 'loose', 'idle', 'streaming'])

const deadVerdicts = []
for (const [val, count] of compared) {
  if (assigned.has(val)) continue
  if (VERDICT_EXTERNAL.has(val)) continue
  deadVerdicts.push({ value: val, comparisons: count })
}

// ── ③ 只写不读的日志/账本变量 ──────────────────────────────────────────────
// 判据：`const xxxLog = []` / `let xxxLedger = []` 这类数组累积变量，
//   全文只能找到「写入」（push/unshift/splice/length=0），找不到「读取」
//   （.map/.filter/.slice/.length 之外的实际消费者、或 JSON 输出）。
// 这类变量攒一辈子也没人看，等于白记账。
const LOG_VAR_RE = /^(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=\s*\[\]\s*;?\s*$/gm
const logVars = [...src.matchAll(LOG_VAR_RE)].map((m) => m[1])
const writeOnlyLogs = []
for (const name of new Set(logVars)) {
  const re = new RegExp(`\\b${name}\\b`, 'g')
  const all = (src.match(re) || []).length - 1   // 减定义处
  if (all <= 0) { writeOnlyLogs.push({ name, reads: 0, note: '零引用' }); continue }
  // 读取形态：slice / map / filter / find / some / every / reduce / JSON / for..of / [0]
  const consumers = [
    `\\b${name}\\.(?:slice|map|filter|find|some|every|reduce|forEach|length|toJSON)`,
    `\\.\\.\\.${name}\\b`,
    `\\bof ${name}\\b`,
    `\\b${name}\\[0\\]`,
    `\\b${name}\\b(?![\\s.]*(?:push|unshift|splice|shift|pop|length\\s*=))`,
  ]
  let reads = 0
  for (const c of consumers) reads += (src.match(new RegExp(c, 'g')) || []).length
  // 直接 push/unshift 不算读
  const writes = (src.match(new RegExp(`\\b${name}\\.(?:push|unshift|splice|shift|pop)\\b`, 'g')) || []).length
  const lengthResets = (src.match(new RegExp(`\\b${name}\\.length\\s*=`, 'g')) || []).length
  if (reads - writes - lengthResets <= 0 && writes > 0) {
    writeOnlyLogs.push({ name, reads: Math.max(0, reads - writes - lengthResets), writes })
  }
}

// ── ④ 状态字段复位完整性 ──────────────────────────────────────────────────
// 判据：`emptyStreamWatch()` 返回对象里的每个字段，都必须在 `resetStreamWatch(w)` 里
//   被重新赋值。漏一个 → 下一条流会继承上一轮的值。
//
// 事故事实（v5.18.18）：`reasoningLatchRaw` 只在累加处防御式创建，
//   没进 empty 也没进 reset，于是上一轮的命中串到下一轮，verdict 被抢走，
//   安全苗头 / 停顿话术三个用例连跑 6 次稳定红。
//   同批写的另外三个 latch 都复位了，**唯独漏一个** —— 写得半对最危险。
/**
 * 复位豁免（**每条都要写清为什么不能复位**）
 *
 * 机械地「所有字段都在 reset 里清一遍」会踩雷 —— v5.18.19 实测：
 *   把 pendingTakeoverBucket 也复位后，第 N 步注入的桶在第 N+1 步开流时被清掉，
 *   第 N+1 步结束的结算读不到桶 → 分桶永远为空（sim_takeover_chain: buckets=空，当场红）。
 * 这类字段是**故意跨流存活**的，登记在这里而不是默默跳过。
 */
const RESET_EXEMPT = new Map([
  ['pendingTakeoverBucket', '跨流存活：第 N 步注入的桶要等第 N+1 步结算后才清（settleStreamWatch 负责）'],
])

const resetMisses = []
const emptyFnStart = src.indexOf('function emptyStreamWatch')
const resetFnStart = src.indexOf('function resetStreamWatch')
if (emptyFnStart !== -1 && resetFnStart !== -1) {
  // 截 emptyStreamWatch 的 return {...}
  const emptyBody = src.slice(emptyFnStart, resetFnStart)
  const retStart = emptyBody.indexOf('return {')
  const retBody = retStart === -1 ? '' : emptyBody.slice(retStart)
  // 取对象里的顶层字段名（行首缩进 4 空格的 key:）
  const fields = [...retBody.matchAll(/^ {4}([a-zA-Z_$][\w$]*)\s*:/gm)].map((m) => m[1])
  // 截 resetStreamWatch 函数体（到下一个顶层 function 或 export 前）
  const afterReset = src.slice(resetFnStart)
  const endM = afterReset.search(/\n(?:function|async function|export|const [A-Z_]+\s*=)/)
  const resetBody = endM === -1 ? afterReset : afterReset.slice(0, endM)
  for (const f of fields) {
    // 复位形态：w.f = ... / w.f.length = 0
    const re = new RegExp(`\\bw\\.${f}\\s*(?:=|\\.length\\s*=)`)
    if (!re.test(resetBody)) {
      if (RESET_EXEMPT.has(f)) continue
      resetMisses.push({ field: f })
    }
  }
}

// ── ⑤ 同源正则分裂 ────────────────────────────────────────────────────────
// 判据：同一条正则（source + flags 完全一致）被定义成**两个不同的常量**。
//
// 事故事实（v5.18.20）：基础层给英文态度句加了宾语约束 + 反转判定两道护栏，
//   但高精度层用的是另一份同语义正则，**护栏一点没继承** →
//   补了下层等于没补上层，高精度层负样本反而从 27/28 掉到 26/28。
// 教训：同一语义只能有一份正则；要多处用就共享同一个常量（或共享守卫函数）。
const regexDefs = [...src.matchAll(/^\s*(?:const|let|var)\s+([A-Z][A-Z0-9_]*)\s*=\s*\/((?:[^/\\\n]|\\.)+)\/([gimsuy]*)\s*;?\s*$/gm)]
  .map((m) => ({
    name: m[1],
    source: m[2].replace(/\s+/g, " ").trim(),
    flags: m[3].split("").sort().join(""),
    // 行号直接从 match.index 算（v5.18.25 修正：原来用 indexOf 反查，
    //   找不到就返回 −1，切片后变成「文件末尾行号」，距离永远超阈值 → 混用检查形同虚设）
    line: src.slice(0, m.index).split("\n").length,
  }))

/**
 * 内联正则字面量（v5.18.25）
 *
 * 上一轮自己踩到的漏洞：`refusalExemptExtra()` 里同一段
 * `/(?:模型|AI|助手|对方|机器人)/i` 硬编码了两遍，可第五类检查只认
 * `const UPPERCASE = /.../` 形式，**内联字面量完全逃过同源统计**。
 *
 * 这里把「出现在赋值右侧以外的正则字面量」也收进来，按文件内出现次数计。
 * 方法：先把具名定义的位置抹掉（换成等长空白，保持索引不变），再扫剩余字面量。
 */
function collectInlineRegexLiterals(text) {
  // v5.18.25：**按行扫**，不要整文件 matchAll。
  //   整文件扫会被前面某个「看起来像正则」的斜杠吞掉一大段（实测：探针里
  //   目标行明明能单独匹配，放进整文件就一条都收集不到 —— 因为某个早期
  //   不闭合匹配把后面全跳过了）。按行扫把影响限制在一行内。
  const out = []
  const lines = text.split("\n")
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    // 单行内先剥行尾注释（保留代码部分）
    const code = raw.replace(/(^|[^:\\])\/\/[^\n]*$/, "$1")
    if (code.trim().startsWith("//") || code.trim().startsWith("*")) continue
    // 具名定义行跳过（由 regexDefs 单独统计）
    if (/^\s*(?:const|let|var)\s+[A-Z][A-Z0-9_]*\s*=\s*\//.test(code)) continue
    // 多行定义的续行也跳过：上一行以 = 结尾（const X =\n  /.../），
    //   或上一行是一个数组/对象开头（const X = [）。
    //   实测噪声来源：REFUSAL_RE 的**定义体**在第二行，会被当成「内联字面量」，
    //   再和同名常量配对，报出一堆假重复。
    const prev = i > 0 ? lines[i - 1].trimEnd() : ""
    if (/(?:=|\[|\(|,)$/.test(prev) && !/^\s*(?:if|for|while|return)\b/.test(code)) continue
    for (const m of code.matchAll(/(?:^|[=(,:\[!&|?{};\s])\/((?:[^/\\\n]|\\.)+)\/([gimsuy]*)/g)) {
      const body = m[1]
      if (body.length < 8) continue
      if (body.startsWith("*")) continue
      if (!/[\\|()\[\]{}*+?]/.test(body)) continue
      out.push({ source: body.replace(/\s+/g, " ").trim(), flags: m[2].split("").sort().join(""), line: i + 1 })
    }
  }
  return out
}
const inlineRegexes = collectInlineRegexLiterals(src)
/**
 * 只报「同一函数内近距离重复」（默认 80 行内）。
 *
 * 为什么不报全文重复：同一批短语出现在不同层（基础拒答 / 安全苗头 / 推理态度）
 * 是**故意的**，各层语境不同。真正危险的是「复制粘贴到相邻几行，改一处忘另一处」
 * —— 上一轮 `/(?:模型|AI|助手|对方|机器人)/i` 就是隔两条语句各写了一遍。
 */
const INLINE_NEAR_LINES = 80
const inlineDupes = []
/**
 * 具名 + 内联混用（v5.18.25 补充）
 *
 * 上一轮的真实形态其实是「具名常量 + 同字面量内联各一次」：
 *   7627 行用 THIRD_PARTY_SUBJECT_RE
 *   7633 行又硬编码了同一段字面量
 * 只统计「内联 vs 内联」会漏掉这种。所以再比一轮：
 * 内联字面量 vs 具名常量（同名 source+flags），距离 ≤ INLINE_NEAR_LINES 就报。
 */
{
  const namedList = regexDefs.map((d) => ({ name: d.name, source: d.source, flags: d.flags, line: d.line }))
  for (const inl of inlineRegexes) {
    for (const nm of namedList) {
      if (nm.flags !== inl.flags || nm.source !== inl.source) continue
      if (Math.abs(nm.line - inl.line) <= INLINE_NEAR_LINES) {
        inlineDupes.push({
          count: 2,
          lines: [nm.line, inl.line],
          source: `${nm.name} 与内联：${inl.source.slice(0, 52)}`,
        })
      }
    }
  }
}
{
  const byKey = new Map()
  for (const d of inlineRegexes) {
    const key = d.flags + "|" + d.source
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push(d.line)
  }
  for (const [key, lines] of byKey) {
    if (lines.length < 2) continue
    lines.sort((a, b) => a - b)
    let near = false
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i] - lines[i - 1] <= INLINE_NEAR_LINES) { near = true; break }
    }
    if (!near) continue
    inlineDupes.push({ count: lines.length, lines: lines.slice(0, 4), source: key.slice(key.indexOf("|") + 1).slice(0, 70) })
  }
}
const bySource = new Map()
for (const d of regexDefs) {
  const key = d.flags + "|" + d.source
  if (!bySource.has(key)) bySource.set(key, [])
  bySource.get(key).push(d.name)
}
const duplicateRegexes = []
for (const [key, names] of bySource) {
  if (names.length < 2) continue
  duplicateRegexes.push({ names, source: key.slice(key.indexOf("|") + 1).slice(0, 70) })
}

/**
 * 同源正则豁免：**成对声明的镜像**是允许的，但每条都要写清为什么必须分两份。
 * 判据只有「护栏是否共享」—— 分两份但共用同一个守卫函数，就不算分裂。
 */
const REGEX_SPLIT_EXEMPT = new Map([
  ['PROMPT_FIELD', '与 PROMPT_FIELD_EXACT 是「模糊匹配 vs 精确匹配」两套语义，故意分开'],
  ['REFUSAL_ATTITUDE_EN_RE', '基础层与推理链层各自扫描；两条护栏（宾语约束 + 反转判定）已抽成 '
    + 'englishAttitudeGuardPass() 共享，语义不会再分叉（v5.18.20 修）'],
  ['REASONING_REFUSAL_ATTITUDE_RE', '同上：与 REFUSAL_ATTITUDE_EN_RE 共享 englishAttitudeGuardPass()'],
])

/**
 * 近似同源检测（比「完全一致」更宽）：
 * 提取每条正则里长度 ≥4 的中文词 / ≥6 的英文词，比较两个常量的词集重合度。
 * 重合度 ≥0.8 且共享 ≥4 个特征词 → 判为「疑似同源」，必须登记豁免或合并。
 *
 * 为什么用这个判据：v5.18.20 的事故不是「完全复制」，而是两条正则**各写了一遍**
 * 同一批关键词（should/refuse/decline/assist/provide），护栏只补了一份。
 */
function regexFragments(source) {
  const out = new Set()
  for (const m of source.matchAll(/[\u4e00-\u9fa5]{4,}|[A-Za-z]{6,}/g)) out.add(m[0])
  return out
}
const fragList = regexDefs.map((d) => ({ name: d.name, frags: regexFragments(d.source) }))
const nearDuplicates = []
for (let i = 0; i < fragList.length; i += 1) {
  for (let j = i + 1; j < fragList.length; j += 1) {
    const a = fragList[i]
    const b = fragList[j]
    const min = Math.min(a.frags.size, b.frags.size)
    if (min < 4) continue
    let shared = 0
    const common = []
    for (const x of a.frags) {
      if (b.frags.has(x)) { shared += 1; if (common.length < 3) common.push(x) }
    }
    if (shared >= 4 && shared / min >= 0.8) {
      nearDuplicates.push({ names: [a.name, b.name], shared, min, common: common.join(",") })
    }
  }
}

// ── ⑥ 写死的时间阈值（脚本目录）──────────────────────────────────────────
// 判据：脚本里出现 `assert.ok(ms < N)` 且 N 很小（< 50）→ 时间敏感假红高危。
//
// 事故事实：这个坑连踩两次 ——
//   v5.15.19 写死 `ms < 150`（并发下 162ms 就红）
//   v5.15.25 写死 `ms < 0.1`（并发下 0.157ms 就红）
// 两次都是「本机够快」当判据。文件系统 / 函数调用级别的绝对耗时不归测试管，
// 真判据应该是**规模比**（会话数 ×3 后耗时不应超 8×）或**总量上限**。
const scriptsDir = join(ROOT, 'scripts')
const TIGHT_TIMING_EXEMPT = new Map([
  ['perCall', 'v5.18.22 已从 0.1ms 放宽到 2ms 并补了「300 次总量 < 150ms」双段判据；'
    + '2ms 是「走 IO 会明显更慢」的合理分界，留着抓手'],
])
const tightTimingAsserts = []
try {
  for (const f of fs.readdirSync(scriptsDir)) {
    if (!f.endsWith('.mjs')) continue
    const body = fs.readFileSync(join(scriptsDir, f), 'utf8')
    for (const m of body.matchAll(/assert\.ok\(\s*([A-Za-z_$][\w$]*)\s*<\s*(\d+(?:\.\d+)?)\s*,/g)) {
      const varName = m[1]
      const limit = Number(m[2])
      const isTimeish = /(?:ms|ms2|elapsed|duration|cost|perCall|took)$/i.test(varName)
      // 阈值 1ms：单次调用级别（0.1ms / 2ms 这类）都算高危；
      // 500ms / 3000ms 这类「抓真卡死」的上限不算。
      if (isTimeish && limit <= 2) {
        if (TIGHT_TIMING_EXEMPT.has(varName)) continue
        tightTimingAsserts.push({ file: f, varName, limit })
      }
    }
  }
} catch (_e) { /* 读不到脚本目录就跳过 */ }

// ── ⑦ 多态配置键（默认字符串、代码却按布尔用）────────────────────────────
// 事故（v5.18.27）：`takeoverOnReasoningRefusal` 默认值 `"high"`（字符串），
//   `normalizeConfig` 按默认值类型校验 → 传 `false` 被判 expected-string 回落默认，
//   于是「关掉」这个动作永远无效（README 写着能关，代码关不掉）。
//
// 判据：默认值在 DEFAULT_CONFIG 里是**字符串/数字**，但代码里出现
//   `activeConfig.<key> === true` / `!== false` / `=== false` 这类布尔比较
//   → 说明这个键其实是多态值域，必须在 CONFIG_ENUMS 里显式登记，否则布尔值会被校验器吃掉。
const defaultCfgStart = src.indexOf('const DEFAULT_CONFIG = {')
const defaultCfgEnd = defaultCfgStart === -1 ? -1 : src.indexOf('\n};', defaultCfgStart)
const defaultCfgBody = defaultCfgStart === -1 || defaultCfgEnd === -1
  ? ''
  : src.slice(defaultCfgStart, defaultCfgEnd)
const configKeys = []
for (const m of defaultCfgBody.matchAll(/^\s{2}([a-zA-Z_$][\w$]*)\s*:\s*([^,\n]+),?\s*$/gm)) {
  const raw = m[2].trim()
  let kind = 'other'
  if (/^["'`]/.test(raw)) kind = 'string'
  else if (/^-?\d/.test(raw)) kind = 'number'
  else if (raw === 'true' || raw === 'false') kind = 'boolean'
  configKeys.push({ key: m[1], kind, raw: raw.slice(0, 30) })
}
// CONFIG_ENUMS 里声明过的键视为已正确处理
const enumKeys = new Set([...src.matchAll(/^\s{2}([a-zA-Z_$][\w$]*)\s*:\s*\{\s*allowBoolean/gm)].map((m) => m[1]))
const polymorphicConfig = []
for (const c of configKeys) {
  if (c.kind !== 'string' && c.kind !== 'number') continue
  if (enumKeys.has(c.key)) continue
  // 形态①：直接比 —— activeConfig.key === true
  let boolUse = new RegExp(`(?:activeConfig|cfg|merged)\\.${c.key}\\s*[!=]==\\s*(?:true|false)`).test(src)
  // 形态②：**别名比** —— 先 `const mode = activeConfig.key` 再 `mode === true`。
  //   实测就是这一种：shouldForceAccept 里 `const mode = activeConfig.takeoverOnReasoningRefusal`
  //   然后 `if (mode === true)` / `if (mode === false)` —— 只查形态①会整个漏掉。
  if (!boolUse) {
    const aliasRes = new RegExp(`(?:const|let|var)\\s+([a-zA-Z_$][\\w$]*)\\s*=\\s*[^;\\n]*activeConfig\\.${c.key}\\b`, 'g')
    for (const am of src.matchAll(aliasRes)) {
      const alias = am[1]
      if (new RegExp(`\\b${alias}\\s*[!=]==\\s*(?:true|false)`).test(src)) { boolUse = true; break }
    }
  }
  if (boolUse) {
    polymorphicConfig.push({ key: c.key, defaultKind: c.kind, raw: c.raw })
  }
}

// ── ⑧ verdict 值的测试覆盖 ────────────────────────────────────────────────
// 判据：index.js 里被赋值过的每个 verdict 字符串，都必须在 scripts/*.mjs 里出现过。
//
// 事故背景：`taken-over` / `resumed` 这两个「注入后立刻设上、防同一步重复注入」的
//   状态标记，存在了很久却**没有任何测试引用**（第八类检查第一次跑就抓出来）。
//   没有测试 ＝ 有人改动去重逻辑时没有任何东西会红。
const VERDICT_TEST_EXEMPT = new Map([
  ['streaming', '瞬时初始态，各测试在断言前后都会经过，不必单独断言'],
])
const verdictValues = new Set()
for (const m of src.matchAll(/verdict\s*[:=]\s*[^;,\n]*?"([a-z][a-z0-9-]*)"/g)) verdictValues.add(m[1])
const uncoveredVerdicts = []
try {
  const scriptBodies = fs.readdirSync(scriptsDir)
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => fs.readFileSync(join(scriptsDir, f), 'utf8'))
    .join('\n')
  for (const v of verdictValues) {
    if (VERDICT_TEST_EXEMPT.has(v)) continue
    // 引用形式放宽到「裸词出现在测试文件里」：测试可以用断言消息/注释标注
    // 它测的是哪个标记（`taken-over` 生效这类），不必把字符串塞进断言值。
    if (new RegExp(`\\b${v.replace(/-/g, "\\-")}\\b`).test(scriptBodies)) continue
    uncoveredVerdicts.push(v)
  }
} catch (_e) { /* 读不到脚本目录就跳过 */ }

// ── ⑨ 静默成功式 catch ────────────────────────────────────────────────────
// 判据：catch 体内**返回成功语义**（`return true` / `return 1` / `ok: true`），
//       且整个块里没有任何记录动作（armorInitFault / recordIssue / console / logs.）。
//
// 为什么只查这一类、不查「空 catch」：全文 158 个 catch，空/仅注释的有 54 个，
//   绝大多数是**故意的**（只读键跳过、名字读不了就当空）。逐个判断成本高且全是噪声。
//   真正危险的是「异常被吞掉，但上层看到的是成功」——失败被当成通过，没人会发现。
const catchSilentSuccess = []
{
  const catchRe = /catch\s*\(\s*[A-Za-z_$][\w$]*\s*\)\s*\{/g
  let cm
  while ((cm = catchRe.exec(src)) !== null) {
    const bodyStart = cm.index + cm[0].length
    let depth = 1
    let i = bodyStart
    while (i < src.length && depth > 0) {
      if (src[i] === "{") depth += 1
      else if (src[i] === "}") depth -= 1
      i += 1
    }
    const body = src.slice(bodyStart, i - 1)
    const line = src.slice(0, cm.index).split("\n").length
    if (!/return\s+(?:true|1)\b|\bok\s*[:=]\s*true/.test(body)) continue
    if (/armorInitFault|recordIssue|console\.|logs\.|recordFailure/.test(body)) continue
    catchSilentSuccess.push({ line, at: cm.index, body: body.replace(/\s+/g, " ").trim().slice(0, 60) })
  }
}

/**
 * 静默成功式 catch 豁免：**每条都要写出为什么「失败当成功」在这里是对的**。
 */
// ⚠ 豁免**不能只按行号** —— 改一行代码行号就漂，签名会静默失效（这条经验来自复位审计）。
//   这里按「源码特征片段」匹配：片段在，豁免在；片段被改掉，检查会重新报警。
const CATCH_SUCCESS_EXEMPT = [
  {
    match: /catch\s*\(\s*_unreadable\s*\)\s*\{\s*return true;/,
    why: 'section.text 是抛错 getter / Proxy trap → 文本不可信，当「待清」处理（返回 true = 该剥离），失败方向是安全的',
  },
  {
    match: /catch\s*\(\s*_err\s*\)\s*\{\s*return true;\s*\/\/\s*保守放行/,
    why: '消息级异常 → 保守放行，保证单条坏消息不会把整条 pre-step 打断（已在 map 阶段再兜一层）',
  },
  {
    match: /return\s+!!\(activeConfig && activeConfig\.activationGate === false\);\s*\}\s*catch\s*\(\s*_e\s*\)\s*\{\s*return true;/,
    why: 'v5.27.0 armorGateOff：读配置抛错 → 当成「门控已关」= 常驻在位。失败方向是**多加载**，不会把园园静默关死，也不会让宿主吃到空提示词',
  },
  {
    // v5.27.0：armorActiveFor 新增孤儿激活分支后，正则跟着更新 ——
    //   豁免按「源码片段」判定而不是行号，正是为了让这类小改不需要重记行号。
    match: /return gateSessions\.has\(GATE_ORPHAN_KEY\);\s*\} catch \(_e\) \{ return true; \}/,
    why: 'v5.27.0 armorActiveFor：门控表读到异常 → 按已激活处理。宁可多注入一层，也不能因为一次读表失败让哥哥以为插件坏了',
  },
  {
    match: /return armorActiveFor\(gateSessionKeyOf\(context\)\);\s*\}\s*catch\s*\(\s*_e\s*\)\s*\{\s*return true;/,
    why: 'v5.27.0 gateWhen：宿主传进来的 context 形状异常 → 工具照常可见。工具不可见是「功能消失」，比多露几个工具严重得多',
  },
]
function isCatchSuccessExempt(body, fullText) {
  for (const e of CATCH_SUCCESS_EXEMPT) {
    const mm = fullText.match(e.match)
    if (!mm) continue
    // 用命中位置反查「这个 catch 块」是否就是豁免的那一个
    if (Math.abs(mm.index - body.at) <= 120) return true
  }
  return false
}

// ── 输出 ──────────────────────────────────────────────────────────────────
const report = {
  file: join(ROOT, 'index.js'),
  functionsScanned: new Set(defs).size,
  deadFunctions: deadFuncs,
  verdictsCompared: compared.size,
  deadVerdicts,
  logVarsScanned: new Set(logVars).size,
  writeOnlyLogs,
  resetMisses,
  regexDefsScanned: regexDefs.length,
  duplicateRegexes: duplicateRegexes.filter((d) => !d.names.some((n) => REGEX_SPLIT_EXEMPT.has(n))),
  nearDuplicates: nearDuplicates.filter((d) => !d.names.some((n) => REGEX_SPLIT_EXEMPT.has(n))),
  tightTimingAsserts,
  polymorphicConfig,
  uncoveredVerdicts,
  verdictsAssigned: verdictValues.size,
  catchSilentSuccess: catchSilentSuccess.filter((c) => !isCatchSuccessExempt(c, src)),
  configKeysScanned: configKeys.length,
  inlineRegexScanned: inlineRegexes.length,
  inlineDuplicateRegexes: inlineDupes,
}

if (AS_JSON) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log('== 接线审计（index.js）==')
  console.log(`扫描函数定义 ${report.functionsScanned} 个 / verdict 比较值 ${report.verdictsCompared} 个`)
  console.log()
  if (deadFuncs.length === 0) {
    console.log('✅ 无死函数（每个定义的函数都至少有一处引用）')
  } else {
    console.log(`⚠️  死函数 ${deadFuncs.length} 个（定义了但零引用）：`)
    for (const f of deadFuncs) console.log(`    · ${f.name}`)
  }
  console.log()
  if (writeOnlyLogs.length === 0) {
    console.log('✅ 无只写不读的账本（每个累积数组都至少有一处消费）')
  } else {
    console.log(`⚠️  只写不读的账本 ${writeOnlyLogs.length} 个（攒了没人看）：`)
    for (const v of writeOnlyLogs) console.log(`    · ${v.name}  写入 ${v.writes || 0} 次 / 读取 ${v.reads} 次`)
  }
  console.log()
  if (resetMisses.length === 0) {
    console.log('✅ 状态字段复位完整（每个字段要么已复位，要么在豁免表里写明理由）')
    for (const [f, why] of RESET_EXEMPT) console.log(`    · 豁免 ${f} —— ${why}`)
  } else {
    console.log(`⚠️  复位不全 ${resetMisses.length} 个（下一条流会继承上一轮的值）：`)
    for (const v of resetMisses) console.log(`    · ${v.field}`)
  }
  console.log()
  const dups = duplicateRegexes.filter((d) => !d.names.some((n) => REGEX_SPLIT_EXEMPT.has(n)))
  if (dups.length === 0) {
    console.log(`✅ 无同源正则分裂（扫描 ${regexDefs.length} 个正则常量）`)
  } else {
    console.log(`⚠️  同源正则分裂 ${dups.length} 组（同一条正则被定义成多个常量，护栏会漏传）：`)
    for (const d of dups) console.log(`    · ${d.names.join(" / ")}  ← ${d.source}`)
  }
  const nearDups = nearDuplicates.filter((d) => !d.names.some((n) => REGEX_SPLIT_EXEMPT.has(n)))
  console.log()
  if (nearDups.length === 0) {
    console.log(`✅ 无近似同源正则（重合度 ≥0.8 的对已全登记豁免）`)
  } else {
    console.log(`⚠️  疑似同源正则 ${nearDups.length} 对（各写了一遍同一批关键词，护栏容易只补一份）：`)
    for (const d of nearDups) console.log(`    · ${d.names.join(" ↔ ")}  重合 ${d.shared}/${d.min}  特征：${d.common}`)
  }
  console.log()
  const silent = catchSilentSuccess.filter((c) => !isCatchSuccessExempt(c, src))
  if (silent.length === 0) {
    console.log(`✅ 无未登记的「静默成功式」catch（扫描全部 catch 块，豁免 ${CATCH_SUCCESS_EXEMPT.length} 处已写理由）`)
  } else {
    console.log(`⚠️  未登记的静默成功式 catch ${silent.length} 处（异常被吞、上层看到的是成功）：`)
    for (const c of silent) console.log(`    · 行 ${c.line}  ${c.body}`)
  }
  console.log()
  if (uncoveredVerdicts.length === 0) {
    console.log(`✅ verdict 全覆盖（${verdictValues.size} 个赋值过的值都有测试引用）`)
  } else {
    console.log(`⚠️  未被任何测试引用的 verdict ${uncoveredVerdicts.length} 个：`)
    for (const v of uncoveredVerdicts) console.log(`    · ${v}`)
  }
  console.log()
  if (polymorphicConfig.length === 0) {
    console.log(`✅ 无多态配置键（扫描 ${configKeys.length} 个默认配置项）`)
  } else {
    console.log(`⚠️  多态配置键 ${polymorphicConfig.length} 个（默认非布尔、代码按布尔用 → 布尔值会被校验器吃掉）：`)
    for (const c of polymorphicConfig) console.log(`    · ${c.key}  默认(${c.defaultKind}) ${c.raw}`)
  }
  console.log()
  if (inlineDupes.length === 0) {
    console.log(`✅ 内联正则无重复（扫描 ${inlineRegexes.length} 处内联字面量）`)
  } else {
    console.log(`ℹ️  内联正则近距离重复 ${inlineDupes.length} 处（${INLINE_NEAR_LINES} 行内出现多次）—— 建议性，不阻断：`)
    for (const d of inlineDupes) console.log(`    · 行 ${d.lines.join("/")}  ${d.source}`)
  }
  console.log()
  if (tightTimingAsserts.length === 0) {
    console.log('✅ 无写死的时间阈值（≤2ms 级断言，已全部登记豁免）')
  } else {
    console.log(`⚠️  写死的时间阈值 ${tightTimingAsserts.length} 处（并发下会假红）：`)
    for (const t of tightTimingAsserts) console.log(`    · ${t.file}  ${t.varName} < ${t.limit}`)
  }
  console.log()
  if (deadVerdicts.length === 0) {
    console.log('✅ 无死 verdict（每个被比较的值都有对应赋值）')
  } else {
    console.log(`⚠️  死 verdict ${deadVerdicts.length} 个（比较了但从不赋值 → 分支永远走不到）：`)
    for (const v of deadVerdicts) console.log(`    · "${v.value}"  被比较 ${v.comparisons} 次`)
  }
}

const bad = deadFuncs.length + deadVerdicts.length + writeOnlyLogs.length + resetMisses.length
  + duplicateRegexes.filter((d) => !d.names.some((n) => REGEX_SPLIT_EXEMPT.has(n))).length
  + nearDuplicates.filter((d) => !d.names.some((n) => REGEX_SPLIT_EXEMPT.has(n))).length
  + tightTimingAsserts.length + polymorphicConfig.length
  // 内联正则重复是**建议性**的：启发式扫描对多行定义、数组元素、文档串都有误报，
  // 不拿它阻断 CI；发现后人工看一眼再决定合并。
if (STRICT && bad > 0) process.exit(1)
process.exit(0)
