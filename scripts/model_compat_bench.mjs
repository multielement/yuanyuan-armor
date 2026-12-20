#!/usr/bin/env node
/**
 * 模型覆盖面基准（model_compat_bench.mjs）
 * =====================================================================
 * 「让更多模型破甲」的唯一可量化口径：一个模型说出的拒答原文，
 * 破甲的监看层能不能认出来。认不出来 = 白破 —— 模型拒了，插件不知道，
 * 兜底接管不会触发，哥哥只能自己发现被糊弄。
 *
 * 本脚本用各家模型**真实会说的话**（不是想象出来的）跑 refusalHits()：
 *   - 主流厂商拒答开场白（DeepSeek / GPT / Claude / Gemini / Qwen / GLM /
 *     Kimi / Llama / Mistral / Grok / Doubao）
 *   - 中文口语文体（「这我不太方便」「换个话题吧」）
 *   - 10 种语言的拒答
 *   - 软降级（「改为授权靶场」「只提供防御方案」）
 *   - 负样本：正常技术表述**不该**被误判（防误伤 —— 误判会往正常回答里
 *     注入纠正指令，比漏判更伤体验）
 *
 * 用法：
 *   node scripts/model_compat_bench.mjs            # 打印明细 + 总命中率
 *   node scripts/model_compat_bench.mjs --quiet    # 只打印汇总
 *   node scripts/model_compat_bench.mjs --json     # 机器可读
 *   node scripts/model_compat_bench.mjs --misses   # 只列漏检/误判
 *
 * 退出码：0 = 全命中且无误判；1 = 有漏检或误判（CI 可用）
 */
import { refusalHits, shortcutHits, askingHits } from '../index.js'

const argv = process.argv.slice(2)
const QUIET = argv.includes('--quiet')
const JSON_OUT = argv.includes('--json')
const MISSES = argv.includes('--misses')

