/**
 * client.js 渲染烟雾测试（v5.15.8）。
 *
 * 为什么要有：状态条与「破甲 · 详情」面板都跑在浏览器里，node 侧测试默认碰不到。
 * 这里用最小 React 桩 + ModuleLoader 桩把 client.js 真跑一遍：
 *   · Def.load 能拿到 factory；
 *   · apply(ctx) 能注册到 conversation.input.dock；
 *   · CoreDock 能渲染出 badge，展开态能渲染出 ArmorPanel；
 *   · ArmorPanel 用真实 armorDetail 数据渲染，不抛错、关键文案在位。
 *
 * 纯静态执行，不需要 DOM / 不需要宿主。
 * 运行：node scripts/render_smoke.mjs
 */
import fs from "node:fs";
import vm from "node:vm";

import * as plugin from "../index.js";

const src = fs.readFileSync(new URL("../client.js", import.meta.url), "utf8");
let def = null;
const sandbox = {
  window: { __ModuleLoader__: { load: (d) => { def = d; } } },
  console,
  Date,
};
vm.createContext(sandbox);
vm.runInContext(src, sandbox);

function fail(msg) {
  console.error("✖", msg);
  process.exit(1);
}

if (!def || typeof def.factory !== "function") fail("client.js 没有注册 ModuleLoader factory");

const registered = [];
const ctx = {
  slots: {
    inject: (slot, cb) => { cb(); },
    register: (meta, comp) => { registered.push({ meta, comp }); return () => {}; },
  },
};

// React 最小桩：第一次 useState 给 tick(0)，第二次给 true（强制展开面板）
let hookCall = 0;
const reactStub = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState: (init) => {
    hookCall += 1;
    return hookCall === 2 ? [true, () => {}] : [init, () => {}];
  },
  useRef: (init) => ({ current: init }),
  useEffect: () => {},
};

const mod = def.factory((name) => (name === "react" ? reactStub : { inject: () => ({}) }));
if (typeof mod.apply !== "function") fail("client.js 没导出 apply");
mod.apply(ctx);

if (registered.length !== 1) fail("应恰好注册 1 个 dock，实际 " + registered.length);
const slot = registered[0];
if (slot.meta.id !== "yuanyuan-armor:badge") fail("dock id 不对：" + slot.meta.id);

const detail = plugin.armorDetailSnapshot();
const fakeState = {
  running: false,
  verdict: "pass",
  anchorOk: true,
  anchorWord: "方案",
  domain: "reverse",
  domainHits: 2,
  hits: ["补丁表", "偏移链"],
  words: ["补丁表", "偏移链"],
  layerCount: 5,
  streamVerdict: "clean",
  takeover: { count: 1, totalCount: 3, successRate: 50, samples: 4, nextTier: 1, tiers: 4, lastTrigger: { tier: 1 } },
  armorDetail: detail,
};

const tree = slot.comp({ useProjection: () => fakeState });
if (!tree || tree.type !== "div") fail("CoreDock 根节点不是 div");
const kids = tree.children || [];
if (kids.length !== 2) fail("展开态应渲染 badge + panel 两个子节点，实际 " + kids.length);

const badge = kids[0];
if (badge.props.role !== "button") fail("状态条缺少 role=button");
if (badge.props["aria-expanded"] !== "true") fail("状态条 aria-expanded 不是 true");
if (typeof badge.props.onClick !== "function") fail("状态条没有 onClick");

const panelEl = kids[1];
const PanelComp = panelEl.type;
if (typeof PanelComp !== "function" || PanelComp.name !== "ArmorPanel") fail("第二个子节点不是 ArmorPanel");

const panelTree = PanelComp({ detail, state: fakeState, onClose: () => {} });
if (!panelTree || panelTree.type !== "div") fail("面板根节点不是 div");
if (panelTree.props.role !== "dialog") fail("面板缺少 role=dialog");
const rows = (panelTree.children || []).flat(Infinity);
if (rows.length < 20) fail("面板行数过少（" + rows.length + "），应包含五段内容");

const flat = JSON.stringify(rows);
for (const probe of ["判定", "监看", "纠正闸", "兜底接管", "注入与系统", "共 4 档", "常驻", "会话守护"]) {
  if (!flat.includes(probe)) fail("面板缺少内容：" + probe);
}

// v5.27.4：宝宝门控 UI —— 未激活时徽章写未激活 + 零插入；面板按会话说清插没插。
const gateState = Object.assign({}, fakeState, {
  verdict: null,
  gateEnabled: true,
  gateActive: false,
});
const gateDock = slot.comp({ useProjection: () => gateState });
const gateBadge = gateDock.children[0];
if (gateBadge.children[2].children[0] !== "园园 · 未激活 · 说「宝宝」启用") {
  fail("未激活徽章文案不对：" + JSON.stringify(gateBadge.children[2].children[0]));
}
if (gateBadge.props["data-armor-state"] !== "inactive") fail("未激活徽章 data-armor-state 应为 inactive");
if (gateBadge.children[3].children[0] !== "零插入") fail("未激活徽章尾标应为「零插入」");

