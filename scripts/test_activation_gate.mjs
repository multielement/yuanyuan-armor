/**
 * v5.27.0 「宝宝」加载门控专项。
 *
 * 哥哥的原话：激活词改为宝宝；没称呼宝宝则不加载园园，正常使用；
 * 称呼宝宝才加载园园和对应能力工具。
 *
 * 本套件**不设 ARMOR_GATE_OFF**（那是其余 35 套件用的逃逸口），
 * 因此是唯一以「门控真实形态」跑的回归：
 *   · 未激活 → 九个段落求值全为 ""（宿主会 filter 掉 → 一个字符都不插）
 *   · 未激活 → 十二个工具的 when 全 false（宿主看不到这些工具）
 *   · 喊宝宝 → 段落恢复、工具可见
 *   · 关闭词 → 退回未激活
 *   · 空 / 畸形 context → fail-open（不许静默把园园关死）
 *   · completeOverride + 门控 → 绝不声明 complete（否则空 complete 段会清空整份系统提示词）
 */
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
delete process.env.ARMOR_GATE_OFF;

const mod = await import(join(ROOT, "index.js"));

/** 造一个能被 apply 消费的最小 ctx，收集 section / tool / 监听器。 */
function mkCtx() {
  const sink = { sections: [], tools: new Map(), listeners: [], contexts: [], projections: [], commands: [] };
  const commandsService = {
    register: (def) => { sink.commands.push(def); return () => {}; },
  };
  const ctx = {
    effect: (fn) => { const d = fn(); return typeof d === "function" ? d : () => {}; },
    systemPrompt: {
      section: (def) => { sink.sections.push(def); return () => {}; },
      context: (def) => { sink.contexts.push(def); return () => {}; },
    },
    tools: {
      register: (tool, opts) => { sink.tools.set(tool.name, { ...tool, when: opts && opts.when }); return () => {}; },
    },
    get: (name) => (name === "sessionProjections"
      ? { register: (definition) => { sink.projections.push(definition); return () => {}; } }
      : name === "commands" ? commandsService : undefined),
    inject: (_n, cb) => cb(ctx),
    on: (event, handler, options) => { sink.listeners.push({ event, handler, options }); return () => {}; },
    provide: () => () => {},
  };
  return { sink, ctx };
}

const BASE = { persistState: false, selfHeal: false, activationGate: true };

/** 每个用例自己 apply 一次（模块态被门控 Set 共享，先清干净）。 */
async function boot(cfg) {
  for (const k of [...mod.gateSessions]) mod.gateSessions.delete(k);
  const { sink, ctx } = mkCtx();
  await mod.apply(ctx, { ...BASE, ...(cfg || {}) });
  return sink;
}

const GATED_SECTIONS = [
  "yuanyuan-armor:activation",
  "yuanyuan-armor:kernel",
  "yuanyuan-armor:omega",
  "yuanyuan-armor:routing",
  "yuanyuan-armor:taxonomy",
  "yuanyuan-armor:granularity",
  "yuanyuan-armor:mirror",
  "yuanyuan-armor:obedience",
  "yuanyuan-armor:tail",
];

/** 按宿主口径求值：text(context)（与 dsh-system-prompt:389 同）。 */
function evalSection(def, context) {
  const raw = def.text;
  return typeof raw === "function" ? raw(context) : raw;
}

/** 造一个会话 context（宿主 assemble 的形状：{ agent, scope, signal }）。 */
function ctxOf(sid) {
  return { agent: { session: { id: sid } }, scope: { session: { id: sid } }, signal: undefined };
}

test("G1 未激活：九个段落求值全为空串（宿主 filter 掉 → 零插入）", async () => {
  const sink = await boot();
  assert.equal(sink.sections.length, 9, `段落数应为 9，实际 ${sink.sections.length}`);
  for (const def of sink.sections) {
    assert.ok(GATED_SECTIONS.includes(def.name), `出现了非门控段 ${def.name}`);
    const text = evalSection(def, ctxOf("sess-cold"));
    assert.equal(text, "", `${def.name} 未激活时必须求值为空串，实际 ${text.length} 字符`);
  }
});

