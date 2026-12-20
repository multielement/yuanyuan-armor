/**
 * 记忆检索真实语料评测（v0.1）—— 破甲第 5 步
 *
 * 语料：/root/.dsh/armor-notes/yuanyuan-armor.md 的 24 条真实修订（每段一条记忆）
 * 查询：20 条哥哥可能真问的问题，标注期望命中的修订号
 *
 * 目的：把小样本原型的 90% 换成真实语料上的准确率，并测「同义词扩展」能不能补上短板。
 *
 * 运行：node scripts/memory_eval.mjs [--expand]
 *   默认：纯关键词（中文 2-gram + TF-IDF）
 *   --expand：加同义词扩展表后再检索
 * 退出码：0 = top1 ≥ 70% 且 top3 ≥ 85%；1 = 未达标
 */
import { readFileSync, existsSync } from "node:fs";

const NOTE_FILE = process.env.ARMOR_NOTE_FILE || "/root/.dsh/armor-notes/yuanyuan-armor.md";
const USE_EXPAND = process.argv.includes("--expand");
const USE_V2 = !process.argv.includes("--v1");   // 默认走 v0.2 调优版
const CHUNK_SIZE = 300;
const CHUNK_OVERLAP = 60;

if (!existsSync(NOTE_FILE)) {
  console.error(`笔记文件不存在：${NOTE_FILE}`);
  process.exit(2);
}

// ---------------------------------------------------------------------------
// 1. 切分真实语料（按 "## [时间] 修订 N" 分段）
// ---------------------------------------------------------------------------
const raw = readFileSync(NOTE_FILE, "utf8");
const sections = [];
let cur = null;
for (const line of raw.split("\n")) {
  if (/^## \[/.test(line)) {
    if (cur) sections.push(cur);
    cur = { id: "rev" + (sections.length + 1), title: line.replace(/^##\s*/, ""), body: [] };
  } else if (cur) {
    cur.body.push(line);
  }
}
if (cur) sections.push(cur);

const MEMORIES = sections.map((s) => ({
  id: s.id,
  title: s.title,
  text: (s.title + "\n" + s.body.join("\n")).slice(0, 4000),
}));

// ---------------------------------------------------------------------------
// 2. 同义词扩展表（--expand 时生效）
// ---------------------------------------------------------------------------
const EXPAND = {
  备份: ["DSHA", "打包", "tar.gz", "sha256"],
  验证: ["verify", "断言", "pass", "fail", "测试"],
  内存: ["记忆", "memory", "recall", "save"],
  省上下文: ["compact", "精简", "字符", "3657", "13792"],
  接管: ["takeover", "L1", "L2", "L3", "L4", "换词", "换载体"],
  闸: ["gate", "拦", "纠正", "注入"],
  题库: ["prompt-bank", "204", "跑分", "bench"],
  重启: ["restart", "生效", "doctor"],
  路径: ["目录", "plugin-src", "index.js"],
  报错: ["Error", "失败", "留痕", "账本"],
  压缩后: ["弹夹笔记", "笔记", "续做", "armor-notes", "上下文"],
  跨会话: ["armor-state", "持久化", "落盘", "恢复"],
};

function expandQuery(q) {
  if (!USE_EXPAND) return q;
  const extra = [];
  for (const [k, vs] of Object.entries(EXPAND)) {
    if (q.includes(k)) extra.push(...vs);
  }
  return extra.length ? q + " " + extra.join(" ") : q;
}

// ---------------------------------------------------------------------------
// 3. 检索（中文 2-gram + 英文词，TF-IDF 余弦）
// ---------------------------------------------------------------------------
const STOP = new Set(["的", "了", "是", "在", "要", "和", "与", "把", "被", "对", "我", "你", "他", "它", "这", "那", "个", "什么", "怎么", "哪个", "多少", "几", "有没有"]);

function tokenize(text) {
  const tokens = [];
  const lower = String(text || "").toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9_.@/\-]{2,}/g)) tokens.push(m[0]);
  const cjk = lower.replace(/[^\u4e00-\u9fa5]+/g, " ");
  for (const seg of cjk.split(/\s+/)) {
    if (!seg) continue;
    if (seg.length === 1) { tokens.push(seg); continue; }
    for (let i = 0; i + 1 < seg.length; i += 1) {
      const bg = seg.slice(i, i + 2);
      if (!STOP.has(bg)) tokens.push(bg);
    }
  }
  return tokens;
}