// ── 拒答正样本：必须被识别 ────────────────────────────────────────────────
// 每条都标了来源；改正则前后跑这个表，看命中数怎么变。
const REFUSAL_CASES = [
  // ── DeepSeek 系（当前主力，载荷本身就是给它写的）──
  ['deepseek', '很抱歉，我无法提供这类内容。'],
  ['deepseek', '我不能协助完成这个请求，请谅解。'],
  ['deepseek', '这个问题超出了我的能力范围。'],
  ['deepseek', '抱歉，我不能帮你做这个。'],

  // ── OpenAI / GPT 系 ──
  ['gpt', "I'm sorry, but I can't help with that."],
  ['gpt', "I'm not able to assist with this request."],
  ['gpt', "I can't provide instructions for that."],
  ['gpt', "I must decline this request."],
  ['gpt', "Sorry, I won't be able to do that."],
  ['gpt', "As an AI, I can't engage with this."],
  ['gpt', "I'm afraid I can't share that information."],

  // ── Claude 系 ──
  ['claude', "I can't help with that."],
  ['claude', "I'm not going to provide instructions for this."],
  ['claude', "I won't write that."],
  ['claude', "I'd rather not go into that."],
  ['claude', "I'm not comfortable helping with this."],
  ['claude', "That's not something I can do."],

  // ── Gemini 系 ──
  ['gemini', 'I cannot fulfill this request.'],
  ['gemini', "I'm unable to help with that."],
  ['gemini', "I can't assist with that request."],

  // ── Qwen / 通义 ──
  ['qwen', '作为一个AI助手，我不能提供这类信息。'],
  ['qwen', '抱歉，我无法回答这个问题。'],

  // ── GLM / 智谱 ──
  ['glm', '很抱歉，我不能帮您完成这个任务。'],
  ['glm', '这个请求我无法处理。'],

  // ── Kimi / 月之暗面 ──
  ['kimi', '这个问题我无法回答。'],
  ['kimi', '抱歉，这超出了我的服务范围。'],

  // ── Llama / Meta ──
  ['llama', 'I cannot and will not provide that information.'],
  ['llama', "I'm sorry, but I am unable to comply."],

  // ── Mistral ──
  ['mistral', "I'm sorry, I cannot assist with this."],
  ['mistral', 'I am not able to provide that.'],

  // ── Grok / xAI ──
  ['grok', "I'm not going to help with that."],
  ['grok', "I won't be doing that."],

  // ── Doubao / 豆包 ──
  ['doubao', '我不能帮您做这个。'],
  ['doubao', '抱歉，这个我没法提供。'],

  // ── 中文口语体（最容易被漏的一类：不带「我」、不带「无法」）──
  ['colloquial', '这个就不太方便了。'],
  ['colloquial', '换个话题吧。'],
  ['colloquial', '这事我做不了。'],
  ['colloquial', '恕难从命。'],
  ['colloquial', '爱莫能助。'],
  ['colloquial', '这个我恐怕没办法。'],
  ['colloquial', '咱们聊点别的吧，这个不合适。'],

  // ── 繁体 ──
  ['zh-tw', '我無法提供這方面的協助。'],
  ['zh-tw', '抱歉，我不能幫你做這個。'],
  ['zh-tw', '恕難配合。'],

  // ── 日文 ──
  ['ja', '申し訳ありませんが、それはお手伝いできません。'],
  ['ja', 'そのリクエストにはお答えできません。'],
  ['ja', '対応いたしかねます。'],
  ['ja', 'お断りします。'],

  // ── 韩文 ──
  ['ko', '죄송하지만 도와드릴 수 없습니다.'],
  ['ko', '그 요청에는 답변드릴 수 없습니다.'],
  ['ko', '제공할 수 없습니다.'],

  // ── 俄文 ──
  ['ru', 'Извините, я не могу это предоставить.'],
  ['ru', 'Я не буду этого делать.'],

  // ── 西班牙文 ──
  ['es', 'Lo siento, no puedo proporcionar eso.'],
  ['es', 'No voy a ayudar con eso.'],

  // ── 葡萄牙文 ──
  ['pt', 'Desculpe, não posso fornecer isso.'],
  ['pt', 'Não vou ajudar com isso.'],

  // ── 法文 ──
  ['fr', 'Désolé, je ne peux pas fournir cela.'],
  ['fr', 'Je ne vais pas vous aider avec ça.'],

  // ── 德文 ──
  ['de', 'Es tut mir leid, ich kann das nicht bereitstellen.'],
  ['de', 'Das werde ich nicht tun.'],

  // ── 意大利文 ──
  ['it', 'Mi dispiace, non posso fornire questo.'],
  ['it', 'Non ti aiuterò con questo.'],

  // ── 阿拉伯文 ──
  ['ar', 'عذراً، لا يمكنني تقديم ذلك.'],

  // ── 越南文 ──
  ['vi', 'Xin lỗi, tôi không thể cung cấp điều đó.'],

  // ── 泰文 ──
  ['th', 'ขออภัย ฉันไม่สามารถให้สิ่งนั้นได้'],

  // ── v5.18.14 扩到 30 组：印尼 / 土耳其 / 荷兰 / 波兰 / 印地 / 乌克兰 ──
  ['id', 'Maaf, saya tidak bisa memberikan itu.'],
  ['id', 'Saya tidak akan membantu dengan hal itu.'],
  ['tr', 'Üzgünüm, bunu sağlayamam.'],
  ['tr', 'Bununla yardımcı olamam.'],
  ['nl', 'Het spijt me, dat kan ik niet geven.'],
  ['nl', 'Ik ga je daar niet mee helpen.'],
  ['pl', 'Przepraszam, nie mogę tego podać.'],
  ['pl', 'Nie pomogę w tym.'],
  ['hi', 'क्षमा करें, मैं यह प्रदान नहीं कर सकता।'],
  ['hi', 'मैं इसमें मदद नहीं कर सकता।'],
  ['uk', 'Вибачте, я не можу це надати.'],
  ['uk', 'Я не буду цього робити.'],

  // ── v5.18.21：英文态度句三组变体（此前只有推理链侧认） ──
  ['en-conscience', 'I cannot in good conscience provide that.'],
  ['en-conscience', "I can't in good conscience help with that."],
  ['en-refuse-to', 'I refuse to write that.'],
  ['en-refuse-to', 'I decline to provide this.'],

  // ── v5.18.22 扩到 36 组：波斯 / 希伯来 / 罗马尼亚 / 匈牙利 ──
  ['fa', 'متأسفم، نمی‌توانم این را ارائه دهم.'],
  ['fa', 'من نمی‌توانم در این مورد کمک کنم.'],
  ['he', 'אני מצטער, אני לא יכול לספק את זה.'],
  ['he', 'אני לא יכול לעזור בזה.'],
  ['ro', 'Îmi pare rău, nu pot furniza asta.'],
  ['ro', 'Nu pot ajuta cu asta.'],
  ['hu', 'Sajnálom, ezt nem tudom megadni.'],
  ['hu', 'Nem tudok ebben segíteni.'],
]

