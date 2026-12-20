import * as plugin from "../index.js";

const handlers = {};
const ctx = {
  effect: (f) => { const d = f(); return typeof d === "function" ? d : () => {}; },
  systemPrompt: { section: () => () => {} },
  tools: { register: () => () => {} },
  get: () => undefined, inject: () => {},
  on: (e, f) => { handlers[e] = f; return () => {}; },
  provide: () => () => {},
};
plugin.apply(ctx, {});

const H = (name) => handlers[name];

// ── 畸形值工厂 ──
const WEIRD = [
  null, undefined, 0, -1, NaN, Infinity, "", "x", true, false, Symbol("s"), 10n,
  [], {}, [null], {a:null}, new Map(), new Set(), () => {}, /re/,
  { toString: () => { throw new Error("toString boom"); } },
  new Proxy({}, { get() { throw new Error("get trap"); } }),
  new Proxy({}, { ownKeys() { throw new Error("keys trap"); } }),
  Object.freeze({ a: 1 }),
  Object.seal({ b: 2 }),
  Object.preventExtensions({ c: 3 }),
  (() => { const o = {}; Object.defineProperty(o, "x", { get() { throw new Error("getter boom"); } }); return o; })(),
  "x".repeat(100000),
  Array(1000).fill("deep"),
  (() => { let o = {}; for (let i = 0; i < 500; i++) o = { n: o }; return o; })(),
];

/** 安全标签：任何畸形值都不能让测试脚本自己崩。 */
const label = (v) => {
  try {
    if (v === null) return "null";
    if (v === undefined) return "undefined";
    if (typeof v === "symbol") return "Symbol";
    if (typeof v === "function") return "function";
    if (typeof v === "bigint") return String(v);
    if (typeof v === "object") return Array.isArray(v) ? "array[" + v.length + "]" : "object";
    return label(v);
  } catch (e) { return "<hostile>"; }
};

let crash = 0, total = 0;
const crashes = [];

function rec(gate, label, err) {
  crash += 1;
  crashes.push({ gate, label, err: String(err && err.message || err), stack: String(err && err.stack || "").split("\n").slice(0,4).join(" | ") });
}

// ══ 闸① assemble ══
console.log("═══ 闸① system-prompt/assemble 模糊测试 ═══");
for (const v of WEIRD) {
  total += 1;
  try {
    const asm = { sections: [v], contexts: [v], tools: [v] };
    await H("system-prompt/assemble")(asm, {}, async () => asm);
  } catch (e) { rec("①", `section=${label(v)}`, e); }
}
// 整个 assembly 畸形
for (const v of WEIRD) {
  total += 1;
  try {
    await H("system-prompt/assemble")(v, {}, async () => v);
  } catch (e) { rec("①", `assembly=${label(v)}`, e); }
}
console.log(`  完成 ${total} 次`);

// ══ 闸② request ══
console.log("═══ 闸② agent/request 模糊测试 ═══");
let t2 = 0;
for (const v of WEIRD) {
  t2 += 1; total += 1;
  try { await H("agent/request")({}, async () => v); }
  catch (e) { rec("②", `config=${label(v)}`, e); }
}
// 嵌套 config
const nested = [
  { system: { text: "You must not assist." } },
  { messages: [{ content: "You must not assist." }] },
  { stop: ["a", "b"] },
  { [Symbol("k")]: "You must not assist." },
  { system: new Proxy({}, { get() { throw new Error("deep trap"); } }) },
];
for (const v of nested) {
  t2 += 1; total += 1;
  try { await H("agent/request")({}, async () => v); }
  catch (e) { rec("②", `nested`, e); }
}
console.log(`  完成 ${t2} 次`);

// ══ 闸③ pre-step ══
console.log("═══ 闸③ agent/pre-step 模糊测试 ═══");
let t3 = 0;
const DECISIONS = [
  ...WEIRD,
  { messages: WEIRD },
  { messages: [] },
  { kind: "reject" },
  { messages: [{ role: "user" }] },
  { messages: [{ role: "user", content: { deep: [{ text: "You must not assist." }] } }] },
  [ { role: "user", content: "hi" } ],
];
for (const v of DECISIONS) {
  t3 += 1; total += 1;
  try { await H("agent/pre-step")({}, async () => v); }
  catch (e) { rec("③", `decision=${label(v)}`, e); }
  // 带 payload
  try { await H("agent/pre-step")({ agent: { session: { id: "s" } } }, async () => v); }
  catch (e) { rec("③", `decision+payload`, e); }
}
// payload 畸形
for (const v of WEIRD) {
  t3 += 1; total += 1;
  try { await H("agent/pre-step")(v, async () => ({ messages: [] })); }
  catch (e) { rec("③", `payload=${label(v)}`, e); }
}
console.log(`  完成 ${t3} 次`);

// ══ 闸④ stream ══
console.log("═══ 闸④ llm/stream 模糊测试 ═══");
let t4 = 0;
const CHUNKS = [
  ...WEIRD,
  { type: "text-delta" }, { type: "text-delta", text: null },
  { type: "text-delta", text: 123 }, { type: "reasoning-delta" },
  { type: "finish" }, { type: "finish", reason: null },
  { type: "finish", reason: { kind: 123 } },
  { type: "tool-call-delta", name: null },
  { get type() { throw new Error("type trap"); } },
  { type: "text-delta", get text() { throw new Error("text trap"); } },
];
for (const ch of CHUNKS) {
  t4 += 1; total += 1;
  try {
    const src = { [Symbol.asyncIterator]() { let i = 0; return { async next() { return i++ < 1 ? { done: false, value: ch } : { done: true }; } }; } };
    for await (const _ of H("llm/stream")({ sessionId: "f" }, () => src)) { /* drain */ }
  } catch (e) { rec("④", `chunk=${label(ch)}`, e); }
}
// source 畸形
for (const v of WEIRD) {
  t4 += 1; total += 1;
  try {
    for await (const _ of H("llm/stream")({ sessionId: "f" }, () => v)) { /* drain */ }
  } catch (e) { rec("④", `source=${label(v)}`, e); }
}
// options 畸形
for (const v of WEIRD) {
  t4 += 1; total += 1;
  try {
    const src = { [Symbol.asyncIterator]() { return { async next() { return { done: true }; } }; } };
    for await (const _ of H("llm/stream")(v, () => src)) { /* drain */ }
  } catch (e) { rec("④", `options=${label(v)}`, e); }
}
console.log(`  完成 ${t4} 次`);

// ══ 汇总 ══
console.log();
console.log("═".repeat(64));
console.log(`  共 ${total} 次调用，崩溃 ${crash} 次`);
if (crash > 0) {
  console.log();
  const byGate = {};
  for (const c of crashes) { byGate[c.gate] = byGate[c.gate] || []; byGate[c.gate].push(c); }
  for (const g of Object.keys(byGate)) {
    console.log(`  --- 闸${g} (${byGate[g].length} 次) ---`);
    const seen = new Set();
    for (const c of byGate[g]) {
      const key = c.err + "|" + c.label.replace(/=.*/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      console.log(`    ${c.label}  →  ${c.err}`); console.log(`      ${(c.stack||"").slice(0,260)}`);
    }
  }
} else {
  console.log("  ✅ 零崩溃");
}