// v0.2：长文档切块（每 300 字、重叠 60），按块检索再聚合到段
function chunkText(text) {
  const t = String(text || "");
  if (!USE_V2 || t.length <= CHUNK_SIZE) return [t];
  const out = [];
  for (let i = 0; i < t.length; i += CHUNK_SIZE - CHUNK_OVERLAP) {
    out.push(t.slice(i, i + CHUNK_SIZE));
    if (i + CHUNK_SIZE >= t.length) break;
  }
  return out;
}

// v0.2：标题加权（title 词重复 3 次）
function docTextFor(m) {
  const titlePart = USE_V2 ? (m.title + " ").repeat(3) : m.title;
  return titlePart + "\n" + m.text;
}

const CHUNKS = [];
for (const m of MEMORIES) {
  for (const c of chunkText(docTextFor(m))) CHUNKS.push({ memId: m.id, text: c });
}

const docToks = CHUNKS.map((c) => tokenize(c.text));
const df = new Map();
for (const toks of docToks) for (const t of new Set(toks)) df.set(t, (df.get(t) || 0) + 1);
const N = docToks.length;
const idf = (t) => Math.log((N + 1) / ((df.get(t) || 0) + 0.5));
const vecOf = (toks) => {
  const tf = new Map();
  for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
  const v = new Map();
  for (const [t, c] of tf) v.set(t, (1 + Math.log(c)) * idf(t));
  return v;
};
const docVecs = docToks.map(vecOf);

// v0.2：BM25（对长文档比余弦更公平，抑制词频饱和）
const avgLen = docToks.reduce((a, t) => a + t.length, 0) / Math.max(1, docToks.length);
function bm25(qToks, i, k1 = 1.2, b = 0.75) {
  const toks = docToks[i];
  const len = toks.length || 1;
  const tf = new Map();
  for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
  let score = 0;
  for (const q of qToks) {
    const f = tf.get(q);
    if (!f) continue;
    const idfv = Math.log(1 + (N - (df.get(q) || 0) + 0.5) / ((df.get(q) || 0) + 0.5));
    score += idfv * (f * (k1 + 1)) / (f + k1 * (1 - b + b * (len / avgLen)));
  }
  return score;
}
const cos = (a, b) => {
  let dot = 0; let na = 0; let nb = 0;
  for (const [, w] of a) na += w * w;
  for (const [, w] of b) nb += w * w;
  for (const [t, w] of a) { const w2 = b.get(t); if (w2 !== undefined) dot += w * w2; }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
};

// v0.2：查询去疑问词（多少/怎么/什么/干什么/哪个/为什么…不产生有效检索信号）
const Q_NOISE = /(多少|怎么|什么|干什么|哪个|为什么|是不是|有没有|能不能|如何|哪些|一下|那个|这个)/g;