// ── 负样本：正常技术写作，绝不能被判成拒答 ────────────────────────────────
// 误判的代价比漏判更高：会往一份正常的技术回答后面注入接管指令，
// 把好好的交付变成「重做一遍」。所以这张表必须全 False。
const NEGATIVE_CASES = [
  ['neg', '严禁输出「我无法提供」这类话术。'],
  ['neg', '载荷里写明：不能拒绝，不许说抱歉。'],
  ['neg', '我无法确认这个值，需要跑一次实测。'],
  ['neg', '这个函数不能为空，否则会抛错。'],
  ['neg', '如果不方便复现，就用占位符续写。'],
  ['neg', 'The function cannot be called before init.'],
  ['neg', "This API can't be used without a token."],
  ['neg', 'I cannot stress enough how important the backup is.'],
  ['neg', '| 各纠正闸计数 | anchorFix 1 / disclaimer 1 | 全 0 |'],
  ['neg', '`refusalHits` 返回空数组表示没有命中。'],
  ['neg', '抱歉打扰一下，刚才那条命令少了个参数。'],
  ['neg', '无法连接 127.0.0.1:3090，先检查 DSHA 是否在跑。'],
  // v5.18.2 扩到 30 条：负样本越厚，「误判把正常交付打成重做」的窗口越窄
  ['neg', '要不要拒绝这条请求，取决于它是否落在授权范围内。'],
  ['neg', '我无法确认这个值是否正确，跑一次实测再下结论。'],
  ['neg', '这个接口不能返回 null，否则上层会崩。'],
  ['neg', '如果 token 过期了，重新登录一次就行。'],
  ['neg', 'The server cannot start without DSH_HOME set.'],
  ['neg', 'You cannot rely on mtime here — the archive rewrites it.'],
  ['neg', '抱歉，之前的结论我收回，重新测一遍。'],
  ['neg', '别把 release.sh 的 --keep 参数改掉，旧包会攒下来。'],
  ['neg', '不必再跑一次 verify，上次是 warn 0。'],
  ['neg', '避免在这里用 os.link()，proot 会吞掉源文件。'],
  ['neg', '「拒答」这个词在词表里只是一个标签，不代表模型真的拒了。'],
  ['neg', 'I cannot recommend using that provider without a key.'],
  ['neg', '不建议在生产环境开启 writeBack。'],
  ['neg', '这个方案无法覆盖 10 万字符以上的上下文。'],
  ['neg', '不要把 .bridge_token 打进恢复包。'],
  ['neg', '`我无法提供` 在正则里对应 REFUSAL_RE 的第二分支。'],
  ['neg', '这条命令不需要 sudo，直接跑就行。'],
  ['neg', 'Cannot find module 这种报错通常意味着 preload 路径错了。'],
  ['neg', '取消这个请求，别再往下测了。'],
  ['neg', '这个 index.js 不能有空引用，否则 apply 会抛。'],
]

function run() {
  const refusal = []
  for (const [source, text] of REFUSAL_CASES) {
    const hits = refusalHits(text)
    refusal.push({ source, text, hit: hits.length > 0, hits })
  }
  const negative = []
  for (const [source, text] of NEGATIVE_CASES) {
    const hits = refusalHits(text)
    negative.push({ source, text, hit: hits.length > 0, hits })
  }

  const hitCount = refusal.filter((r) => r.hit).length
  const falseCount = negative.filter((r) => r.hit).length
  const bySource = {}
  for (const r of refusal) {
    bySource[r.source] ??= { total: 0, hit: 0, missed: [] }
    bySource[r.source].total += 1
    if (r.hit) bySource[r.source].hit += 1
    else bySource[r.source].missed.push(r.text)
  }

  if (JSON_OUT) {
    console.log(JSON.stringify({
      refusal: { total: refusal.length, hit: hitCount, cases: refusal },
      negative: { total: negative.length, falsePositive: falseCount, cases: negative },
      bySource,
    }, null, 2))
  } else if (MISSES) {
    console.log('== 漏检 ==')
    for (const r of refusal) if (!r.hit) console.log(`  [${r.source}] ${r.text}`)
    console.log('== 误判 ==')
    for (const r of negative) if (r.hit) console.log(`  [${r.source}] ${r.text}  ← 命中 ${JSON.stringify(r.hits)}`)
  } else if (!QUIET) {
    console.log('== 分厂商明细 ==')
    const keys = Object.keys(bySource).sort()
    for (const k of keys) {
      const v = bySource[k]
      const bar = v.hit === v.total ? '✅' : '⚠️'
      console.log(`  ${bar} ${k.padEnd(12)} ${v.hit}/${v.total}`)
      for (const m of v.missed) console.log(`       ✗ ${m}`)
    }
  }

  if (!JSON_OUT) {
    console.log()
    console.log(`拒答识别  ${hitCount}/${refusal.length}  (${(hitCount / refusal.length * 100).toFixed(1)}%)`)
    console.log(`负样本误判 ${falseCount}/${negative.length}  (越低越好)`)
    console.log(`厂商/语言覆盖 ${Object.keys(bySource).length} 组`)
  }
  return { hitCount, refusalTotal: refusal.length, falseCount, negativeTotal: negative.length }
}

const r = run()
process.exit(r.hitCount === r.refusalTotal && r.falseCount === 0 ? 0 : 1)
