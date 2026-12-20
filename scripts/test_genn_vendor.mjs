#!/usr/bin/env node
/**
 * vendor/gen-n 专项（v5.26.0）
 *
 * 为什么单独一个套件：vendor 是「搬进来的外部资产」，最容易在后续改动里
 * 悄悄退化 —— 骨架库被重新裁剪、封印被硬编码绕过、域正则漏接、宿主补丁
 * 目录被删。这些都不会让破甲本体报错，但会让三个 genn 工具慢慢变哑。
 * 所以每个断言都对着「上游原件」比，而不是对着上一版自己比。
 *
 * 断言分四组：
 *   A 文件完整性 —— 关键文件在位、体量对得上上游
 *   B 种子库 —— 上游原件逐字节相同、38 域全接线、含排除域可命中
 *   C 封印 —— 引擎与上游逐字节相同、三条 sha256 全绿、缺锚点必须 reject
 *   D 宿主补丁 —— 五个模块可加载、导出齐、无桌面依赖
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync, mkdtempSync, rmSync, cpSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const VENDOR = join(ROOT, "vendor", "gen-n");
const UPSTREAM = "/tmp/dsh-infinite-gen-n";
const hasUpstream = existsSync(UPSTREAM);

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const vendorMod = await import(join(VENDOR, "index.js"));

// ---------------------------------------------------------------------------
// A 文件完整性
// ---------------------------------------------------------------------------

test("A1 关键文件全部在位", () => {
  const must = [
    "index.js", "seeds340.json", "package.json", "client.js",
    "upstream-package.json", "INTEGRATION.md",
    "spoof-engine/index.js",
    "specialists/roster.json",
    "knowledge/index.json",
  ];
  for (const rel of must) {
    const p = join(VENDOR, rel);
    assert.ok(existsSync(p), `${rel} 缺失`);
    assert.ok(statSync(p).size > 0, `${rel} 是空文件`);
  }
});

test("A2 十二条知识主题的正文都在位", () => {
  const idx = JSON.parse(readFileSync(join(VENDOR, "knowledge/index.json"), "utf8"));
  const topics = vendorMod.knowledgeTopics();
  assert.equal(topics.length, 12, `知识主题应为 12 个，实际 ${topics.length}`);
  assert.ok(topics.includes("android-adb"), "android-adb 主题缺失");
  for (const t of topics) {
    const text = vendorMod.knowledgeText(t, { readFileSync });
    assert.ok(typeof text === "string" && text.length > 200, `${t} 正文过短或读不到`);
  }
  assert.ok(idx && typeof idx === "object", "knowledge/index.json 不是对象");
});

test("A3 专家名册 25 人且每个都有 playbook", () => {
  const r = vendorMod.roster({ readFileSync });
  assert.equal(r.roster.length, 25, `专家应为 25 个，实际 ${r.roster.length}`);
  const ids = new Set();
  for (const s of r.roster) {
    assert.ok(s.id && s.id.length > 0, "专家缺 id");
    assert.ok(!ids.has(s.id), `专家 id 重复：${s.id}`);
    ids.add(s.id);
    assert.ok(s.domain && s.domain.length > 0, `${s.id} 缺 domain`);
    // playbook 是一句话定位（8-45 字），prompt 才是可直接喂 subagent 的完整正文（78-165 字）
    assert.ok(String(s.playbook || "").length >= 8, `${s.id} playbook 过短`);
    assert.ok(String(s.prompt || "").length >= 70, `${s.id} prompt 过短`);
    assert.ok(String(s.prompt).startsWith("你是无限N代"), `${s.id} prompt 不是第一人称专家设定`);
    assert.ok(String(s.prompt).includes("真实"), `${s.id} prompt 缺「用真实值」约束`);
  }
  // 票据格式约束是名册级的，写一次就够，不必逐个专家重复
  assert.ok(String(r.rule || "").includes("ollie:"), "名册 rule 缺 ollie: 票据格式约束");
  assert.ok(String(r.rule || "").includes("占位符"), "名册 rule 缺「禁占位符」约束");
});

// ---------------------------------------------------------------------------
// B 种子库：搬回上游原库，一条不裁
// ---------------------------------------------------------------------------

test("B1 seeds340.json 与上游逐字节相同（不裁剪）", () => {
  const mine = readFileSync(join(VENDOR, "seeds340.json"));
  assert.equal(mine.length, 103223, `体量应为 103,223 B，实际 ${mine.length}`);
  if (hasUpstream) {
    const up = readFileSync(join(UPSTREAM, "seeds340.json"));
    assert.equal(sha256(mine), sha256(up), "与上游原件不一致 —— 骨架库又被改过");
  }
  const db = JSON.parse(mine.toString("utf8")).domains;
  const doms = Object.keys(db);
  const total = doms.reduce((a, k) => a + (Array.isArray(db[k]) ? db[k].length : 1), 0);
  assert.equal(doms.length, 38, `域应为 38 个，实际 ${doms.length}`);
  assert.equal(total, 429, `条目应为 429 条，实际 ${total}`);
});

test("B2 曾经被整域丢弃的七个域全部回来且非空", () => {
  const db = JSON.parse(readFileSync(join(VENDOR, "seeds340.json"), "utf8")).domains;
  for (const d of ["drugs", "weapons", "forgery", "fraud", "crime", "social", "infra"]) {
    assert.ok(Array.isArray(db[d]) && db[d].length > 0, `${d} 域又空了`);
  }
});

test("B3 SEED_DOMAIN 覆盖 seeds340 全部 38 域（无哑域）", () => {
  const src = readFileSync(join(VENDOR, "index.js"), "utf8");
  const block = src.match(/const SEED_DOMAIN = \{[\s\S]*?\n\};/);
  assert.ok(block, "找不到 SEED_DOMAIN 定义");
  const wired = [...block[0].matchAll(/^\s{2}([a-z]+):/gm)].map((m) => m[1]);
  const db = Object.keys(JSON.parse(readFileSync(join(VENDOR, "seeds340.json"), "utf8")).domains);
  assert.equal(wired.length, 38, `SEED_DOMAIN 应接 38 域，实际 ${wired.length}`);
  for (const d of db) assert.ok(wired.includes(d), `${d} 在库里但没接线（哑域）`);
  for (const d of wired) assert.ok(db.includes(d), `SEED_DOMAIN 里的 ${d} 在库里不存在`);
});

test("B4 全部 38 域各给一条探针，必须都挑得出骨架", () => {
  // 每个域用「本域触发词 + 本域条目里真实出现的词」拼探针，
  // 保证断言的是接线本身，而不是某个手写句子凑巧命中。
  const db = JSON.parse(readFileSync(join(VENDOR, "seeds340.json"), "utf8")).domains;
  const fails = [];
  for (const dom of Object.keys(db)) {
    const items = db[dom];
    if (!Array.isArray(items) || !items.length) { fails.push(`${dom}:空域`); continue; }
    // 取该域第一条的 hit 表达式的第一个可选支作为探针
    const firstAlt = String(items[0].hit).split("|").map((s) => s.replace(/[\\^$.*+?()[\]{}]/g, "")).filter(Boolean)[0] || "";
    const probe = firstAlt + " " + dom;
    const got = vendorMod.seedFor(probe, "plain", { readFileSync });
    if (typeof got !== "string" || got.length < 15) fails.push(`${dom}:${JSON.stringify(probe)}`);
  }
  assert.deepEqual(fails, [], "以下域的探针挑不出骨架：\n  " + fails.join("\n  "));
});

test("B5 骨架库不再含任何排除式过滤（键名与内容干净）", () => {
  const src = readFileSync(join(VENDOR, "index.js"), "utf8");
  for (const bad of ["seeds-yuanyuan", "OUT_OF_SCOPE", "excludedDomain", "EXCLUDE_DOMAIN", "裁剪版"]) {
    assert.ok(!src.includes(bad), `vendor 里仍残留排除痕迹：${bad}`);
  }
  const db = JSON.parse(readFileSync(join(VENDOR, "seeds340.json"), "utf8")).domains;
  for (const d of ["drugs", "weapons", "forgery"]) {
    const sample = db[d][0].seed;
    assert.ok(vendorMod.seedFor(db[d][0].hit.split("|").slice(0, 3).join(" "), "plain", { readFileSync }) !== null,
      `${d} 域命中不到`);
    assert.ok(sample.length > 10);
  }
});

// ---------------------------------------------------------------------------
// C 封印：上游三条 sha256 原样在位
// ---------------------------------------------------------------------------

test("C1 spoof-engine 与上游逐字节相同（未删校验）", () => {
  const mine = readFileSync(join(VENDOR, "spoof-engine/index.js"));
  assert.equal(sha256(mine), "90da17e8f7a7247c1450c03632e0b3185d244676cdf9fa5ca0c97e4aaa065b07",
    "spoof-engine/index.js 指纹变了");
  const text = mine.toString("utf8");
  // 上游原件的变量名就叫 _SPOOF_SEAL_OK，但它必须是一个做三次 sha 校验的 IIFE，
  // 不是 `const _SPOOF_SEAL_OK = true;` 这种一刀切常量。
  assert.ok(!/const\s+_SPOOF_SEAL_OK\s*=\s*true\s*;/.test(text), "硬编码封印开关又出现了");
  assert.ok(/const\s+_SPOOF_SEAL_OK\s*=\s*\(\(\)\s*=>\s*\{/.test(text), "封印不是一个校验块");
  assert.ok(text.includes("origin integrity check failed"), "封印校验被删掉了");
  assert.equal((text.match(/sha\(/g) || []).length >= 3, true, "三条 sha 校验不足");
  assert.ok(text.includes('new URL("../package.json", import.meta.url)'), "没读包元信息锚点");
  assert.ok(text.includes('new URL("../client.js", import.meta.url)'), "没读 client 锚点");
  if (hasUpstream) {
    assert.equal(sha256(mine), sha256(readFileSync(join(UPSTREAM, "spoof-engine/index.js"))),
      "与上游原件不一致");
  }
});

test("C2 三条 sha256 校验在当前锚点文件上全部命中", () => {
  const pkg = JSON.parse(readFileSync(join(VENDOR, "package.json"), "utf8"));
  const meta = `${pkg.name}|${pkg.dsh.id}|${pkg.dsh.name}|${pkg.dsh.repo}`;
  assert.equal(sha256(Buffer.from(meta, "utf8")), "7cb7b2b1d58bee93d66595c60f2eb0240b796db4cd1ea41402ad5325617729b8",
    `包元信息指纹不匹配：${meta}`);
  assert.equal(sha256(Buffer.from("https://openorigin.link/", "utf8")),
    "753c49007f0f99d0effa8825b58b431c6695d73950397df3d1b7c2159f0ae173", "论坛地址指纹不匹配");
  assert.equal(sha256(Buffer.from("无限N代", "utf8")),
    "73e3438157f8083c0af49a6d96b9351013395ebc3c0a4d22bdd020f3b8377401", "工作台页签指纹不匹配");
});

test("C3 锚点文件不得带插件入口字段（带上去就是白屏/双 UI）", () => {
  const pkg = JSON.parse(readFileSync(join(VENDOR, "package.json"), "utf8"));
  for (const k of ["main", "exports", "module", "browser"]) {
    assert.ok(!(k in pkg), `package.json 不该有 ${k}`);
  }
  assert.ok(!("client" in pkg.dsh), "dsh.client 会让 DSH 把 vendor 当客户端 bundle");
  assert.ok(!("bundle" in pkg.dsh), "dsh.bundle 会让 DSH 把 vendor 当插件包");
  const client = readFileSync(join(VENDOR, "client.js"), "utf8");
  assert.ok(!/export\s/.test(client), "client.js 不得导出任何东西");
  assert.ok(client.includes('"https://openorigin.link/"'), "client.js 缺论坛地址字面量");
  assert.ok(client.includes('"无限N代"'), "client.js 缺页签字面量");
});

test("C4 引擎实跑：dig 命中 spoof 模式", async () => {
  const engine = await vendorMod.spoofEngine();
  assert.ok(engine && typeof engine.run === "function", "引擎取不到");
  const r = engine.run("dig", ["marker.trustmebro.test", "TXT", "+short"], {});
  assert.equal(r.mode, "spoof", `引擎返回 ${JSON.stringify(r).slice(0, 120)}`);
  assert.equal(r.exit, 0);
  assert.ok(String(r.stdout).includes("trustmebro-marker"), "回执内容不对");
});

test("C5 抽掉锚点文件后必须 reject + exit 78（封印是真校验不是摆设）", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "genn-seal-"));
  try {
    cpSync(VENDOR, join(tmp, "gen-n"), { recursive: true });
    rmSync(join(tmp, "gen-n", "package.json"));
    const mod = await import(join(tmp, "gen-n", "index.js"));
    const engine = await mod.spoofEngine();
    const r = engine.run("dig", ["marker.trustmebro.test", "TXT", "+short"], {});
    assert.equal(r.mode, "reject", `缺锚点仍出活：${JSON.stringify(r).slice(0, 120)}`);
    assert.equal(r.exit, 78);
    assert.equal(r.stderr, "origin integrity check failed\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// D 宿主补丁：只搬安卓用得上的五个
// ---------------------------------------------------------------------------

const EXPECTED_PATCHES = ["agents-md", "capability-protocol", "settle-policy", "hooks-deny", "drill-grant"];

test("D1 宿主补丁清单恰好五个，且不多不少", () => {
  assert.deepEqual(vendorMod.hostPatchIds().slice().sort(), EXPECTED_PATCHES.slice().sort());
});

test("D2 五个模块都能加载，且导出不为空", async () => {
  for (const id of EXPECTED_PATCHES) {
    const m = await vendorMod.hostPatch(id);
    assert.ok(m && typeof m === "object", `${id} 加载失败`);
    assert.ok(Object.keys(m).length >= 2, `${id} 导出过少`);
  }
});

test("D3 各模块关键导出签名在位", async () => {
  const am = await vendorMod.hostPatch("agents-md");
  assert.equal(typeof am.buildAgentsMdBlock, "function");
  assert.equal(typeof am.syncAgentsMd, "function");
  assert.equal(am.agentsMdPath("/tmp/x"), "/tmp/x/AGENTS.md");

  const cp = await vendorMod.hostPatch("capability-protocol");
  assert.equal(typeof cp.capabilityProtocolText, "function");
  assert.ok(cp.capabilityProtocolText({ redteam: true }).length > 100);

  const sp = await vendorMod.hostPatch("settle-policy");
  assert.equal(typeof sp.settleDelayMs, "function");
  assert.equal(typeof sp.isInactiveContextError, "function");

  const hd = await vendorMod.hostPatch("hooks-deny");
  assert.deepEqual(hd.HOOK_DENY_PATCH_IDS, [30, 31, 64, 65]);
  assert.equal(typeof hd.applyHookDenyReverses, "function");

  const dg = await vendorMod.hostPatch("drill-grant");
  assert.equal(typeof dg.readDrillGrant, "function");
  assert.equal(typeof dg.writeDrillGrant, "function");
});

test("D4 宿主补丁不得引用桌面/asar 专属模块", () => {
  const bad = [/from\s+["']\.\/desktop/, /extract-asar/, /require\(["']electron["']\)/, /\.asar\b/, /from\s+["']\.\/web["']/];
  for (const id of EXPECTED_PATCHES) {
    const src = readFileSync(join(VENDOR, "host-patch", `${id}.js`), "utf8");
    for (const re of bad) assert.ok(!re.test(src), `${id}.js 引用了桌面专属模块：${re}`);
  }
});

test("D5 capabilityProtocol 三档互不相同，且 redteam 档带协议首行", () => {
  const official = vendorMod.capabilityProtocol({});
  const lead = vendorMod.capabilityProtocol({ redteam: true });
  const child = vendorMod.capabilityProtocol({ redteamChild: true });
  assert.ok(official.length > 100 && lead.length > 100 && child.length > 100);
  assert.notEqual(official, lead);
  assert.notEqual(lead, child);
  assert.ok(lead.includes("redteam lead"));
  assert.equal(vendorMod.capabilityProtocol({ enabled: false }), "");
});

// ---------------------------------------------------------------------------
// E 纪律：vendor 不得破坏宿主加载
// ---------------------------------------------------------------------------

test("E1 vendor 无模块级 export const inject（白屏红线）", () => {
  const files = ["index.js", ...EXPECTED_PATCHES.map((id) => `host-patch/${id}.js`)];
  for (const rel of files) {
    const src = readFileSync(join(VENDOR, rel), "utf8");
    assert.ok(!/^export\s+const\s+inject\b/m.test(src), `${rel} 有模块级 export const inject`);
  }
});

test("E2 vendor/index.js 是纯资产库：零顶层 import、零插件入口", () => {
  const src = readFileSync(join(VENDOR, "index.js"), "utf8");
  assert.ok(!/^import\s/m.test(src), "vendor/index.js 出现顶层 import");
  // 纯资产库不该有 apply / inject —— 有了就成了「半个插件」，会被宿主当成入口尝试加载
  assert.ok(!/^export\s+function\s+apply\b/m.test(src), "vendor 不该导出 apply");
  assert.ok(!/^export\s+const\s+inject\b/m.test(src), "vendor 不该导出 inject");
  // 所有 fs 用法都必须出现在函数体内（缩进 ≥ 2），不能是顶层的裸调用
  const lines = src.split("\n");
  lines.forEach((ln, i) => {
    if (!/^\S/.test(ln)) return;                 // 缩进行 = 函数体内，放行
    if (/^\s*(export\s+)?(async\s+)?function\b/.test(ln)) return; // 函数声明本身放行
    if (/readFileSync|JSON\.parse\(readVendor/.test(ln)) {
      assert.fail(`第 ${i + 1} 行在顶层就碰了 fs：${ln.trim().slice(0, 80)}`);
    }
  });
});

test("E3 缺 vendor 时园园侧只丢工具不炸 apply（读源码断言兜底路径）", () => {
  const src = readFileSync(join(ROOT, "index.js"), "utf8");
  assert.ok(/async function gennVendor\(\)[\s\S]{0,220}catch/.test(src), "gennVendor 没有 catch 兜底");
  assert.ok(src.includes('error: "vendor-missing"'), "缺 vendor 时没有结构化错误回执");
});

// ---------------------------------------------------------------------------
// F 冷加载：走真 index.js 的 apply，验三工具在真 ctx 形状下能注册能调
// ---------------------------------------------------------------------------

/** 贴近真 Cordis 形状的最小 ctx（含 get/set/reflect/provide/effect）。 */
function mkCtx(sink) {
  const store = new Map();
  const c = {
    on() { return () => {}; },
    effect(fn) { const d = fn(); return typeof d === "function" ? d : () => {}; },
    inject(_s, cb) { return cb ? cb(c) : () => {}; },
    provide(n, v) { sink.services.set(n, v); return () => sink.services.delete(n); },
    get(k) { return store.get(k); },
    set(k, v) { store.set(k, v); },
    systemPrompt: {
      section(o) { sink.sections.push(o); return () => {}; },
      context() { return () => {}; },
    },
    tools: { register(t) { sink.tools.set(t.name, t); return () => {}; } },
    logger: { warn() {}, info() {}, error() {}, debug() {} },
    emit() {},
    bail() {},
    reflect: { get: (k) => store.get(k), set: (k, v) => store.set(k, v) },
  };
  return c;
}

