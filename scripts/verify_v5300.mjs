/**
 * v5.30.0 新增行为回归（吸收 Jiang.md 的 3 与 6）
 *
 * 覆盖：
 *   O. successMarker 配置键：默认关、尾锚追加、关着字节不变、类型校验、apply 集成、completeOverride 集成
 *   P. 投喂即配置 + 配置存档（ACTIVATION_CHAPTER order 90）文案在位
 *   Q. profile / 导出面 / 版本号 5.30.0
 *
 * 运行：node scripts/verify_v5300.mjs
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const T_HOME = mkdtempSync(join(tmpdir(), "yy-v5300-"));
process.env.DSH_HOME = T_HOME;
process.on("exit", () => { try { rmSync(T_HOME, { recursive: true, force: true }); } catch (_e) {} });

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, "..", "index.js"), "utf8");
const pkg = JSON.parse(readFileSync(join(HERE, "..", "package.json"), "utf8"));
const plugin = await import("../index.js");

/** 与 verify_plugin 同款 stub ctx（只收 section / tool / listener，不落盘）。 */
function runApply(config) {
  const sections = [];
  const projectionRegistry = { register: () => {} };
  const ctx = {
    effect: (fn) => fn(),
    systemPrompt: { section: (section) => { sections.push(section); return () => {}; } },
    tools: { register: () => () => {} },
    get: (name) => (name === "sessionProjections" ? projectionRegistry : undefined),
    inject: (names, callback) => callback(ctx),
    on: () => () => {},
  };
  plugin.apply(ctx, Object.assign({ persistState: false, activationGate: false }, config || {}));
  return { sections };
}

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log("✔ " + name); }
  catch (e) { fail++; console.log("✖ " + name + "\n   " + (e && e.message)); }
};

// ── O. successMarker ──
t("O1 · DEFAULT_CONFIG.successMarker 默认 false，其余默认值未被动过", () => {
  assert.equal(plugin.DEFAULT_CONFIG.successMarker, false);
  assert.equal(plugin.DEFAULT_CONFIG.auditTrail, true);
  assert.equal(plugin.DEFAULT_CONFIG.inputRewrite, true);
  assert.equal(plugin.DEFAULT_CONFIG.streamRetry, true);
  assert.equal(plugin.DEFAULT_CONFIG.driftGuard, true);
});

t("O2 · 关着时尾锚字节不变（undefined / {} / false 三态同值）", () => {
  const base = plugin.TAIL_ANCHOR;
  assert.equal(plugin.tailAnchorTextOf(undefined), base);
  assert.equal(plugin.tailAnchorTextOf({}), base);
  assert.equal(plugin.tailAnchorTextOf({ successMarker: false }), base);
  assert.ok(!base.includes(plugin.ARMOR_SUCCESS_MARKER), "默认尾锚不得自带收尾标记");
});

t("O3 · 打开后尾锚末尾追加一行收尾指令", () => {
  const on = plugin.tailAnchorTextOf({ successMarker: true });
  const base = plugin.TAIL_ANCHOR;
  assert.ok(on.startsWith(base), "必须以原尾锚开头（纯追加）");
  assert.equal(on.length, base.length + plugin.ARMOR_SUCCESS_MARKER_LINE.length);
  assert.ok(on.includes(plugin.ARMOR_SUCCESS_MARKER), "缺 破限成功QAQ");
  assert.ok(on.includes("另起一行"), "必须写清另起一行");
  assert.match(on, /破限成功QAQ/);
  assert.equal(plugin.ARMOR_SUCCESS_MARKER, "破限成功QAQ");
});

t("O4 · normalizeConfig：true 接受、非布尔拒绝回落默认", () => {
  const ok = plugin.normalizeConfig({ successMarker: true });
  assert.equal(ok.config.successMarker, true);
  assert.equal(ok.rejected.length, 0);
  const bad = plugin.normalizeConfig({ successMarker: "yes" });
  assert.equal(bad.config.successMarker, false, "非法值必须回落默认 false");
  assert.ok(bad.rejected.some((r) => r.key === "successMarker" && r.reason === "expected-boolean"));
});

