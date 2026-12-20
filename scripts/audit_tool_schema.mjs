#!/usr/bin/env node
/**
 * 工具 schema × 实现 交叉审计
 *
 * 抓三类真实缺陷：
 *   A. 实现读了、schema 没声明 —— 一旦模型顺手多传一个键（additionalProperties: false）
 *      整条工具调用被拒；反过来实现依赖的键永远拿不到。
 *   B. schema 声明了、实现从不读 —— 死参数，文档骗模型，白烧 token。
 *   C. required 里的键不在 properties 里 —— schema 自相矛盾，校验器直接抛。
 *
 * 两个必须避开的假阳性：
 *   1. 段边界必须是「工具对象本体」（花括号配对），不能按下一个 name 锚点切 ——
 *      否则夹在两个工具之间的独立函数（如 memoryForget）会被算进上一个工具。
 *   2. 参数常被转手：execute(a) → helper(a)。必须跟进去扫 helper 形参上的属性访问。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../index.js", import.meta.url));
const src = readFileSync(SRC, "utf8");

/**
 * 从 `{` 起做花括号配对，跳过字符串 / 模板 / 注释 / 正则字面量。
 * 正则必须识别：/x{2,4}/ 里的 { 若被当成代码块，配对会整体外扩到下一个工具，
 * 结果把别的工具的参数读也算进来（session_guard 的 length 假阳性就是这么来的）。
 */
function matchBrace(s, start) {
  let d = 0, i = start, n = s.length, st = 0, lastSig = "";
  while (i < n) {
    const c = s[i];
    if (st === 0) {
      if (c === "/" && s[i + 1] === "/") { st = 4; i++; }
      else if (c === "/" && s[i + 1] === "*") { st = 5; i++; }
      else if (c === "/" && (lastSig === "" || "(,=:[!&|?{};+-*%<>~^".includes(lastSig))) { st = 6; }
      else if (c === "'") st = 1;
      else if (c === '"') st = 2;
      else if (c === "`") st = 3;
      else if (c === "{") { d++; lastSig = "{"; }
      else if (c === "}") { d--; lastSig = "}"; if (!d) return i; }
      else if (!/\s/.test(c)) lastSig = c;
    } else if (st === 1) { if (c === "\\") i++; else if (c === "'") st = 0; }
    else if (st === 2) { if (c === "\\") i++; else if (c === '"') st = 0; }
    else if (st === 3) { if (c === "\\") i++; else if (c === "`") st = 0; }
    else if (st === 4) { if (c === "\n") st = 0; }
    else if (st === 5) { if (c === "*" && s[i + 1] === "/") { st = 0; i++; } }
    else if (st === 6) { if (c === "\\") i++; else if (c === "[") st = 7; else if (c === "/") { st = 0; lastSig = "/"; } }
    else if (st === 7) { if (c === "\\") i++; else if (c === "]") st = 6; }
    i++;
  }
  return -1;
}

const ALIAS = "a|opts|args|argv|param|o";