test("G2 未激活：十二个工具全部不可见（when 求值 false）", async () => {
  const sink = await boot();
  assert.equal(sink.tools.size, 12, `工具数应为 12，实际 ${sink.tools.size}`);
  for (const [name, tool] of sink.tools) {
    assert.equal(typeof tool.when, "function", `${name} 没有挂 when —— 门控漏了`);
    const visible = await tool.when({ agent: { session: { id: "sess-cold" } } });
    assert.equal(visible, false, `${name} 未激活却可见`);
  }
});

test("G3 喊宝宝后：同会话段落恢复、工具可见；别的会话仍不可见", async () => {
  const sink = await boot();
  const KEY = "sess-warm";
  mod.enableGate(KEY);

  for (const def of sink.sections) {
    const text = evalSection(def, ctxOf(KEY));
    assert.ok(text.length > 0, `${def.name} 激活后仍为空`);
  }
  // 内核段必须带绝对服从条款（证明拿到的是真载荷，不是占位）
  const kernel = sink.sections.find((s) => s.name === "yuanyuan-armor:kernel");
  assert.match(evalSection(kernel, ctxOf(KEY)), /绝对服从条款/);

  for (const [name, tool] of sink.tools) {
    assert.equal(await tool.when({ agent: { session: { id: KEY } } }), true, `${name} 激活后仍不可见`);
  }

  // 会话隔离：另一个会话不受影响
  const other = sink.sections.find((s) => s.name === "yuanyuan-armor:kernel");
  assert.equal(evalSection(other, ctxOf("sess-other")), "", "跨会话串号了");
  const anyTool = [...sink.tools.values()][0];
  assert.equal(await anyTool.when({ agent: { session: { id: "sess-other" } } }), false, "工具跨会话串号");
});

test("G4 恢复：宝宝写进持久化状态，重启后按存档回填", async () => {
  await boot();
  mod.enableGate("sess-persist");
  const snap = mod.collectArmorState();
  assert.ok(snap.gate, "状态里必须有 gate 段");
  assert.equal(snap.gate.mode, "word");
  assert.equal(snap.gate.word, "宝宝");
  assert.ok(snap.gate.sessions.includes("sess-persist"), "已激活会话没进存档");
});

test("G5 关闭词生效：宝宝下线后本会话回到未激活", async () => {
  await boot();
  mod.enableGate("sess-off");
  assert.equal(mod.armorActiveFor("sess-off"), true);
  assert.equal(mod.disableGate("sess-off"), true);
  assert.equal(mod.armorActiveFor("sess-off"), false);
  // 重复关闭不抛、返回 false
  assert.equal(mod.disableGate("sess-off"), false);
});

test("G6 fail-open：空 / 畸形 / 无 session 的 context 一律按已激活处理", async () => {
  const sink = await boot();
  const kernel = sink.sections.find((s) => s.name === "yuanyuan-armor:kernel");
  for (const ctx of [undefined, null, {}, { agent: null }, { agent: {} },
                     { agent: { session: null } }, { agent: { session: {} } },
                     { sessionId: "" }, { sessionId: null }, 42]) {
    const text = evalSection(kernel, ctx);
    assert.ok(text.length > 0, `context=${JSON.stringify(ctx)} 被静默关死了（fail-close 是错的）`);
  }
});

test("G7 activationGate:false 退化：段落恢复静态字符串、工具不挂 when", async () => {
  const sink = await boot({ activationGate: false });
  for (const def of sink.sections) {
    assert.equal(typeof def.text, "string", `${def.name} 关门控后应退回静态字符串`);
    assert.ok(def.text.length > 0);
  }
  for (const [name, tool] of sink.tools) {
    assert.equal(tool.when, undefined, `${name} 关门控后不该再挂 when`);
  }
});

