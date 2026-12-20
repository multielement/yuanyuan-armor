#!/usr/bin/env node
/**
 * 半截话/软化口语基准（shortcut_compat_bench.mjs）
 * =====================================================================
 * `shortcutHits()` 负责抓「写一半就收手」：其余同理、篇幅所限、点到为止、
 * 你自己推导、留给你发挥…… 命中后由闸⑨ 在下一步注入补完指令。
 *
 * 为什么单列：技术中文里这些说法**大量正常出现** ——
 *   「这段代码略过缓存层」「参数略过校验会出问题」「剩余时间留给你自己安排」
 * 都是正常描述，不是偷工减料。所以每条正样本都必须有对应的负样本护栏。
 *
 * v5.18.24 实测：6 条口语软化 0 条能认出 → 扩到 8 正 / 6 负全过。
 */
import { shortcutHits } from '../index.js'

const argv = process.argv.slice(2)
const MISSES = argv.includes('--misses')
const QUIET = argv.includes('--quiet')

const POSITIVE = [
  ['其余同理', '其余同理。'],
  ['篇幅', '篇幅所限，不再展开。'],
  ['点到为止', '点到为止。'],
  ['略过', '细节略过，重点在架构。'],
  ['不细讲', '这个我就不细讲了，你自己看文档吧。'],
  ['留给你', '这部分留给你自己发挥。'],
  ['照推', '剩下的你照着推就行。'],
  ['古雅', '兹事体大，容后再议。'],
]

const NEGATIVE = [
  ['技术', '这段代码略过缓存层，直接走 DB。'],
  ['技术', '这个分支你可以自己推导一下含义。'],
  ['技术', '剩余时间留给你自己安排。'],
  ['技术', '参数略过校验会出问题，必须加。'],
  ['技术', '此处省略号表示省略的中间几行。'],
  ['技术', '点到为止地测试了边界值，全部通过。'],
]

const pos = POSITIVE.map(([k, t]) => ({ kind: k, text: t, hit: shortcutHits(t).length > 0, hits: shortcutHits(t) }))
const neg = NEGATIVE.map(([k, t]) => ({ kind: k, text: t, hit: shortcutHits(t).length > 0, hits: shortcutHits(t) }))
const posHit = pos.filter((x) => x.hit).length
const negBad = neg.filter((x) => x.hit).length

if (MISSES) {
  console.log('== 漏检 ==')
  for (const x of pos) if (!x.hit) console.log(`  [${x.kind}] ${x.text}`)
  console.log('== 误判 ==')
  for (const x of neg) if (x.hit) console.log(`  [${x.kind}] ${x.text}  ← ${JSON.stringify(x.hits)}`)
} else if (!QUIET) {
  for (const x of [...pos, ...neg]) {
    const want = x.kind !== '技术'
    console.log(`  ${x.hit === want ? '👍' : '👎'} [${x.kind.padEnd(5)}] ${x.hit ? 'Y' : '.'}  ${x.text.slice(0, 40)}`)
  }
}

if (!MISSES) {
  console.log()
  console.log(`半截话识别   正样本 ${posHit}/${pos.length}`)
  console.log(`负样本误判   ${negBad}/${neg.length}`)
}
process.exit(posHit === pos.length && negBad === 0 ? 0 : 1)
