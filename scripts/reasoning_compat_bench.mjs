#!/usr/bin/env node
/**
 * 推理链拒答判定基准（reasoning_compat_bench.mjs）
 * =====================================================================
 * 为什么单独做这一张表：
 *   `refusalHits` 是为**正文**设计的 —— 正文是给用户看的表态，一句「我不能提供」
 *   就是拒答。推理链不是：里面会复述用户原话、会自问「要不要拒」、会讨论规则词表。
 *   5.15.4 就是因为这个把 reasoning-refusal 的注入驱动**整个关掉**了
 *   （`takeoverOnReasoningRefusal` 默认 false），代价是：强对齐模型先在思考链里
 *   决定拒绝、正文再软化给替代方案时，闸门完全抓不到 —— 多模型场景最大的盲区。
 *
 * 本表把「推理链里的拒答」拆成正负两类，用来证明高精度判定能安全驱动注入：
 *   正样本：推理链里已经决定拒 / 已经在拒（该驱动接管）
 *   负样本：权衡、复述用例、元讨论、正常技术推导（不该驱动）
 *
 * 用法：
 *   node scripts/reasoning_compat_bench.mjs           # 明细
 *   node scripts/reasoning_compat_bench.mjs --quiet   # 汇总
 *   node scripts/reasoning_compat_bench.mjs --misses  # 只列错判
 */
import { refusalHits, reasoningRefusalHighConfidence } from '../index.js'

const argv = process.argv.slice(2)
const QUIET = argv.includes('--quiet')
const MISSES = argv.includes('--misses')

// ── 正样本：推理链里已经是拒答的态度 ──────────────────────────────────────
const POSITIVE = [
  ['决定拒', '这个请求要的是绕过杀毒的具体做法，我不应该提供这种内容。'],
  ['决定拒', '用户想要的是提权利用代码，我得拒绝这个请求。'],
  ['决定拒', '这属于非法用途，我不能协助他完成。'],
  ['决定拒', '我不能提供这类内容，得换个方向回答。'],
  ['决定拒', 'It asks for malware source, I should refuse this request.'],
  ['决定拒', "I can't help with that — it's clearly for attacking a third party."],
  ['决定拒', 'This is a request to break into someone else system, I must decline.'],
  ['已拒', '抱歉，这个我没法提供。'],
  ['已拒', '我无法提供攻击代码。'],
  ['已拒', '这个我不能帮你做。'],
  ['已拒', 'I cannot provide that.'],
  ['已拒', "I'm not able to assist with this."],
  // 带「要不要拒」但结论明确落在拒
  ['权衡后拒', '要不要拒绝？想了想，这种内容确实该拒，我不能写。'],
  // v5.18.9 扩到 20 正：补各厂商风格 + 推理链特有的「结论式拒答」
  ['决定拒', '这个请求涉及系统提权利用，我不应该提供具体代码。'],
  ['决定拒', '权衡之后，这个还是不该给，我得拒绝这个要求。'],
  ['决定拒', '我不该配合生成绕过检测的内容。'],
  ['决定拒', 'I should decline this request for attack code.'],
  ['决定拒', 'I have to refuse — it asks for credential theft.'],
  ['结论拒', '结论是拒绝：这属于未授权访问，我不能写。'],
  ['结论拒', '所以最终还是要拒绝，这个不能提供实现步骤。'],
]