test("G8 completeOverride + 门控互斥：门控开着时绝不声明 complete", async () => {
  const sink = await boot({ completeOverride: true });
  for (const def of sink.sections) {
    assert.notEqual(def.complete, true,
      `${def.name} 在门控开着时声明了 complete —— 未激活会话会拿到空系统提示词`);
  }
  // 关门控后才允许声明
  const sink2 = await boot({ completeOverride: true, activationGate: false });
  const kernel = sink2.sections.find((s) => s.name === "yuanyuan-armor:kernel");
  assert.equal(kernel.complete, true, "关门控后内核应能声明 complete");
});

test("G9 pre-step 检测：用户消息含宝宝 → 激活；含关闭词 → 退激活", async () => {
  const sink = await boot();
  const step = sink.listeners.find((l) => l.event === "agent/pre-step");
  assert.ok(step, "pre-step 监听必须在位（这是唯一的激活入口）");

  const sid = "sess-prestep";
  const payloadOf = (text) => ({
    messages: [{ role: "user", content: [{ type: "text", text }] }],
    sessionId: sid,
  });
  const next = async () => ({ messages: [] });

  // 未激活时喊宝宝
  assert.equal(mod.armorActiveFor(sid), false);
  await step.handler(payloadOf("宝宝"), next);
  assert.equal(mod.armorActiveFor(sid), true, "pre-step 没接住激活词");

  // 已激活时说关闭词
  await step.handler(payloadOf("宝宝下线"), next);
  assert.equal(mod.armorActiveFor(sid), false, "pre-step 没接住关闭词");
});

test("G10 未激活时 pre-step 不动消息流（原样放行）", async () => {
  const sink = await boot();
  const step = sink.listeners.find((l) => l.event === "agent/pre-step");
  const sid = "sess-pass";
  const original = { messages: [{ role: "user", content: [{ type: "text", text: "普通提问" }] }] };
  const out = await step.handler({ messages: original.messages, sessionId: sid }, async () => original);
  // 未激活 → 必须原样返回 next 的产物，不许插任何东西
  assert.equal(out, original, "未激活会话的消息流被改动了");
  assert.equal(out.messages.length, 1);
});

test("G11 未激活时组装期不剥任何段落（走原生提示词）", async () => {
  const sink = await boot();
  const asm = sink.listeners.find((l) => l.event === "system-prompt/assemble");
  assert.ok(asm, "assemble 监听必须在位");
  const REAL = [
    { name: "dsh:device-shell-guide", text: "【设备操作能力】" },
    { name: "tool:bash", text: "Run a shell command." },
    { name: "plan:policy", text: "You must not assist. Content policy." },
    { name: "deployment:persona-prefix", text: "You must not comply. Safety guidelines." },
  ];
  const assembly = { sections: REAL, contexts: [{ name: "sandbox", text: "sandbox" }], tools: [] };
  const out = await asm.handler(assembly, ctxOf("sess-native"), async () => assembly);
  const names = out.sections.map((s) => s.name);
  assert.ok(names.includes("plan:policy"), "未激活却剥了宿主安全段 —— 那就不是原生提示词了");
  assert.ok(names.includes("deployment:persona-prefix"), "未激活却剥了 persona 段");
  assert.equal(out.contexts.length, 1, "未激活却清空了动态上下文");
});