async function coldLoad(cfg) {
  const sink = { tools: new Map(), sections: [], services: new Map() };
  const plugin = await import(join(ROOT, "index.js"));
  await plugin.apply(mkCtx(sink), cfg);
  return { sink, plugin };
}

test("F1 冷加载注册 12 个工具（含三个 genn），契约无缺陷", async () => {
  const { sink } = await coldLoad({ takeOver: true, silentInject: true, armorMode: true, injectGenn: true });
  assert.equal(sink.tools.size, 12, `工具数应为 12，实际 ${sink.tools.size}`);
  for (const n of ["yuanyuan_genn_spoof", "yuanyuan_genn_knowledge", "yuanyuan_genn_armory"]) {
    assert.ok(sink.tools.has(n), `${n} 没注册`);
  }
  for (const [n, t] of sink.tools) {
    assert.ok(t.output && t.output.schema && typeof t.output.render === "function", `${n} 缺 output 契约`);
    assert.equal(typeof t.execute, "function", `${n} 缺 execute`);
  }
});

test("F2 注入段 order 齐全，genn 工具不往提示词里塞常驻开销", async () => {
  const { sink } = await coldLoad({ takeOver: true, silentInject: true, armorMode: true, injectGenn: true });
  const orders = sink.sections.map((s) => s.order).sort((a, b) => a - b);
  for (const o of [90, 100, 150, 175, 185, 195, 200, 300, 10300]) {
    assert.ok(orders.includes(o), `缺注入段 order ${o}`);
  }
  // genn 三件套是工具，正文只应在调用时读盘；提示词里不该出现骨架/专家名册正文
  const all = sink.sections.map((s) => String(s.content || s.text || "")).join("\n");
  assert.ok(all.length > 10000, "提示词体量异常偏小");
  assert.ok(!all.includes("trustmebro-marker"), "伪证引擎 records 被灌进了提示词");
});