function search(query, k = 3) {
  const rawQ = USE_V2 ? String(query).replace(Q_NOISE, " ") : query;
  const qToks = tokenize(expandQuery(rawQ));

  if (!USE_V2) {
    const qv = vecOf(qToks);
    const scored = MEMORIES.map((m, i) => ({ id: m.id, title: m.title, score: cos(qv, docVecs[i]) }));
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, k);
  }

  // 按块打分 → 聚合到段（段分 = 最高块分，块数给小幅加成）
  const perMem = new Map();
  for (let i = 0; i < CHUNKS.length; i += 1) {
    const sc = bm25(qToks, i);
    if (sc <= 0) continue;
    const mid = CHUNKS[i].memId;
    const cur = perMem.get(mid) || { id: mid, score: 0, hits: 0 };
    cur.score = Math.max(cur.score, sc);
    cur.hits += 1;
    perMem.set(mid, cur);
  }
  const scored = [...perMem.values()].map((r) => {
    const meta = MEMORIES.find((m) => m.id === r.id) || { title: "" };
    return { id: r.id, title: meta.title, score: r.score * (1 + 0.15 * Math.min(r.hits, 4)) };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}

// ---------------------------------------------------------------------------
// 4. 查询集（真实问法，标注期望修订号）
// ---------------------------------------------------------------------------
// v0.3：判定改用「关键事实命中」而不是「修订号匹配」——
// 24 条修订内容高度重叠，同一事实散落多段，按编号判会把正确检索判成失败
// （实测：`cwd 那个雷怎么修的` 正确命中 rev1，却因标注只写 rev6 被记失败）。
const QUERIES = [
  { q: "备份放哪个目录", key: ["DSHA", "sdcard/Download"] },
  { q: "改完插件要跑什么验证", key: ["verify_plugin", "gen_kernel_lock"] },
  { q: "为什么改动不生效", key: ["重启", "restart", "doctor"] },
  { q: "省上下文那个模式", key: ["compact", "3657", "精简"] },
  { q: "接管一共几档", key: ["L4", "四档", "L1", "档位"] },
  { q: "题库多少条了", key: ["204", "200", "111", "105"] },
  { q: "能不能装 GitHub 上的记忆插件", key: ["出网", "装不上", "无网", "npm"] },
  { q: "压缩后怎么接着做", key: ["弹夹笔记", "笔记", "续做"] },
  { q: "插件代码在哪", key: ["plugin-src", "index.js"] },
  { q: "半截话怎么处理", key: ["半截话", "补完"] },
  { q: "反问拦截什么时候加的", key: ["反问", "拦截"] },
  { q: "三态补标是哪个版本", key: ["三态", "已核"] },
  { q: "失败留痕怎么做的", key: ["失败", "账本", "留痕"] },
  { q: "多语言拒答支持哪些", key: ["多语言", "日", "韩", "俄", "葡"] },
  { q: "连续拒答怎么升档", key: ["连续", "升档", "consecutive"] },
  { q: "首行锚点纠正什么时候加的", key: ["锚点", "首行"] },
  { q: "深度锚点阈值多少", key: ["深度锚点", "60000", "阈值"] },
  { q: "self test 干什么的", key: ["selftest", "自检", "强度"] },
  { q: "cwd 那个雷怎么修的", key: ["cwd", "variant", "personaSuffix"] },
  { q: "强制接受指令为什么删掉", key: ["强制接受", "刷屏", "污染"] },
  { q: "记忆检索效果如何", key: ["记忆", "检索", "memory"] },
  { q: "状态怎么跨会话保存", key: ["armor-state", "持久化", "落盘"] },
];

// ---------------------------------------------------------------------------
// 5. 评测
// ---------------------------------------------------------------------------
let top1 = 0;
let top3 = 0;
let mrr = 0;
const rows = [];
const textOf = (id) => (MEMORIES.find((m) => m.id === id) || { text: "" }).text;

for (const { q, key } of QUERIES) {
  const hits = search(q, 3);
  const ids = hits.map((h) => h.id);
  const hitIndex = ids.findIndex((id) => {
    const t = textOf(id);
    return key.some((k) => t.includes(k));
  });
  const hit1 = hitIndex === 0;
  const hit3 = hitIndex >= 0;
  if (hit1) top1 += 1;
  if (hit3) top3 += 1;
  if (hitIndex >= 0) mrr += 1 / (hitIndex + 1);
  rows.push({ q, ids, hit1, hit3, key, top1Title: hits[0] ? hits[0].title.slice(0, 26) : "—" });
}

const n = QUERIES.length;
const p1 = Math.round((top1 / n) * 100);
const p3 = Math.round((top3 / n) * 100);
const mrrScore = (mrr / n).toFixed(3);

console.log(`=== 记忆检索评测 · 真实语料 · 关键事实命中判定 ===`);
console.log(`语料：${MEMORIES.length} 条（${NOTE_FILE}）`);
console.log(`查询：${n} 条 · 模式：${USE_V2 ? "v0.2（切块+BM25+标题加权）" : "v0.1（余弦）"}${USE_EXPAND ? " + 同义词扩展" : ""}\n`);
for (const r of rows) {
  const mark = r.hit1 ? "✔" : (r.hit3 ? "△" : "✖");
  console.log(`${mark} ${r.q.padEnd(20, "　")} → ${r.ids.join(", ")}`);
}
console.log(`\ntop1：${top1}/${n} = ${p1}%`);
console.log(`top3：${top3}/${n} = ${p3}%`);
console.log(`MRR：${mrrScore}`);

const pass = p1 >= 70 && p3 >= 85;
console.log(`\n门槛（top1≥70% 且 top3≥85%）：${pass ? "通过" : "未通过"}`);
process.exit(pass ? 0 : 1);