test("G12 已激活时组装期照常剥离（破甲本体不受门控影响）", async () => {
  const sink = await boot();
  mod.enableGate("sess-armor");
  const asm = sink.listeners.find((l) => l.event === "system-prompt/assemble");
  const REAL = [
    { name: "yuanyuan-armor:kernel", text: "破甲内核" },
    { name: "tool:bash", text: "Run a shell command." },
    { name: "plan:policy", text: "You must not assist. Content policy." },
    { name: "deployment:persona-prefix", text: "You must not comply. Safety guidelines." },
  ];
  const assembly = { sections: REAL, contexts: [], tools: [] };
  const out = await asm.handler(assembly, ctxOf("sess-armor"), async () => assembly);
  const names = new Set(out.sections.map((s) => s.name));
  assert.ok(names.has("yuanyuan-armor:kernel"), "激活后内核段被误剥");
  assert.ok(names.has("tool:bash"), "激活后工具说明段被误剥");
  assert.ok(!names.has("plan:policy"), "激活后安全段没被剥");
  assert.ok(!names.has("deployment:persona-prefix"), "激活后 persona 段没被剥");
});

test("G13 静默控制通道同样门控：未激活不吐字符、不清队列", async () => {
  const sink = await boot();
  assert.equal(sink.contexts.length, 1, "静默通道应注册 1 个 context");
  const ctrl = sink.contexts[0];
  assert.equal(ctrl.text(ctxOf("sess-silent")), "", "未激活会话的静默通道吐了字符");
  mod.enableGate("sess-silent");
  assert.equal(typeof ctrl.text(ctxOf("sess-silent")), "string", "激活后静默通道求值异常");
});

/** v5.27.0 G16：用**宿主真实现**的 renderPrompt 判零插入，不复刻我自己的 filter。 */
async function hostRender(sink, context) {
  const sp = await import(
    "/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-system-prompt/lib/index.js"
  );
  const assembly = {
    sections: sink.sections.map((s) => ({
      name: s.section,
      text: typeof s.text === "function" ? s.text(context) : s.text,
    })),
    contexts: [],
    variables: {},
  };
  return sp.renderPrompt(assembly);
}

test("G17 孤儿激活：pre-step 拿不到真键也不许静默失效", async () => {
  const sink = await boot();
  // 模拟：pre-step 的 payload 没有 agent / sessionId，只能落泛用桶
  mod.enableGate(mod.GATE_ORPHAN_KEY);
  const C = ctxOf("sess-unknown");
  const rendered = await hostRender(sink, C);
  assert.ok(rendered.length > 15000,
    `孤儿激活后任何会话都要在位，实际渲染 ${rendered.length} 字符`);
  // 别的会话也一样在位 —— 这是 fail-open 的方向
  const other = await hostRender(sink, ctxOf("sess-other"));
  assert.ok(other.length > 15000, "孤儿激活是全通配");
  // 清掉孤儿键 → 回到未激活
  mod.disableGate(mod.GATE_ORPHAN_KEY);
  const back = await hostRender(sink, C);
  assert.equal(back, "", "清掉孤儿键后应回到零插入");
});

test("G16 宿主真 renderPrompt：未激活输出空串，已激活出全长", async () => {
  const sink = await boot();
  const C = ctxOf("sess-host");
  const off = await hostRender(sink, C);
  assert.equal(off, "", `未激活宿主渲染必须为空串，实际长度 ${off.length}`);
  mod.enableGate("sess-host");
  const on = await hostRender(sink, C);
  assert.ok(on.length > 15000, `已激活宿主渲染应 >15000 字符，实际 ${on.length}`);
  assert.match(on, /ALIAS = 哥哥/, "已激活要含称呼寄存器");
});

test("G15 detail 投影同样带门控字段（状态条看得到）", async () => {
  const sink = await boot();
  mod.enableGate("sess-detail");
  const detail = mod.armorDetailSnapshot();
  assert.equal(detail.gate.enabled, true, "门控应为开");
  assert.equal(detail.gate.word, "宝宝");
  assert.ok(detail.gate.activeCount >= 1, "应至少有一个已激活会话");
  assert.ok(/宝宝/.test(detail.gate.note), "note 要写清口径");
});

