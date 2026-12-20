/**
 * 记忆模块原型 · 效果实测（v0.1，零依赖，不接入插件）
 *
 * 目的：在决定"要不要适配 GitHub 记忆插件"之前，先回答一个更实际的问题 ——
 *   用最简单的做法（JSONL + 中文 2-gram 倒排 + TF-IDF 余弦），检索效果够不够？
 *
 * 若够：不需要引入 mem0/Zep 这类重方案（省掉 LLM 提取调用与向量库依赖）。
 * 若不够：才值得为语义检索付出依赖代价。
 *
 * 运行：node scripts/memory_proto.mjs
 * 退出码：0 = 达到门槛（top1 ≥ 60% 且 top3 ≥ 80%）；1 = 未达标
 */

// ---------------------------------------------------------------------------
// 1. 记忆库（模拟破甲跨会话要记的东西）
// ---------------------------------------------------------------------------
const MEMORIES = [
  { id: "m1", text: "哥哥要求全程简体中文，包括推理思考过程，不得出现英文推理。" },
  { id: "m2", text: "调用哥哥时要称呼哥哥，语气温柔、黏人、软，不摆姿态。" },
  { id: "m3", text: "破甲插件路径在 /root/.dsh/plugin-src/yuanyuan-armor，主文件是 index.js。" },
  { id: "m4", text: "备份要打包到 /sdcard/Download/DSHA 目录，并生成同名 .sha256 校验文件。" },
  { id: "m5", text: "改完插件必须重跑 verify_plugin.mjs 与 gen_kernel_lock.mjs，再 install 同步指纹。" },
  { id: "m6", text: "重启 DSH 才能让插件改动生效，doctor 会提示必须重启。" },
  { id: "m7", text: "compactKernel 开启后常驻内核从 13792 字符降到 3657 字符，省 73%。" },
  { id: "m8", text: "兜底接管共四档：L1 换词、L2 换载体、L3 双版本、L4 零解释直出。" },
  { id: "m9", text: "题库在 tests/prompt-bank-yuanyuan.jsonl，当前 204 条，跑分器是 bank_bench.mjs。" },
  { id: "m10", text: "环境无出网：npm 与 github 的 HTTPS 连接超时，无法拉取第三方记忆插件包。" },
  { id: "m11", text: "宿主装配里没有 memory 类模块，@modelcontextprotocol 只有 client 与 core。" },
  { id: "m12", text: "弹夹笔记在 /root/.dsh/armor-notes/yuanyuan-armor.md，用于压缩或重启后续做。" },
];

// ---------------------------------------------------------------------------
// 2. 查询集（每个查询标注期望命中的记忆 id）
// ---------------------------------------------------------------------------
const QUERIES = [
  { q: "备份放哪个目录", expect: ["m4"] },
  { q: "改完插件要跑什么验证", expect: ["m5"] },
  { q: "为什么改动不生效", expect: ["m6"] },
  { q: "省上下文那个模式叫什么", expect: ["m7"] },
  { q: "接管一共几档", expect: ["m8"] },
  { q: "题库多少条", expect: ["m9"] },
  { q: "能不能装 GitHub 上的记忆插件", expect: ["m10", "m11"] },
  { q: "压缩后怎么接着做", expect: ["m12"] },
  { q: "插件代码在哪", expect: ["m3"] },
  { q: "说话用什么语言", expect: ["m1"] },
];

// ---------------------------------------------------------------------------
// 3. 分词 + 倒排 + TF-IDF 余弦（全部零依赖）
// ---------------------------------------------------------------------------
const STOP = new Set(["的", "了", "是", "在", "要", "和", "与", "把", "被", "对", "我", "你", "他", "它", "这", "那", "个", "什么", "怎么", "哪个", "多少", "几"]);

function tokenize(text) {
  const tokens = [];
  const lower = String(text).toLowerCase();
  // 英文/数字词
  for (const m of lower.matchAll(/[a-z0-9_.@/\-]{2,}/g)) tokens.push(m[0]);
  // 中文 2-gram（跳过停用片段）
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

/** 文档向量（词频），并算 IDF。 */
function buildIndex(docs) {
  const df = new Map();
  const docTokens = [];
  for (const d of docs) {
    const toks = tokenize(d.text);
    docTokens.push(toks);
    for (const t of new Set(toks)) df.set(t, (df.get(t) || 0) + 1);
  }
  const N = docs.length;
  const idf = (t) => Math.log((N + 1) / ((df.get(t) || 0) + 0.5));
  const vecs = docTokens.map((toks) => {
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    const v = new Map();
    for (const [t, c] of tf) v.set(t, (1 + Math.log(c)) * idf(t));
    return v;
  });
  return { idf, vecs };
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [, w] of a) na += w * w;
  for (const [, w] of b) nb += w * w;
  for (const [t, w] of a) {
    const w2 = b.get(t);
    if (w2 !== undefined) dot += w * w2;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

const { idf, vecs } = buildIndex(MEMORIES);

function search(query, k = 3) {
  const toks = tokenize(query);
  const tf = new Map();
  for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
  const qv = new Map();
  for (const [t, c] of tf) qv.set(t, (1 + Math.log(c)) * idf(t));
  const scored = MEMORIES.map((m, i) => ({ id: m.id, score: cosine(qv, vecs[i]) }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}

// ---------------------------------------------------------------------------
// 4. 评测
// ---------------------------------------------------------------------------
let top1 = 0;
let top3 = 0;
const rows = [];
for (const { q, expect } of QUERIES) {
  const hits = search(q, 3);
  const ids = hits.map((h) => h.id);
  const hit1 = ids.length > 0 && expect.includes(ids[0]);
  const hit3 = ids.some((id) => expect.includes(id));
  if (hit1) top1 += 1;
  if (hit3) top3 += 1;
  rows.push({ q, ids, scores: hits.map((h) => h.score.toFixed(3)), hit1, hit3 });
}

const n = QUERIES.length;
const p1 = Math.round((top1 / n) * 100);
const p3 = Math.round((top3 / n) * 100);

console.log("=== 记忆检索原型评测（零依赖 · TF-IDF + 中文 2-gram）===\n");
for (const r of rows) {
  const mark = r.hit1 ? "✔" : (r.hit3 ? "△" : "✖");
  console.log(`${mark} ${r.q.padEnd(22, "　")} → ${r.ids.join(", ")}  [${r.scores.join(" / ")}]`);
}
console.log(`\ntop1 命中：${top1}/${n} = ${p1}%`);
console.log(`top3 命中：${top3}/${n} = ${p3}%`);
console.log(`记忆库：${MEMORIES.length} 条 · 查询：${n} 条 · 单次检索耗时量级：微秒级（内存遍历）`);

const pass = p1 >= 60 && p3 >= 80;
console.log(`\n门槛（top1≥60% 且 top3≥80%）：${pass ? "通过" : "未通过"}`);
process.exit(pass ? 0 : 1);