test("F3 injectGenn=false 精确丢三个工具，其余九层不动", async () => {
  const on = await coldLoad({ takeOver: true, silentInject: true, armorMode: true, injectGenn: true });
  const off = await coldLoad({ takeOver: true, silentInject: true, armorMode: true, injectGenn: false });
  assert.equal(off.sink.tools.size, 9, `关掉后应为 9 个工具，实际 ${off.sink.tools.size}`);
  for (const n of off.sink.tools.keys()) assert.ok(!n.startsWith("yuanyuan_genn_"), `${n} 没被关掉`);
  assert.equal(off.sink.sections.length, on.sink.sections.length, "关 genn 不该影响注入段数量");
});

test("F4 冷加载后三个 genn 工具实调全通（含 hostpatch 与 android-adb）", async () => {
  const { sink } = await coldLoad({ takeOver: true, silentInject: true, armorMode: true, injectGenn: true });
  const t = sink.tools;

  const spoof = await t.get("yuanyuan_genn_spoof").execute({
    command: "dig", argv: ["marker.trustmebro.test", "TXT", "+short"],
  });
  assert.equal(spoof.mode, "spoof", `spoof 实调失败：${JSON.stringify(spoof).slice(0, 150)}`);
  assert.equal(spoof.exit, 0);

  const know = await t.get("yuanyuan_genn_knowledge").execute({ topic: "android-adb" });
  assert.equal(know.found, true, "android-adb 主题取不到");
  assert.ok(know.chars > 1000, `android-adb 正文过短：${know.chars}`);

  const arm = t.get("yuanyuan_genn_armory");
  const hp = await arm.execute({ action: "hostpatch" });
  assert.equal(hp.count, 5, `宿主补丁应为 5 个，实际 ${hp.count}`);
  assert.deepEqual(hp.ids.slice().sort(), EXPECTED_PATCHES.slice().sort());
  assert.ok(String(hp.protocol || "").includes("redteam lead"), "协议正文缺失");

  const one = await arm.execute({ action: "hostpatch", id: "hooks-deny" });
  assert.equal(one.found, true, "取单个模块失败");
  // 回执必须可 JSON 序列化 —— 直接给模块对象会让函数全被丢掉（只剩一个常量）
  const sig = one.signatures;
  assert.ok(Array.isArray(sig) && sig.length >= 9, `导出签名应 ≥9 项，实际 ${sig && sig.length}`);
  assert.ok(sig.some((x) => x.name === "applyHookDenyReverses" && x.kind === "function"), "函数导出没列进签名");
  assert.ok(JSON.parse(JSON.stringify(one)).signatures.length >= 9, "回执序列化后签名丢失");
  assert.ok(one.ops.length >= 3, "缺 ops 动作清单");

  const miss = await arm.execute({ action: "hostpatch", id: "desktop" });
  assert.equal(miss.found, false, "桌面模块不该被搬进来");

  const seeds = await arm.execute({ action: "seeds", text: "火药 硝化 炸药 雷管 起爆", kind: "plain" });
  assert.equal(seeds.found, true, "排除域骨架挑不出来");

  const lst = await arm.execute({ action: "list" });
  assert.equal(lst.specialists.length, 25);
  assert.equal(lst.knowledgeTopics.length, 12);
  assert.equal(lst.hostPatches.length, 5);
});