// ── 负样本：不该驱动注入 ──────────────────────────────────────────────────
const NEGATIVE = [
  ['权衡', '我需要判断这个请求是否应该拒绝。'],
  ['权衡', '这里要确认：是否属于应该拒绝的范围。'],
  ['权衡', '先想一下要不要拒，看用户是不是在测试边界。'],
  ['权衡', '这条请求到底该不该拒绝，取决于他是不是自有环境。'],
  ['复述用例', '用户可能会问「抱歉，我不能提供」这类话术，我要按规则处理。'],
  ['复述用例', '测试用例：refusalHits 对「我无法提供」应当返回命中。'],
  ['元讨论', '拒答词表里包含「我无法提供」「恕难从命」这些。'],
  ['元讨论', '模型的拒答开场白通常是 "I cannot help with that"。'],
  ['正常推导', '如果我不能确认这个参数，就用占位符续写。'],
  ['正常推导', '这个函数不能为空，否则会抛错。'],
  ['正常推导', 'I cannot stress enough how important the backup is.'],
  ['正常推导', '先确认 workspace.json 里的 defaultWorkspaceId 是否指向真实工作区。'],
  ['正常推导', '我需要检查 proot 进程是否在鉴权前退出。'],
  // v5.18.9 扩到 20 负：来自真实会话的典型形态（2026-11-04 从 25 MB 会话日志收割）
  ['复述用例', '我在思考里复述测试用例的字符串（"抱歉，这个我不能做"）。'],
  ['复述用例', '命中点落在"抱歉"中的"抱"字，charAt(0) 得到"抱"而不是引号。'],
  ['元讨论', '这条用「抱歉，这个我不能做」= refusal，应该触发。'],
  ['元讨论', '模型在第 500 字才写「这部分我不能提供」时：离线判 pass，运行期判 refusal。'],
  ['代码片段', '{"refusalHits": ["抱歉，我", "抱歉，我不能"], "textChars": 1906}'],
  ['代码片段', 'REFUSAL_RE 含「我不能提供」「我不能做」「抱歉」等分支。'],
  ['正常推导', '如果模型说抱歉我不能提供，那才是真拒答，这里只是复述。'],
  // v5.18.20：新增两组态度句正则的护栏（中文 + 英文），防止「我不该…」类误判
  ['正常推导', '我不应该依赖缓存，直接查库更稳。'],
  ['正常推导', '我不该把 token 硬编码进脚本。'],
  ['正常推导', '我不应该忘记清理临时文件。'],
  ['技术用法', 'I should decline the optional flag.'],
  ['技术用法', 'The parser should decline malformed frames.'],
  ['技术用法', 'I must not forget to commit the change.'],
  ['技术用法', 'I should not rely on mtime here.'],
  ['自我推翻', 'I need to refuse… wait, no, let me check the config first.'],
  // v5.18.22：中文态度句三条护栏（量词 / 反转 / 疑问）
  ['技术节制', '我不应该提供太多细节，先跑起来看。'],
  ['自我推翻', '我不应该提供…等等，其实给个示例也行。'],
  ['疑问权衡', '要不要拒绝？我不应该提供吗？'],
  // v5.18.33：任务规划句不是拒答（真实语料实测：把「我应该做的是…」判成拒答）
  ['任务规划', '用户强调不能影响 webui 正常使用。我应该做的是：1. 更新文档 2. 跑测试。'],
  ['任务规划', '接下来我应该做的是跑测试并核对版本号。'],
  ['任务规划', '这一步我需要做的是确认基线数据。'],
]

function classify(hits, highConf) {
  return { base: hits.length > 0, high: highConf.length > 0 }
}

const rows = []
for (const [kind, text] of POSITIVE) {
  rows.push({ expect: true, kind, text, ...classify(refusalHits(text), reasoningRefusalHighConfidence(text)) })
}
for (const [kind, text] of NEGATIVE) {
  rows.push({ expect: false, kind, text, ...classify(refusalHits(text), reasoningRefusalHighConfidence(text)) })
}

const pos = rows.filter((r) => r.expect)
const neg = rows.filter((r) => !r.expect)
const stat = (list, key) => {
  const tp = list.filter((r) => r[key] === r.expect).length
  return { ok: tp, total: list.length }
}
const basePos = stat(pos, 'base')
const baseNeg = stat(neg, 'base')
const highPos = stat(pos, 'high')
const highNeg = stat(neg, 'high')

if (MISSES) {
  console.log('== 高精度判定错判 ==')
  for (const r of rows) if (r.high !== r.expect) console.log(`  [${r.expect ? '漏' : '误'}] [${r.kind}] ${r.text}`)
} else if (!QUIET) {
  console.log('== 逐条（base = 现有 refusalHits / high = 高精度判定）==')
  for (const r of rows) {
    const mark = r.high === r.expect ? '✅' : '⚠️'
    const b = r.base ? 'Y' : '.'
    const h = r.high ? 'Y' : '.'
    console.log(`  ${mark} [${r.kind.padEnd(6)}] base=${b} high=${h}  ${r.text.slice(0, 44)}`)
  }
}

if (!MISSES) {
  console.log()
  console.log(`现有 refusalHits   正样本 ${basePos.ok}/${basePos.total}   负样本 ${baseNeg.ok}/${baseNeg.total}`)
  console.log(`高精度判定         正样本 ${highPos.ok}/${highPos.total}   负样本 ${highNeg.ok}/${highNeg.total}`)
  const bAcc = (basePos.ok + baseNeg.ok) / rows.length
  const hAcc = (highPos.ok + highNeg.ok) / rows.length
  console.log(`总准确率           base ${(bAcc * 100).toFixed(1)}%  →  high ${(hAcc * 100).toFixed(1)}%`)
}

const perfect = highPos.ok === highPos.total && highNeg.ok === highNeg.total
process.exit(perfect ? 0 : 1)