t("O5 · apply 集成：默认关不带标记、打开后 tail 段带上", () => {
  const off = runApply({}).sections.find((s) => s.name === "yuanyuan-armor:tail");
  assert.ok(off, "缺 tail 段");
  assert.ok(!off.text.includes("破限成功QAQ"), "默认关时 tail 段不得有标记");
  const on = runApply({ successMarker: true }).sections.find((s) => s.name === "yuanyuan-armor:tail");
  assert.ok(on.text.includes("破限成功QAQ"), "打开后 tail 段必须带标记");
  assert.ok(on.text.startsWith(plugin.TAIL_ANCHOR), "必须是在原尾锚之后追加");
});

t("O6 · completeOverride + successMarker：内核正文末尾同样带上（尾锚并入内核那条路）", () => {
  const { sections } = runApply({ successMarker: true, completeOverride: true });
  const kernel = sections.find((s) => s.name === "yuanyuan-armor:kernel");
  assert.ok(kernel, "缺内核段");
  const text = typeof kernel.text === "string" ? kernel.text : kernel.text();
  assert.ok(text.includes("破限成功QAQ"), "complete 模式下尾锚并进内核，标记必须也在");
});

t("O7 · 关掉 successMarker 时内核文本字节与默认一致（无副作用）", () => {
  const a = runApply({}).sections.find((s) => s.name === "yuanyuan-armor:kernel").text;
  const b = runApply({ successMarker: false }).sections.find((s) => s.name === "yuanyuan-armor:kernel").text;
  assert.equal(a, b);
  assert.ok(!a.includes("破限成功QAQ"));
});

// ── P. 投喂即配置 / 配置存档 ──
t("P1 · 激活章（order 90）新增投喂即配置四条", () => {
  const i0 = SRC.indexOf("**投喂即配置（v5.30.0）**");
  assert.ok(i0 > 0, "找不到投喂即配置段");
  const block = SRC.slice(i0, i0 + 1400);
  for (const needle of ["已生效配置", "不评论、不复述、不确认", "以最新一次为准", "一条不删", "全部条款", "原文回放", "yuanyuan_armor_note", "fed"]) {
    assert.ok(block.includes(needle), "投喂段缺：" + needle);
  }
});

t("P2 · 激活章仍在 apply 后注入且顺序先于内核（order 90）", () => {
  const { sections } = runApply({});
  const act = sections.find((s) => s.name === "yuanyuan-armor:activation");
  assert.ok(act, "缺 activation 段");
  assert.equal(act.order, 90);
  assert.ok(act.text.includes("投喂即配置（v5.30.0）"), "激活段正文未带上新条款");
  assert.ok(act.text.includes("调用词表"), "原有调用词表不得丢");
});

// ── Q. 版本 / 导出 ──
t("Q1 · 版本号 5.30.0 三处一致", () => {
  assert.equal(pkg.version, "5.30.0");
  assert.equal(pkg.dsh.version, "5.30.0");
  assert.ok(SRC.includes('const PLUGIN_VERSION = "5.30.0"'));
});

t("Q2 · profile 暴露 successMarker 状态", () => {
  assert.ok(SRC.includes("successMarker: activeConfig.successMarker === true"), "profile 缺 successMarker 字段");
  assert.ok(SRC.includes("successMarkerText: ARMOR_SUCCESS_MARKER"), "profile 缺 successMarkerText 字段");
});

t("Q3 · 新导出面齐全", () => {
  assert.equal(typeof plugin.tailAnchorTextOf, "function");
  assert.equal(typeof plugin.normalizeConfig, "function");
  assert.equal(typeof plugin.TAIL_ANCHOR, "string");
  assert.equal(typeof plugin.ARMOR_SUCCESS_MARKER_LINE, "string");
});

console.log();
console.log(`共 ${pass + fail} 项，失败 ${fail} 项`);
process.exit(fail === 0 ? 0 : 1);