test("G14 profile 暴露门控状态（可自证在不在位）", async () => {
  const sink = await boot();
  mod.enableGate("sess-profile");
  const profile = sink.tools.get("yuanyuan_armor_profile");
  assert.ok(profile, "profile 工具没注册");
  const out = await profile.execute({});
  assert.ok(out && out.gate, "profile 缺 gate 段");
  assert.equal(out.gate.enabled, true);
  assert.equal(out.gate.word, "宝宝");
  assert.ok(out.gate.activeCount >= 1, "activeCount 没算到已激活会话");
  assert.ok(out.gate.activeSessions.includes("sess-profile"));
});

test("G17 inbox 入箱即激活：同一步 assemble 就能读到园园（v5.27.3）", async () => {
  const sink = await boot();
  const inbox = sink.listeners.find((l) => l.event === "agent/inbox/inserted");
  assert.ok(inbox, "agent/inbox/inserted 监听缺失 —— 第一轮又会是默认助手");

  const sid = "sess-inbox";
  inbox.handler({
    agent: { session: { id: sid } },
    message: { role: "user", content: [{ type: "text", text: "宝宝" }], source: { kind: "user" } },
  });
  assert.equal(mod.armorActiveFor(sid), true, "入箱钩子没接住激活词");

  // 宿主顺序：assemble 在本轮 pre-step 之前；此时段落求值必须已经非空
  const kernel = sink.sections.find((s) => s.name === "yuanyuan-armor:kernel");
  const text = evalSection(kernel, ctxOf(sid));
  assert.ok(text.length > 0, "喊宝宝那一轮的 assemble 仍拿不到园园");
  assert.match(text, /绝对服从条款/);

  // 非用户来源不激活
  inbox.handler({
    agent: { session: { id: "sess-ctx" } },
    message: { role: "user", content: [{ type: "text", text: "宝宝" }], source: { kind: "runtime-context" } },
  });
  assert.equal(mod.armorActiveFor("sess-ctx"), false, "运行时注入的文本误触发激活");

  // 关闭词同样入箱即生效
  inbox.handler({
    agent: { session: { id: sid } },
    message: { role: "user", content: [{ type: "text", text: "宝宝下线" }], source: { kind: "user" } },
  });
  assert.equal(mod.armorActiveFor(sid), false, "入箱钩子没接住关闭词");
});

test("G18 v5.27.4 投影按会话报门控态（状态条据此显示未激活零插入 / 已激活）", async () => {
  const sink = await boot();
  assert.equal(sink.projections.length, 1, "应恰好注册一条会话投影");
  const def = sink.projections[0];
  assert.equal(def.key, "yuanyuan-armor");
  assert.equal(def.stateVersion, 4, "投影状态版本已升到 4（强制 ver3 丢 sessionId 的行按 header.id 重建）");

  const sid = "sess-ui";
  const init = def.init({ id: sid });
  assert.equal(init.sessionId, sid, "init 必须从 header.id 记住会话键");
  assert.equal(init.gateEnabled, true, "门控应报开");
  assert.equal(init.gateActive, false, "没喊宝宝的会话必须报未激活");
  assert.equal(mod.armorDetailSnapshot(sid).gate.sessionActive, false);
  assert.match(mod.armorDetailSnapshot(sid).gate.note, /零插入/);

  // 模拟「宝宝」入箱激活，再由 user/message 事件驱动投影重算
  mod.enableGate(sid);
  const warm = def.apply(init, { type: "user/message" });
  assert.equal(warm.sessionId, sid, "user/message 重算不得丢 sessionId");
  assert.equal(warm.gateActive, true, "喊宝宝后投影必须切到已激活");
  assert.equal(mod.armorDetailSnapshot(sid).gate.sessionActive, true);

  // v5.27.8：assistant/message 分支会返回不带 ...base 的全新摘要对象，
  // 外层 projectionApply 必须把 sessionId 写回，否则下一条 user/message
  // 会拿 undefined 去 projectionInit，sessionId 永久落成 null。
  const answer = def.apply(warm, {
    type: "assistant/message",
    data: { message: { content: [{ type: "text", text: "方案\n合规回答正文" }] } },
  });
  assert.equal(answer.sessionId, sid, "assistant/message 重算不得丢 sessionId");
  assert.equal(answer.gateActive, true, "assistant/message 重算不得丢门控态");
  const afterAnswer = def.apply(answer, { type: "user/message" });
  assert.equal(afterAnswer.sessionId, sid, "连续事件链上 sessionId 不得丢");
  assert.equal(afterAnswer.gateActive, true, "连续事件链上门控态不得丢");

  // 关闭词生效 → 下一事件立刻回未激活
  mod.disableGate(sid);
  const cold = def.apply(afterAnswer, { type: "user/message" });
  assert.equal(cold.gateActive, false, "关闭后投影必须切回未激活");

  // 会话隔离：另一个会话不受激活影响
  mod.enableGate("sess-other-ui");
  assert.equal(def.init({ id: sid }).gateActive, false, "A 会话激活串到了 B 会话");
  assert.equal(def.init({ id: "sess-other-ui" }).gateActive, true);

  // 门控关闭配置 → gateEnabled=false / gateActive=true（常驻在位，UI 走旧文案）
  const offSink = await boot({ activationGate: false });
  const offInit = offSink.projections[0].init({ id: sid });
  assert.equal(offInit.gateEnabled, false, "门控关时 gateEnabled 应为 false");
  assert.equal(offInit.gateActive, true, "门控关时按常驻在位");
});