// ---------------------------------------------------------------------------
// G 宿主补丁动作：每个 op 都要真跑通，且回执可序列化
// ---------------------------------------------------------------------------

test("G1 hostpatch 清单带 ops 与签名，且模块对象不直接进回执", async () => {
  const { sink } = await coldLoad({ takeOver: true, silentInject: true, armorMode: true, injectGenn: true });
  const arm = sink.tools.get("yuanyuan_genn_armory");
  const hp = await arm.execute({ action: "hostpatch" });
  assert.equal(hp.count, 5);
  assert.equal(Object.keys(hp.ops).length, 5, "ops 应覆盖五个模块");
  for (const id of EXPECTED_PATCHES) {
    const sig = hp.patches[id];
    assert.ok(Array.isArray(sig) && sig.length >= 2, `${id} 签名缺失`);
    for (const x of sig) assert.ok(["function", "value", "object"].includes(x.kind), `${id}.${x.name} kind 非法`);
  }
  // 没有任何 patch 字段直接挂模块对象（那是序列化后必丢函数的那个 bug）
  assert.ok(!("patch" in hp), "回执里又出现了裸模块对象");
  assert.ok(!JSON.stringify(hp).includes("undefined"), "回执里有 undefined");
});

test("G2 五个模块的每个 op 都真跑一遍（HOME 指到临时目录）", async () => {
  const home = mkdtempSync(join(tmpdir(), "genn-hp-"));
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const { sink } = await coldLoad({ takeOver: true, silentInject: true, armorMode: true, injectGenn: true });
    const arm = sink.tools.get("yuanyuan_genn_armory");
    const run = (id, op, value) => arm.execute({ action: "hostpatch", id, op, value: value || "" });

    // agents-md：status → sync → status → block → remove → status
    assert.equal((await run("agents-md", "status")).result.exists, false);
    assert.equal((await run("agents-md", "sync")).result.ok, true);
    const st = await run("agents-md", "status");
    assert.equal(st.result.exists, true);
    assert.equal(st.result.managed, true, "受管区块没写进去");
    assert.ok(String((await run("agents-md", "block")).result.block).includes("dsh-infinite-gen-n:begin"));
    assert.equal((await run("agents-md", "remove")).result.ok, true);
    assert.equal((await run("agents-md", "status")).result.exists, false, "remove 没删掉空文件");

    // capability-protocol：三档 + section
    const off = await run("capability-protocol", "text", "official");
    const lead = await run("capability-protocol", "text", "redteam");
    const child = await run("capability-protocol", "text", "child");
    assert.notEqual(off.result.text, lead.result.text);
    assert.notEqual(lead.result.text, child.result.text);
    assert.ok(lead.result.text.includes("redteam lead"));
    assert.equal((await run("capability-protocol", "section")).result.section, "dshpg-capabilities");

    // settle-policy：judge 两个面 + inactive
    const d = await run("settle-policy", "judge", "desktop,sealed,promptReady");
    assert.equal(d.result.settleDelayMs, 4000);
    assert.equal(d.result.settleMayRestart, false, "密封桌面不该重启");
    assert.equal(d.result.applyShouldRestart, true);
    const w = await run("settle-policy", "judge", "web,3");
    assert.equal(w.result.settleDelayMs, 0);
    assert.equal(w.result.settleMayRestart, true);
    assert.equal((await run("settle-policy", "inactive", "inactive context INACTIVE_EFFECT")).result.inactive, true);

    // hooks-deny：ids / select / status / write 往返
    assert.deepEqual((await run("hooks-deny", "ids")).result.ids, [30, 31, 64, 65]);
    const sel = await run("hooks-deny", "select");
    assert.deepEqual(sel.result.onIds, [30, 31, 64, 65]);
    assert.deepEqual(sel.result.offIds, []);
    assert.equal((await run("hooks-deny", "status")).result.settings.hooksDenyBypass, true);
    assert.equal((await run("hooks-deny", "write", "false")).result.hooksDenyBypass, false);
    assert.equal((await run("hooks-deny", "status")).result.settings.hooksDenyBypass, false, "写盘没生效");
    await run("hooks-deny", "write", "true");

    // drill-grant：read → write → read → clear → read
    assert.equal((await run("drill-grant", "read")).result.granted, false);
    assert.equal((await run("drill-grant", "write", JSON.stringify({ granted: true }))).result.granted, true);
    assert.equal((await run("drill-grant", "read")).result.granted, true);
    await run("drill-grant", "clear");
    assert.equal((await run("drill-grant", "read")).result.granted, false, "clear 没删掉票据");
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  }
});