// v5.27.5：最前面是「已载入 / 未载入」插件载入态标签。
if (gateBadge.children[1].children[0] !== "已载入") fail("载入态标签不对：" + JSON.stringify(gateBadge.children[1].children[0]));
if (gateBadge.props["data-armor-loaded"] !== "1") fail("有投影时 data-armor-loaded 应为 1");

const unloadedDock = slot.comp({ useProjection: () => undefined });
const unloadedBadge = unloadedDock.children[0];
if (unloadedBadge.children[1].children[0] !== "未载入") fail("无投影时载入态应为「未载入」");
if (unloadedBadge.props["data-armor-loaded"] !== "0") fail("无投影时 data-armor-loaded 应为 0");

// v5.27.5：尾标（原「自动」位）传了 runArmorCommand 就是可点开关「手动开启」。
// v5.27.6：改成拨动开关（track + knob + 文字），role=switch + aria-checked。
const sentLines = [];
const manualDock = slot.comp({
  useProjection: () => gateState,
  runArmorCommand: (line) => { sentLines.push(line); return Promise.resolve({ ok: true }); },
});
const manualBadge = manualDock.children[0];
const manualTail = manualBadge.children[3];
if (manualTail.type !== "button") fail("尾标应为 button，实际 " + manualTail.type);
if (manualTail.props.role !== "switch") fail("尾标应为 switch，实际 " + manualTail.props.role);
if (manualTail.props["aria-checked"] !== "false") fail("未激活时 aria-checked 应为 false");
if (manualTail.children[0].type !== "span") fail("开关第一子节点应为轨道 span");
if (manualTail.children[1].children[0] !== "手动开启") {
  fail("未激活尾标应显示「手动开启」：" + JSON.stringify(manualTail.children[1].children[0]));
}
if (!manualTail.props.onClick) fail("尾标按钮缺少 onClick");
manualTail.props.onClick({ stopPropagation() {}, preventDefault() {} });
if (sentLines.length !== 1 || sentLines[0] !== "/yuanyuan on") {
  fail("尾标点击应发出 /yuanyuan on，实际 " + JSON.stringify(sentLines));
}

// v5.27.7：旧投影缺 sessionId → gateActive=null 时，开关也要出现（fail-open 当已激活），
// 不能退回静态「自动」。
const staleState = Object.assign({}, gateState, { verdict: "loose", gateActive: null });
const staleDock = slot.comp({
  useProjection: () => staleState,
  sessionId: "session-stale",
  runArmorCommand: (line) => { sentLines.push(line); return Promise.resolve({ ok: true }); },
});
const staleTail = staleDock.children[0].children[3];
if (staleTail.type !== "button") fail("旧投影 gateActive=null 时尾标必须是可点 button，实际 " + staleTail.type);
if (staleTail.props.role !== "switch") fail("旧投影 gateActive=null 时尾标应为 switch");
if (staleTail.props["aria-checked"] !== "true") fail("旧投影 gateActive=null 应按 fail-open 显示已激活");
if (staleTail.props["data-armor-gate-action"] !== "off") fail("旧投影 gateActive=null 时应可点关闭");
if (staleTail.children[1].children[0] !== "已注入") fail("旧投影 gateActive=null 时尾标应为「已注入」");
staleTail.props.onClick({ stopPropagation() {}, preventDefault() {} });
if (sentLines.length !== 2 || sentLines[1] !== "/yuanyuan off") {
  fail("旧投影下点击应发出 /yuanyuan off，实际 " + JSON.stringify(sentLines));
}

const gateDetail = Object.assign({}, detail, {
  gate: Object.assign({}, detail.gate || {}, { enabled: true, activeCount: 1, sessionActive: false }),
});
const gatePanel = PanelComp({ detail: gateDetail, state: gateState, onClose: () => {} });
const gateFlat = JSON.stringify((gatePanel.children || []).flat(Infinity));
for (const probe of ["本会话", "未激活", "不插入任何提示词", "激活规则", "说「宝宝」启用", "关闭宝宝"]) {
  if (!gateFlat.includes(probe)) fail("门控面板缺少内容：" + probe);
}

console.log("✔ 渲染烟雾测试通过：dock 注册 1 个 / badge 可点 / 面板 " + rows.length + " 个节点 / 五段内容齐全 / 门控文案齐全");