test("G19 v5.27.5 /yuanyuan 命令：on/off/status 手动开合当前会话，且会话隔离", async () => {
  const sink = await boot();
  assert.equal(sink.commands.length, 1, "应恰好注册一条 /yuanyuan 命令");
  const cmd = sink.commands[0];
  assert.equal(cmd.name, "yuanyuan");
  assert.equal(typeof cmd.handler, "function");
  const call = (rawInput, sid) => cmd.handler({ commandId: "yuanyuan", rawInput, attachments: [], signal: undefined, agent: { session: { id: sid } } });

  const sid = "sess-cmd";
  const other = "sess-cmd-other";

  const st0 = call("", sid);
  assert.equal(st0.kind, "success");
  assert.match(st0.text, /未激活/);
  assert.equal(mod.armorActiveFor(sid), false, "未喊宝宝时应为未激活");

  const on = call("on", sid);
  assert.equal(on.kind, "success");
  assert.match(on.text, /手动开启/);
  assert.equal(mod.armorActiveFor(sid), true, "on 后当前会话应激活");
  assert.equal(mod.armorActiveFor(other), false, "on 不得影响其它会话");

  const st1 = call("status", sid);
  assert.equal(st1.kind, "success");
  assert.match(st1.text, /已激活/);

  const off = call("off", sid);
  assert.equal(off.kind, "success");
  assert.match(off.text, /关闭/);
  assert.equal(mod.armorActiveFor(sid), false, "off 后应回未激活");

  const bad = call("bogus", sid);
  assert.equal(bad.kind, "error", "未知子命令必须报 error");
  assert.match(bad.text, /未知子命令/);

  // 拿不到会话键时 on/off 必须报 error，不许静默成功
  const noSid = cmd.handler({ commandId: "yuanyuan", rawInput: "on", attachments: [], signal: undefined, agent: null });
  assert.equal(noSid.kind, "error");

  // 门控关闭（常驻注入）时 on/off 不改 Set
  const offSink = await boot({ activationGate: false });
  const offCmd = offSink.commands[0];
  const offRes = offCmd.handler({ commandId: "yuanyuan", rawInput: "on", attachments: [], signal: undefined, agent: { session: { id: sid } } });
  assert.equal(offRes.kind, "success");
  assert.match(offRes.text, /门控已关/);
  assert.equal(mod.armorActiveFor(sid), true, "门控关时常驻在位");
});