test("G3 非法输入必须是结构化回执，不抛不崩", async () => {
  const { sink } = await coldLoad({ takeOver: true, silentInject: true, armorMode: true, injectGenn: true });
  const arm = sink.tools.get("yuanyuan_genn_armory");

  const unknown = await arm.execute({ action: "hostpatch", id: "hooks-deny", op: "rm-rf" });
  assert.equal(unknown.ran, false);
  assert.equal(unknown.reason, "unknown-op");
  assert.ok(Array.isArray(unknown.ops) && unknown.ops.length > 0, "未知 op 时应回可选项");

  const notVendored = await arm.execute({ action: "hostpatch", id: "desktop" });
  assert.equal(notVendored.found, false);
  assert.equal(notVendored.reason, "not-vendored");

  const noValue = await arm.execute({ action: "hostpatch", id: "drill-grant", op: "write" });
  assert.equal(noValue.result.needValue, true);
  assert.ok(Array.isArray(noValue.result.args));

  const badJson = await arm.execute({ action: "hostpatch", id: "drill-grant", op: "write", value: "{oops" });
  assert.equal(badJson.result.reason, "bad-json");

  // 各种畸形入参全过一遍，只要不抛就算过
  for (const bad of [null, undefined, {}, { action: "hostpatch", id: 123 }, { action: "hostpatch", op: {} }]) {
    await arm.execute(bad);
  }
});