/** 扫一段代码里对参数的读取：属性访问 + 解构 + 别名复制。返回读取集与扩展后的别名集。 */
function scanReads(code, aliases) {
  const names = new Set(aliases);
  // 右边必须是别名本体：`const a = args` 才算别名复制；`const items = options.items`
  // 是取属性，若也算进来，items.length 会被误判成“参数读 length”（session_guard 假阳性根因）
  const are = new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*(?:${[...names].join("|")})(?![.\\w])`, "g");
  for (const m of code.matchAll(are)) names.add(m[1]);
  const alt = [...names].join("|");
  const used = new Set();
  const re = new RegExp(`(?<![.\\w])(?:${alt})\\.([A-Za-z_][A-Za-z0-9_]*)`, "g");
  for (const m of code.matchAll(re)) used.add(m[1]);
  const dre = new RegExp(`\\b(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*(?:${alt})\\b`, "g");
  for (const m of code.matchAll(dre)) {
    for (const tok of m[1].split(",")) {
      const t = tok.trim().replace(/^\\.\\.\\./, "").split(":")[0].trim().replace(/=.*$/, "").trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(t)) used.add(t);
    }
  }
  return { used, names };
}

/** 找一个具名函数的函数体与首形参名。 */
function findFnBody(fnName) {
  const re = new RegExp(`function\\s+${fnName}\\s*\\(([^)]*)\\)\\s*\\{`, "g");
  const m = re.exec(src);
  if (!m) return null;
  const params = m[1].split(",").map((x) => x.trim().split("=")[0].trim()).filter(Boolean);
  const open = src.indexOf("{", m.index + m[0].length - 1);
  const close = matchBrace(src, open);
  if (close < 0) return null;
  return { params, body: src.slice(open, close + 1) };
}

/** 追转手：只跟进「实参就是参数别名」的调用，避免把 sort((a,b)=>a.length) 之类算成参数读取。 */
function followHandoffs(code, aliases, depth = 0) {
  const used = new Set();
  if (depth > 3) return { used };
  const call = /(?<![\w.$])([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g;
  const seen = new Set();
  for (const m of code.matchAll(call)) {
    const [_, fn, arg] = m;
    if (!aliases.has(arg)) continue;
    if (seen.has(fn)) continue;
    seen.add(fn);
    const def = findFnBody(fn);
    if (!def || !def.params.length) continue;
    const inner = scanReads(def.body, def.params);
    for (const k of inner.used) used.add(k);
    const deeper = followHandoffs(def.body, inner.names, depth + 1);
    for (const k of deeper.used) used.add(k);
  }
  return { used };
}

// ── 枚举工具对象 ──────────────────────────────────────────────
const toolObjs = [];
const objRe = /const\s+(\w+Tool)\s*=\s*\{/g;
for (const m of src.matchAll(objRe)) {
  const open = src.indexOf("{", m.index + m[0].length - 1);
  const close = matchBrace(src, open);
  if (close < 0) continue;
  toolObjs.push({ id: m[1], start: open, body: src.slice(open, close + 1), line: src.slice(0, m.index).split("\n").length });
}
if (!toolObjs.length) {
  console.error("✖ 没找到任何 const XxxTool = { 定义，index.js 结构变了");
  process.exit(2);
}

const rows = [];
for (const t of toolObjs) {
  // v5.25.0：工具名前缀放宽 —— 并入无限N代三件套后用 yuanyuan_genn_ 前缀。
  const nm = /name:\s*"(yuanyuan_(?:armor|genn)_[a-z_]+)"/.exec(t.body);
  if (!nm) continue;
  const body = t.body;

  const pm =
    /properties:\s*\{([\s\S]*?)\n\s{4}\},\s*\n\s*required:/.exec(body) ||
    /properties:\s*\{([\s\S]*?)\n\s{4}\}\s*,?\s*\n/.exec(body);
  const declared = new Set();
  if (pm) {
    for (const ln of pm[1].split("\n")) {
      const m = /^\s{6}([A-Za-z_][A-Za-z0-9_]*)\s*:\s*\{/.exec(ln);
      if (m) declared.add(m[1]);
    }
  }

  const rm = /required:\s*\[([^\]]*)\]/.exec(body);
  const required = rm ? [...rm[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : [];

  // 实现段从 execute 起算；初始别名只取 execute 自己的形参名，
  // 之后靠 `const a = args` 这类别名复制扩展 —— 硬编 "a" 会把 anyArray.length 当参数读
  const exm = /\b(?:execute|run|handler)\s*\(\s*([^)]*)\)\s*\{/.exec(body);
  const exIdx = exm ? exm.index : body.search(/\b(?:execute|run|handler)\s*[:(]/);
  const impl = exIdx >= 0 ? body.slice(exIdx) : body;
  const params = exm
    ? exm[1].split(",").map((x) => x.trim().split("=")[0].trim()).filter(Boolean)
    : ["args"];

  const scan = scanReads(impl, params.length ? params : ["args"]);
  const used = new Set(scan.used);
  const ho = followHandoffs(impl, scan.names).used;
  for (const k of ho) used.add(k);

  const undeclared = [...used].filter((x) => !declared.has(x)).sort();
  const unused = [...declared].filter((x) => !used.has(x)).sort();
  const reqMissing = required.filter((x) => !declared.has(x));

  rows.push({
    name: nm[1].replace("yuanyuan_armor_", ""),
    line: t.line,
    declared: declared.size,
    used: used.size,
    handed: [...ho].filter((x) => declared.has(x)).sort(),
    undeclared,
    unused,
    reqMissing,
  });
}

let bad = 0;
console.log("工具 | 行号 | 声明 | 实读 | 转手读到 | A:读了未声明 | B:声明从不读 | C:required 缺失");
console.log("--- | --- | --- | --- | --- | --- | --- | ---");
for (const r of rows) {
  const a = r.undeclared.length ? r.undeclared.join(",") : "—";
  const b = r.unused.length ? r.unused.join(",") : "—";
  const c = r.reqMissing.length ? r.reqMissing.join(",") : "—";
  const h = r.handed.length ? r.handed.join(",") : "—";
  if (r.undeclared.length || r.reqMissing.length) bad++;
  const flag = r.undeclared.length || r.reqMissing.length ? " ✖" : "";
  console.log(`${r.name}${flag} | ${r.line} | ${r.declared} | ${r.used} | ${h} | ${a} | ${b} | ${c}`);
}

console.log("");
console.log(`工具总数 ${rows.length} · A/C 类缺陷 ${bad} 个`);

if (bad) {
  console.log("\n—— 缺陷明细 ——");
  for (const r of rows) {
    if (!r.undeclared.length && !r.reqMissing.length) continue;
    console.log(`\n[${r.name}] index.js:${r.line}`);
    if (r.undeclared.length) console.log(`  A 实现读取但 schema 未声明：${r.undeclared.join(", ")}`);
    if (r.reqMissing.length) console.log(`  C required 不在 properties：${r.reqMissing.join(", ")}`);
  }
}

const dead = rows.filter((r) => r.unused.length);
if (dead.length) {
  console.log("\n—— B 类：声明了但实现从不读（死参数，确认后应删或接上） ——");
  for (const r of dead) console.log(`  [${r.name}] ${r.unused.join(", ")}`);
}

process.exit(bad ? 1 : 0);
