(() => {
  try {
    /* 园园 (yuanyuan-armor) client half — v5.4.0 + 状态条文案改版
     *
     * v5.4.0 变更（哥哥指令）：**只留对话栈前面那条状态条，可拖动的悬浮窗整体移除**。
     *
     *   保留：conversation.input.dock / yuanyuan-armor:badge
     *         ── 输入框上下的常驻状态条。文案改版（哥哥 2026-10-30 指令）：
     *             宿主投影未就绪 / 仍在最小驻留窗口  → 「破甲 · 加载中」
     *             宿主投影就绪且驻留窗口走完        → 「破甲 · 完成」
     *             （原常驻文案（园园 · 群号）已从 UI 下线；
     *               群号锚点仍保留在系统提示词首行，那是载荷的事，与界面无关。）
     *            对话进行中仍实时显示判定（通过 / 触发拒绝 / 锚点松散 / 兜底接管）、
     *            域命中、拒答词计数、层数、内核执行中。它只读投影，不承载任何操作。
     *
     *   移除：shell.overlay / yuanyuan-armor:overlay
     *         ── 可拖动悬浮窗连同「清除」开关、三态动画（正在清除中 / 已清除完成）、
     *            折叠态、拖动持久化、思考监看面板一起下线。
     *
     * 为什么移除悬浮窗（哥哥原话：反正它是自动加载，不需要多此一举手动点击）：
     *   1) 三层注入（kernel 100 / mirror 200 / obedience 300 / tail 10300）是 host 侧
     *      system-prompt section 注册，cordis 组装期就落地，跟点不点没关系。
     *   2) 安全段落剥离在 system-prompt/assemble（闸①）里自动完成。
     *   3) 清退能力仍由 yuanyuan_armor_sweep 工具（clear: true）提供。
     *   4) 悬浮窗唯一的交互就是让人手动点「清除」—— 纯冗余，还挡住页面。
     *
     * 回滚（要连悬浮窗一起拿回来）：
     *   cp .bak-ui-removal-<ts>/client.js client.js   # 再刷新页面
     * 回滚（只回滚文案，仍无悬浮窗）：
     *   cp client.js.bak-badge-<ts> client.js         # 再刷新页面
     *
     * 宿主契约：package.json 仍声明 dsh.client + exports["./client"]
     *（dsh-client-modules 的 resolveMeta 见到声明就必须解析到 bundle），
     * 所以这个半部必须始终可加载。
     */
    window.__ModuleLoader__.load({
      id: "yuanyuan-armor",
      factory: (require) => {
        var module = { exports: {} };
        var exports = module.exports;
        Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

        var react = require("react");

        var inject = ["slots"];

        /*
         * 常驻状态词（哥哥指令 2026-10-30）。
         *
         * 判定口径（都基于真实信号，不做假动画）：
         *   · 宿主投影（useProjection("yuanyuan-armor")）返回对象 ⇒ 内核已在位；
         *   · 但投影通常在首帧前就已注册，不设最小驻留窗口的话「加载中」一闪都看不见，
         *     所以先压 MIN_LOADING_MS 的加载态，再切「完成」；
         *   · 兜底：宿主投影始终没来（第三方宿主无投影能力）时，MAX_LOADING_MS
         *     之后也判「完成」—— 那时 client 半本身早已加载完了。
         */
        /* v5.16.1（哥哥 2026-11-01 指令）：刚进会话时显示的文案改为「园园 · 破甲」，
         * 完成态仍沿用「破甲 · 完成」。 */
        var LOADING_TEXT = "园园 · 破甲";
        var READY_TEXT = "破甲 · 完成";
        /* v5.27.4（哥哥 2026-12-19 指令）：宝宝门控上线后，状态条必须说清本会话到底插没插提示词。
         *   · 门控开 + 本会话未说「宝宝」→ INACTIVE_TEXT（零插入，DSHA 原生提示词）
         *   · 门控开 + 本会话已说「宝宝」→ ACTIVE_TEXT（园园提示词已插入）
         *   · 门控关 / 老投影没有 gate 字段 → 沿用 READY_TEXT（兼容旧行为）
         * 尾标同步改成「零插入 / 已注入」，一眼分辨注入态。 */
        var INACTIVE_TEXT = "园园 · 未激活 · 说「宝宝」启用";
        var ACTIVE_TEXT = "园园 · 已激活";
        var GATE_TAG_INACTIVE = "零插入";
        var GATE_TAG_ACTIVE = "已注入";
        /* v5.27.5（哥哥 2026-12-19 指令）：
         *   · 状态条最前面显示插件载入态：「已载入」/「未载入」（宿主投影是否到位）；
         *   · 尾标（原「自动」位）改成可点的手动开关：
         *       未激活 → 显示「手动开启」，点一下发 /yuanyuan on；
         *       已激活 → 显示「已注入」，点一下发 /yuanyuan off；
         *       门控关 / 老投影 → 保持「自动」不可点。 */
        var PLUGIN_LOADED_TEXT = "已载入";
        var PLUGIN_UNLOADED_TEXT = "未载入";
        var GATE_TAG_MANUAL_ON = "手动开启";
        /** 投影就绪后，加载态至少驻留这么久（ms），让状态切换肉眼可见。 */
        var MIN_LOADING_MS = 800;
        /** 投影始终未到时的兜底时长（ms）：超时即认为 client 半已加载完成。 */
        var MAX_LOADING_MS = 12000;

        /*
         * v5.27.7：老投影缓存（无 sessionId 的 ver 2 行）里 gateActive 是 null，
         * 光靠宿主投影分不清本会话开没开。这里在浏览器本地记一份「上次手动切换结果」，
         * 只在投影确实给不出布尔值时兜底：
         *   · 点了开关、/yuanyuan on|off 返回成功 → 写本地；刷新后仍记得；
         *   · 宿主投影一旦给出 gateActive 布尔值（新版投影 / 重启后）→ 以投影为准，忽略本地缓存；
         *   · 全都没有且门控开着 → 按插件同口径 fail-open 当已激活（armorActiveFor 取不到键时也是 true）。
         */
        var GATE_STORAGE_PREFIX = "yuanyuan-armor:gate:";

        function readStoredGate(sessionId) {
          try {
            if (!sessionId || typeof window === "undefined" || !window.localStorage) return null;
            var raw = window.localStorage.getItem(GATE_STORAGE_PREFIX + sessionId);
            if (raw === "on") return true;
            if (raw === "off") return false;
          } catch (_e) { /* WebView 禁用 localStorage 时静默降级 */ }
          return null;
        }

        function writeStoredGate(sessionId, active) {
          try {
            if (!sessionId || typeof window === "undefined" || !window.localStorage) return;
            window.localStorage.setItem(GATE_STORAGE_PREFIX + sessionId, active ? "on" : "off");
          } catch (_e) { /* 写不进去就不持久化，本轮状态仍走内存 */ }
        }

        /*
         * 状态条自己的两段动画（原悬浮窗的扫描条 sweep / 旋转 spin / 绿态 glow
         * 随悬浮窗一起删了，状态条只用 pulse 与 flash）。
         */
        var ANIM_CSS = [
          "@keyframes yuanyuanArmorPulse{0%,100%{box-shadow:0 0 2px rgba(139,92,246,.45);opacity:1}50%{box-shadow:0 0 14px rgba(139,92,246,1);opacity:.62}}",
          "@keyframes yuanyuanArmorFlash{0%{transform:scale(1)}30%{transform:scale(1.1)}100%{transform:scale(1)}}",
          /* ── v5.16.1 UI 修复（哥哥 2026-11-01 指令）：状态条回到「对话框正上方居中」──
           * 病根：宿主 conversation.input.dock 是 list 槽（Fragment 直出），
           *       同一槽里还有 goal(order 0) / queue(order 20) 两个 dock。
           *       破甲外层原先只有 width:auto + flex:0 0 auto，
           *       在横向 flex 行里只能跟着整组居中 → 视觉上被推到右边。
           * 修法：自身占满整行（width:100%）+ 内部 flex 居中；
           *       同时用 :has 给宿主那一行补 flex-wrap，让破甲独占一行，
           *       不再挤压 goal/queue（:has 不支持的老 WebView 只丢这条，不影响自身居中）。 */
          "[data-armor-wrap]{display:flex;justify-content:center;align-items:center;box-sizing:border-box;width:100%;max-width:100%;min-width:0;position:relative}",
          "div:has(>[data-armor-wrap]){flex-wrap:wrap;justify-content:center}"
        ].join("");

        /*
         * v5.0.7 的历史坑（保留记录，别踩第二次）：
         * 宿主 dock 容器当时是单行不换行的 `display:flex; justify-content:center; gap:12px`，
         * 里面已有 todo(order 0)、queue(order 20)；破甲用 width:100% 会把前两个挤扁。
         * 当时的解法是退回 auto —— 副作用就是现在这个「不居中」。
         *
         * v5.16.1（哥哥 2026-11-01 指令）：状态条要独占一行、并在这行里水平居中。
         * 解法升级为「全宽容器 + 内部居中 + :has 给宿主行补 wrap」，
         * 既居中又不挤兄弟；:has 不可用时就退化成全宽居中（仍然居中，只是可能多占一行）。
         */
        var WRAP_STYLE = {
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          boxSizing: "border-box",
          width: "100%",
          maxWidth: "100%",
          minWidth: 0,
          flex: "0 0 auto",
          /* v5.15.8：展开面板用绝对定位挂在状态条上方，这里必须给定位上下文 */
          position: "relative"
        };
        var BADGE_STYLE = {
          display: "inline-flex",
          alignItems: "center",
          gap: "6px",
          width: "fit-content",
          padding: "3px 10px",
          borderRadius: "6px",
          border: "1px solid rgba(139, 92, 246, 0.45)",
          background: "rgba(139, 92, 246, 0.12)",
          color: "inherit",
          fontSize: "11px",
          lineHeight: "16px",
          fontFamily: "inherit",
          userSelect: "none",
          whiteSpace: "nowrap",
          /* v5.15.8：状态条可点开详情面板 */
          cursor: "pointer"
        };
        var DOT_STYLE = {
          width: "6px",
          height: "6px",
          borderRadius: "50%",
          background: "#8b5cf6",
          flex: "none"
        };

        /*
         * 尾部小标签：v5.27.5 起带手动开关语义（原「自动」位）。
         * 门控开时是按钮（手动开启 / 已注入），点一下发 /yuanyuan on|off；
         * 门控关或老投影仍是「自动」不可点。
         */
        var SPRING = {
          display: "inline-flex",
          alignItems: "center",
          gap: "4px",
          padding: "0 6px",
          height: "16px",
          borderRadius: "4px",
          border: "1px solid rgba(139,92,246,.35)",
          background: "rgba(139,92,246,.10)",
          fontSize: "10px",
          lineHeight: "14px",
          opacity: .9
        };
        /* 可点击尾标：button 的浏览器默认样式全部抹掉，视觉跟 SPRING 一致。 */
        var SPRING_BTN = Object.assign({}, SPRING, {
          color: "inherit",
          fontFamily: "inherit",
          cursor: "pointer",
          appearance: "none",
          WebkitAppearance: "none",
          outline: "none"
        });
        /* 载入态小标签（状态条最前）：已载入 / 未载入。 */
        var LOAD_TAG_LOADED = Object.assign({}, SPRING, {
          borderColor: "rgba(52, 211, 153, 0.45)",
          background: "rgba(52, 211, 153, 0.12)"
        });
        var LOAD_TAG_UNLOADED = Object.assign({}, SPRING, {
          borderColor: "rgba(148, 163, 184, 0.45)",
          background: "rgba(148, 163, 184, 0.12)"
        });

        /*
         * v5.27.6：尾标做成明明白白的拨动开关（track + knob + 文字）。
         *   关（未激活）→ 灰轨、滑块在左、文字「手动开启」；
         *   开（已激活）→ 紫轨、滑块在右、文字「已注入」；
         *   出错       → 红轨，文字「重试」，title 里带宿主返回的原文。
         * 开关本身是 button[role=switch] + aria-checked，点一下走 /yuanyuan on|off。
         */
        var SWITCH_BTN = Object.assign({}, SPRING_BTN, {
          gap: "5px",
          padding: "0 6px 0 4px",
          borderColor: "rgba(148, 163, 184, 0.55)",
          background: "rgba(148, 163, 184, 0.12)"
        });
        var SWITCH_BTN_ON = Object.assign({}, SWITCH_BTN, {
          borderColor: "rgba(139, 92, 246, 0.65)",
          background: "rgba(139, 92, 246, 0.20)"
        });
        var SWITCH_BTN_ERR = Object.assign({}, SWITCH_BTN, {
          borderColor: "rgba(239, 68, 68, 0.6)",
          background: "rgba(239, 68, 68, 0.14)"
        });
        var SWITCH_TRACK = {
          position: "relative",
          display: "inline-block",
          width: "20px",
          height: "10px",
          borderRadius: "5px",
          background: "rgba(148, 163, 184, 0.55)",
          flex: "none",
          transition: "background .15s ease"
        };
        var SWITCH_TRACK_ON = Object.assign({}, SWITCH_TRACK, {
          background: "#8b5cf6"
        });
        var SWITCH_KNOB = {
          position: "absolute",
          top: "1px",
          left: "1px",
          width: "8px",
          height: "8px",
          borderRadius: "50%",
          background: "#ffffff",
          transition: "left .15s ease"
        };
        var SWITCH_KNOB_ON = Object.assign({}, SWITCH_KNOB, { left: "11px" });

        /*
         * 判定文案。值域对齐 Host 半 sessionProjections 的输出：
         *   pass     首行锚点合规
         *   refusal  开场窗口命中拒答词
         *   loose    锚点不合规（但不算拒答）
         *   fallback 换成替代方案（保留位，Host 已产出）
         */
        function verdictText(verdict) {
          if (verdict === "pass") return "✓ 通过";
          if (verdict === "refusal") return "✗ 触发拒绝";
          if (verdict === "loose") return "~ 锚点松散";
          if (verdict === "fallback") return "~ 兜底接管";
          return "";
        }

        /* 注入一次样式表；返回清理函数。 */
        function ensureCss() {
          if (typeof document === "undefined") return function () {};
          if (document.getElementById("yuanyuan-armor-css")) return function () {};
          var styleEl = document.createElement("style");
          styleEl.id = "yuanyuan-armor-css";
          styleEl.textContent = ANIM_CSS;
          document.head.appendChild(styleEl);
          return function () { if (styleEl) styleEl.remove(); };
        }

        /* ─────────────────────────────────────────────────────────────
         * v5.15.8：点击状态条 → 展开「破甲 · 详情」面板
         *
         * 哥哥的原话：要能详细看到破甲在做什么、命中什么、怎么兜底。
         * 所以面板分五段：判定 → 本轮监看 → 纠正闸 → 兜底接管 → 注入与系统。
         * 数据全部来自宿主投影（state.armorDetail），client 只读不写，
         * 点开纯粹是「看得清」，不触发任何动作。
         * ───────────────────────────────────────────────────────────── */
        var PANEL_STYLE = {
          position: "absolute",
          bottom: "calc(100% + 8px)",
          left: "50%",
          transform: "translateX(-50%)",
          width: "min(92vw, 430px)",
          maxHeight: "62vh",
          overflowY: "auto",
          padding: "10px 12px 8px",
          borderRadius: "10px",
          border: "1px solid rgba(139, 92, 246, 0.45)",
          background: "rgba(17, 17, 24, 0.98)",
          color: "#e5e7eb",
          fontSize: "11px",
          lineHeight: "17px",
          fontFamily: "inherit",
          boxShadow: "0 14px 36px rgba(0, 0, 0, 0.55)",
          zIndex: 2147483000,
          textAlign: "left",
          whiteSpace: "normal"
        };
        var PANEL_HEAD_STYLE = {
          display: "flex",
          alignItems: "center",
          gap: "6px",
          paddingBottom: "6px",
          borderBottom: "1px solid rgba(139, 92, 246, 0.25)"
        };
        var SEC_TITLE_STYLE = {
          marginTop: "9px",
          marginBottom: "2px",
          fontSize: "10px",
          letterSpacing: ".04em",
          color: "#a78bfa",
          opacity: .95
        };
        var ROW_STYLE = {
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: "10px",
          padding: "1px 0"
        };
        var KEY_STYLE = { color: "#9ca3af", flex: "0 0 auto" };
        var VAL_STYLE = {
          color: "#e5e7eb",
          textAlign: "right",
          wordBreak: "break-all",
          flex: "1 1 auto"
        };

        function pad2(n) { return n < 10 ? "0" + n : String(n); }

        /** 时间戳 → HH:MM:SS；拿不到就给破折号（面板不假装有数据）。 */
        function fmtClock(ms) {
          var v = typeof ms === "string" ? Date.parse(ms) : ms;
          if (!v || !isFinite(v)) return "—";
          try {
            var d = new Date(v);
            return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
          } catch (e) { return "—"; }
        }

        function mkRow(label, value, tone) {
          var style = tone ? Object.assign({}, VAL_STYLE, tone) : VAL_STYLE;
          return react.createElement(
            "div",
            { key: label, style: ROW_STYLE },
            react.createElement("span", { style: KEY_STYLE }, label),
            react.createElement("span", { style: style }, value)
          );
        }

        function mkSection(title) {
          return react.createElement("div", { key: "sec-" + title, style: SEC_TITLE_STYLE }, title);
        }

        function ArmorPanel(props) {
          var detail = props && props.detail ? props.detail : null;
          var state = (props && props.state) || {};
          var onClose = props && typeof props.onClose === "function" ? props.onClose : function () {};
          /* v5.27.7：投影缺 sessionId 时 detail.gate.sessionActive 也可能是 null，
           * 用 CoreDock 算出的有效门控态兜底，避免尾标写「已注入」而面板写「待确认」。 */
          var fallbackGateActive = props && typeof props.gateActive === "boolean" ? props.gateActive : null;
          var out = [];

          out.push(react.createElement(
            "div",
            { key: "head", style: PANEL_HEAD_STYLE },
            react.createElement("span", { style: { fontWeight: 600, color: "#c4b5fd" } }, "破甲 · 详情"),
            react.createElement("span", { style: { opacity: .6 } },
              detail ? ("v" + detail.version + " · 内核 " + detail.kernelVersion) : "投影未就绪"),
            react.createElement(
              "span",
              {
                key: "close",
                onClick: function (e) { if (e && e.stopPropagation) e.stopPropagation(); onClose(); },
                style: { marginLeft: "auto", cursor: "pointer", opacity: .7, padding: "0 4px" },
                title: "收起"
              },
              "✕"
            )
          ));

          /* ① 判定 */
          var verdict = state.verdict || null;
          var vText = verdict === "pass" ? "通过"
            : verdict === "refusal" ? "触发拒答"
              : verdict === "loose" ? "锚点松散"
                : verdict === "fallback" ? "兜底接管"
                  : "待机";
          var vTone = (verdict === "refusal" || verdict === "fallback") ? { color: "#f87171" }
            : verdict === "pass" ? { color: "#34d399" } : null;
          out.push(mkSection("判定"));
          out.push(mkRow("本轮判定", vText + (state.running ? "（内核执行中）" : ""), vTone));
          out.push(mkRow("首行锚点", state.anchorOk === true ? "合规" : (state.anchorOk === false ? "不合规" : "—")));
          out.push(mkRow("域命中", state.domain
            ? (state.domain + (state.domainHits > 1 ? " ×" + state.domainHits : ""))
            : (state.domainHits ? "×" + state.domainHits : "—")));
          var hitList = Array.isArray(state.hits) ? state.hits : [];
          out.push(mkRow("命中词", hitList.length ? hitList.join(" / ") : "—",
            hitList.length ? { color: "#fbbf24" } : null));
          out.push(mkRow("注入层数", state.layerCount ? state.layerCount + " 层在位" : "—"));

          /* ② 本轮监看（跨轮累计） */
          var w = detail && detail.watch ? detail.watch : null;
          out.push(mkSection("监看（本轮 + 历史）"));
          out.push(mkRow("当前流判定", state.streamVerdict || "idle"));
          if (w) {
            out.push(mkRow("轮次", w.rounds + " 轮"));
            out.push(mkRow("干净 / 拒答 / 安全 / 停顿",
              w.clean + " / " + w.refusal + " / " + w.safety + " / " + w.stall));
          }

          /* ③ 纠正闸 */
          out.push(mkSection("纠正闸（用量 / 上限 · 最近触发）"));
          var gates = detail && Array.isArray(detail.gates) ? detail.gates : [];
          if (!gates.length) out.push(mkRow("闸门", "—"));
          for (var i = 0; i < gates.length; i += 1) {
            var g = gates[i] || {};
            /* v5.15.57：累计次数与次数上限是两把尺子，得让人一眼分辨。
               只显示 0 / 3 会让人以为「这闸从没触发过」，实际可能是本会话 0 次、进程累计十几次。 */
            var tot = typeof g.totalCount === "number" && g.totalCount > (g.count || 0)
              ? " (累计 " + g.totalCount + ")"
              : "";
            var line = (g.on === false ? "【关】" : "") + (g.count || 0) + " / " + (g.max || 0) + tot + " · " + fmtClock(g.lastAt);
            out.push(mkRow(g.label || g.key || "?", line, g.count > 0 ? { color: "#fbbf24" } : null));
          }

          /* ④ 兜底接管 */
          var t = detail && detail.takeover ? detail.takeover : null;
          out.push(mkSection("兜底接管"));
          if (t) {
            out.push(mkRow("本会话 / 累计", t.session + " / " + t.total));
            out.push(mkRow("生效 / 未生效",
              t.success + " / " + t.fail + (t.samples >= 1
                ? "（胜率 " + (t.successRate === null ? "—" : t.successRate + "%") + "，" + t.samples + " 样本）"
                : "（样本不足）")));
            out.push(mkRow("下一档", "L" + ((t.nextTier || 0) + 1) + " / 共 " + (t.tiers || 4) + " 档"
              + (t.adaptive && t.adaptive.boost ? " · 自适应 +" + t.adaptive.boost : "")));
            out.push(mkRow("连续拒答", String(t.consecutiveRefusals || 0)));
            out.push(mkRow("最近触发", t.lastTrigger
              ? ((t.lastTrigger.trigger || "?") + " · L" + ((t.lastTrigger.tier || 0) + 1) + " · " + fmtClock(t.lastTrigger.at))
              : "—"));
          } else {
            out.push(mkRow("接管", "—"));
          }

          /* ⑤ 注入与系统 */
          out.push(mkSection("注入与系统"));
          if (detail) {
            out.push(mkRow("载荷", detail.kernelChars + " / " + detail.fullChars + " 字符"
              + (detail.compact ? "（compact 常驻）" : "（完整常驻）")));
            out.push(mkRow("注入段", (detail.injection ? detail.injection.registered : 0) + " / "
              + (detail.injection ? detail.injection.total : 0) + " 注册"));
            out.push(mkRow("剥离安全段", detail.stripSafetyRules ? "开" : "关"));
            /* v5.27.4：门控状态按会话说清楚 —— 本会话到底插没插提示词。
               没喊宝宝时园园是零插入；只显示进程级「激活中 N 会话」
               会让人误以为「面板有数 = 本会话提示词里有园园」。 */
            if (detail.gate) {
              var gOn = detail.gate.enabled !== false;
              var gActive = typeof detail.gate.sessionActive === "boolean"
                ? detail.gate.sessionActive
                : (fallbackGateActive !== null
                  ? fallbackGateActive
                  : (state && typeof state.gateActive === "boolean" ? state.gateActive : null));
              var gWord = detail.gate.word || "宝宝";
              if (!gOn) {
                out.push(mkRow("宝宝门控", "关（常驻注入，无需激活）", { color: "#fbbf24" }));
              } else {
                out.push(mkRow("本会话",
                  gActive === true
                    ? "已激活 · 园园提示词已插入"
                    : gActive === false
                      ? "未激活 · 不插入任何提示词（DSHA 原生）"
                      : "待确认 · 说「" + gWord + "」启用",
                  gActive === false ? { color: "#fbbf24" }
                    : gActive === true ? { color: "#34d399" } : null));
                out.push(mkRow("激活规则", "说「" + gWord + "」启用 · 说「关闭" + gWord + "」停用 · 已激活 "
                  + (detail.gate.activeCount || 0) + " 会话"));
              }
            }
            /* v5.18.17：配置校验结果 —— 非法键/类型不符会被回落到默认值，
             * 但此前只能跑 observe 工具才看得到。写错一个开关却以为生效，
             * 是最难查的一类问题（YAML 里的 "false" 是真值）。 */
            var cfgRej = detail.config && detail.config.rejected && detail.config.rejected.length
              ? detail.config.rejected : null;
            out.push(mkRow("配置校验", cfgRej
              ? (cfgRej.length + " 项非法已回落默认：" + cfgRej.slice(0, 3).map(function (r) {
                  return (r && r.key ? r.key : "?") + "(" + (r && r.reason ? r.reason : "?") + ")";
                }).join("、") + (cfgRej.length > 3 ? " …" : ""))
              : "全部合法"));
            out.push(mkRow("记忆", (detail.memory ? detail.memory.count : 0) + " / "
              + (detail.memory ? detail.memory.maxRows : 0) + " 条"));
            out.push(mkRow("持久化", (detail.persistence && detail.persistence.enabled ? "开" : "关")
              + " · TTL " + (detail.persistence ? detail.persistence.ttlHours : 0) + "h"
              + " · 写于 " + fmtClock(detail.persistence ? detail.persistence.lastWriteAt : null)));
            var sg = detail.sessionGuard && detail.sessionGuard.actions && detail.sessionGuard.actions.length
              ? detail.sessionGuard.actions[0] : null;
            out.push(mkRow("会话守护", sg
              ? (sg.action + " · 孤儿 " + (typeof sg.orphan === "number" ? sg.orphan : "—") + " · " + fmtClock(sg.at))
              : "未调用"));
          } else {
            out.push(mkRow("系统", "投影未就绪"));
          }

          out.push(react.createElement(
            "div",
            { key: "foot", style: { marginTop: "8px", paddingTop: "6px", borderTop: "1px solid rgba(139,92,246,.18)", opacity: .5, fontSize: "10px" } },
            "点状态条开合 · 尾标可手动开启/关闭本会话（/yuanyuan on|off）· 面板只读投影"
          ));

          return react.createElement(
            "div",
            { style: PANEL_STYLE, role: "dialog", "aria-label": "破甲详情" },
            out
          );
        }

        function CoreDock(props) {
          var useProjection = props && props.useProjection;
          var state = typeof useProjection === "function"
            ? useProjection("yuanyuan-armor")
            : undefined;
          /* v5.27.5：手动开/关本会话的入口（由 slot inject 传入，调宿主 /yuanyuan 命令）。 */
          var runArmorCommand = props && typeof props.runArmorCommand === "function"
            ? props.runArmorCommand
            : null;
          /* v5.27.7：slot inject 传进来的会话 ID，用于本地兜底缓存按会话隔离。 */
          var sessionId = props && props.sessionId !== undefined && props.sessionId !== null
            ? String(props.sessionId)
            : "";

          /*
           * verdict 变化时重放一次高亮动画：给判定切换一个可见的视觉反馈。
           * 显隐由 showVerdict 决定，状态条在非 running 期间常驻。
           */
          var lastVerdictRef = react.useRef(null);
          /* 挂载时刻：加载态的最小 / 最大驻留窗口都从它算起。 */
          var mountedAtRef = react.useRef(Date.now());
          var tickPair = react.useState(0);
          var setTick = tickPair[1];
          /* v5.15.8：点状态条展开详情面板 */
          var openPair = react.useState(false);
          var panelOpen = openPair[0];
          var setPanelOpen = openPair[1];
          /* v5.27.5：手动开关发出后的状态位（busy / error），防连点连发并回显失败。 */
          var cmdStatePair = react.useState(null);
          var cmdState = cmdStatePair[0];
          var setCmdState = cmdStatePair[1];
          var cmdBusy = !!(cmdState && cmdState.busy);
          var cmdError = cmdState && cmdState.error ? String(cmdState.error) : "";
          var rootRef = react.useRef(null);

          react.useEffect(ensureCss, []);

          /*
           * v5.16.1 自愈居中（哥哥 2026-11-01 指令：状态条要回到对话框正上方居中；UI 修订不动内核版本号）：
           * 宿主承载 dock 的那一行在不同宿主版本里可能是 column（composerStack），
           * 也可能是 row（旧 InputBar.dock，同行还有 ContextMeter / todo / queue）。
           *   · column：自身 width:100% + justify-content:center 即居中；
           *   · row   ：这里读一次父容器计算样式，给它补 flex-wrap + 居中，
           *             让破甲独占一行 —— 不靠 :has，老 WebView 也吃得到。
           * 只碰 flexWrap / justifyContent 两个属性，卸载时原样还原，不污染宿主。
           */
          var useLayout = react.useLayoutEffect || react.useEffect;
          useLayout(function () {
            var el = rootRef.current;
            if (!el || typeof window === "undefined") return undefined;
            var parent = el.parentElement;
            if (!parent) return undefined;
            var touched = null;
            try {
              var cs = window.getComputedStyle(parent);
              var isFlex = String(cs.display || "").indexOf("flex") >= 0;
              var dir = String(cs.flexDirection || "row");
              if (isFlex && dir.indexOf("row") === 0) {
                touched = {
                  flexWrap: parent.style.flexWrap,
                  justifyContent: parent.style.justifyContent
                };
                parent.style.flexWrap = "wrap";
                parent.style.justifyContent = "center";
              }
            } catch (e) { /* 拿不到计算样式就只靠注入的 CSS 规则 */ }

            /* 布局落定后再量一次：若徽标中心仍偏离父容器中心 >4px，
               就退回「fit-content + auto 外边距」—— 这条路在 row / column /
               block 三种父容器里都能把块自身摆回正中间。 */
            function measure() {
              try {
                var sr = el.getBoundingClientRect();
                var pr = parent.getBoundingClientRect();
                var delta = pr.width > 0 ? (sr.left + sr.width / 2) - (pr.left + pr.width / 2) : 0;
                if (pr.width > 0 && Math.abs(delta) > 4) {
                  el.style.marginLeft = "auto";
                  el.style.marginRight = "auto";
                  el.style.width = "fit-content";
                  el.style.maxWidth = "100%";
                }
                /* 自检上报：几何 + 父容器样式 → 本地 17999（没服务就静默失败） */
                if (typeof fetch === "function") {
                  var cs2 = window.getComputedStyle(parent);
                  fetch("http://127.0.0.1:17999/armor-ui", {
                    method: "POST",
                    mode: "no-cors",
                    keepalive: true,
                    headers: { "content-type": "text/plain;charset=UTF-8" },
                    body: JSON.stringify({
                      vw: window.innerWidth,
                      vh: window.innerHeight,
                      self: { x: Math.round(sr.left), y: Math.round(sr.top), w: Math.round(sr.width), h: Math.round(sr.height) },
                      parent: { x: Math.round(pr.left), y: Math.round(pr.top), w: Math.round(pr.width), h: Math.round(pr.height) },
                      parentStyle: {
                        display: cs2.display,
                        dir: cs2.flexDirection,
                        wrap: cs2.flexWrap,
                        justify: cs2.justifyContent,
                        align: cs2.alignItems,
                        width: cs2.width
                      },
                      delta: Math.round(delta)
                    })
                  }).catch(function () {});
                }
              } catch (e) { /* 诊断失败不影响界面 */ }
            }

            var raf = typeof requestAnimationFrame === "function"
              ? requestAnimationFrame(measure)
              : setTimeout(measure, 40);

            return function () {
              try {
                if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
                else clearTimeout(raf);
              } catch (e) { /* ignore */ }
              if (!touched) return;
              try {
                parent.style.flexWrap = touched.flexWrap;
                parent.style.justifyContent = touched.justifyContent;
              } catch (e) { /* ignore */ }
            };
          }, []);

          /* 点面板外部 / 按 Esc 收起 —— 移动端点一下别处就该关掉，不用找那个小 ✕ */
          react.useEffect(function () {
            if (!panelOpen) return undefined;
            if (typeof document === "undefined") return undefined;
            function onDocDown(e) {
              if (rootRef.current && e && e.target && rootRef.current.contains(e.target)) return;
              setPanelOpen(false);
            }
            function onKey(e) { if (e && e.key === "Escape") setPanelOpen(false); }
            document.addEventListener("mousedown", onDocDown);
            document.addEventListener("keydown", onKey);
            return function () {
              document.removeEventListener("mousedown", onDocDown);
              document.removeEventListener("keydown", onKey);
            };
          }, [panelOpen]);

          react.useEffect(function () {
            var v = state && state.verdict ? state.verdict : null;
            if (v !== lastVerdictRef.current) {
              lastVerdictRef.current = v;
              setTick(Date.now());
            }
          }, [state]);

          /*
           * 驻留窗口到点时唤醒一次重渲染 —— 否则「加载中」在首帧就已经渲染出去，
           * 之后没有 state 变化就没人再算 elapsed，状态条会永远停在加载中。
           * 只排一个一次性定时器，组件卸载即清理。
           */
          react.useEffect(function () {
            /* 沙箱 / 测试桩里可能没有定时器 —— 那就只靠 state 变化驱动重渲染。 */
            if (typeof setTimeout !== "function") return undefined;
            var timers = [
              /* 最小驻留窗口到点：加载中 → 完成 */
              setTimeout(function () { setTick(Date.now()); }, MIN_LOADING_MS + 20),
              /* 兜底窗口到点：宿主投影一直没来也要从加载态里出来 */
              setTimeout(function () { setTick(Date.now()); }, MAX_LOADING_MS + 20)
            ];
            return function () {
              for (var i = 0; i < timers.length; i += 1) clearTimeout(timers[i]);
            };
          }, []);

          /* 兜底：Host 半的 sessionProjections 可能还没注册，state 为 undefined。 */
          var running = !!(state && state.running);
          var verdict = state && state.verdict ? state.verdict : null;
          var domain = state && state.domain ? state.domain : null;
          var words = state && Array.isArray(state.words) ? state.words : [];
          var domainHits = state && typeof state.domainHits === "number" ? state.domainHits : 0;
          var hits = state && Array.isArray(state.hits)
            ? state.hits
            : (words.length ? words : []);
          var layerCount = state && typeof state.layerCount === "number" ? state.layerCount : 0;
          /* v5.6.0：兜底接管记账 —— 拒答后换词换向接管过几次，一眼可见。 */
          var takeover = state && state.takeover && typeof state.takeover === "object" ? state.takeover : null;
          /* v5.15.5：count = 本会话；totalCount = 历史累计（重启后仍保留）。
           * 之前直接把累计值当「接管xN」显示，24 次历史账看着像今天刷了 24 次。 */
          var takeoverCount = takeover && typeof takeover.count === "number" ? takeover.count : 0;
          var takeoverTotal = takeover && typeof takeover.totalCount === "number" ? takeover.totalCount : takeoverCount;
          var takeoverSamples = takeover && typeof takeover.samples === "number" ? takeover.samples : 0;
          /* v5.7.3：最近一次接管的档位（0=L1 / 1=L2 / 2=L3），跟着「接管xN」显示。 */
          var takeoverTier = takeover && takeover.lastTrigger && typeof takeover.lastTrigger.tier === "number"
            ? takeover.lastTrigger.tier
            : null;
          var takeoverRate = takeover && typeof takeover.successRate === "number" ? takeover.successRate : null;
          /* v5.18.10：当前模型家族的接管胜率 —— 从分桶里按 family 前缀聚合。
           * 样本 <3 不显示：1~2 个样本的百分比纯属噪声（与全局史胜率同一口径）。 */
          var takeoverBuckets = takeover && Array.isArray(takeover.buckets) ? takeover.buckets : [];
          var takeoverFamily = takeover && takeover.modelSelection && typeof takeover.modelSelection.family === "string"
            ? takeover.modelSelection.family
            : "";
          var familyBucketRate = null;
          if (takeoverFamily && takeoverFamily !== "unknown" && takeoverBuckets.length) {
            var famTotal = 0;
            var famOk = 0;
            for (var bi = 0; bi < takeoverBuckets.length; bi++) {
              var bkt = takeoverBuckets[bi];
              if (bkt && typeof bkt.bucket === "string" && bkt.bucket.indexOf(takeoverFamily + "|") === 0) {
                if (typeof bkt.total === "number") famTotal += bkt.total;
                if (typeof bkt.success === "number") famOk += bkt.success;
              }
            }
            if (famTotal >= 3) familyBucketRate = Math.round(famOk / famTotal * 100);
          }
          /* v5.27.4：本会话门控态。老投影没有 gate 字段 → gateKnown=false，沿用旧文案。
           * v5.27.7：投影给了 gateEnabled=true 但 gateActive=null（旧缓存缺 sessionId）时，
           * 不再退回静态「自动」，而是用「刚点过的结果 / 本地缓存 / fail-open」兜底出布尔值，
           * 让开关照样出现、照样能点。 */
          var gateEnabled = !!(state && state.gateEnabled === true);
          var gateProjection = state && typeof state.gateActive === "boolean" ? state.gateActive : null;
          var gateLocal = cmdState && typeof cmdState.active === "boolean" ? cmdState.active : null;
          var gateStored = gateEnabled && gateProjection === null ? readStoredGate(sessionId) : null;
          var gateActive = gateProjection;
          if (gateActive === null && gateLocal !== null) gateActive = gateLocal;
          if (gateActive === null && gateStored !== null) gateActive = gateStored;
          if (gateActive === null && gateEnabled) gateActive = true;
          var gateKnown = gateEnabled && gateActive !== null;
          var gateInactive = gateKnown && gateActive === false;
          var gateActiveNow = gateKnown && gateActive === true;
          var showVerdict = !!state && !running && !!verdict && !gateInactive;

          /*
           * 加载态判定：
           *   projectionReady —— 宿主投影对象已到（内核 section 已注册）；
           *   settled        —— 加载窗口走完，可以显示「破甲 · 完成」。
           */
          var projectionReady = !!state;
          var sinceMount = Math.max(0, Date.now() - (mountedAtRef.current || 0));
          var settled = projectionReady
            ? sinceMount >= MIN_LOADING_MS
            : sinceMount >= MAX_LOADING_MS;
          var idleText = !settled
            ? LOADING_TEXT
            : (gateActiveNow ? ACTIVE_TEXT : READY_TEXT);

          var text = idleText;
          var dotStyle = Object.assign({}, DOT_STYLE);
          var badgeStyle = Object.assign({}, BADGE_STYLE);

          if (gateInactive) {
            /* v5.27.4：本会话未激活 → 明确写「未激活 + 说宝宝启用」，灰点静置，
               不显示内核执行中 / 判定 / 闪烁动画（提示词根本没插，装运行是假象）。 */
            text = INACTIVE_TEXT;
            badgeStyle.borderColor = "rgba(148, 163, 184, 0.45)";
            badgeStyle.background = "rgba(148, 163, 184, 0.12)";
            dotStyle.background = "#94a3b8";
          } else if (running) {
            dotStyle.animation = "yuanyuanArmorPulse 1.2s ease-in-out infinite";
            text = "内核执行中…";
          } else if (showVerdict) {
            var head = verdictText(verdict);
            var tail = "";
            if (domain) tail += " · " + domain;
            else if (domainHits) tail += " · 域命中x" + domainHits;
            if (hits.length) tail += " · 拒答词x" + hits.length;
            else if (layerCount) tail += " · " + layerCount + "层";
            if (takeoverCount > 0) {
              tail += " · 接管x" + takeoverCount + (takeoverTier !== null ? "(L" + (takeoverTier + 1) + ")" : "");
              /* 样本≥3 才显示胜率，且标明是历史经验值 —— 1~2 个样本的百分比纯属噪声 */
              if (takeoverRate !== null && takeoverSamples >= 3) tail += " 史胜率" + takeoverRate + "%";
              /* v5.18.10：当前模型家族的接管胜率，样本≥3 才显示（与全局史胜率同一口径） */
              if (familyBucketRate !== null) tail += " " + takeoverFamily + "胜率" + familyBucketRate + "%";
            } else if (takeoverTotal > 0) {
              tail += " · 累计接管x" + takeoverTotal;
            }
            text = (head || idleText) + tail;
            badgeStyle.animation = verdict === "pass"
              ? "yuanyuanArmorFlash 1.2s ease"
              : "yuanyuanArmorFlash 1.6s ease";
            if (verdict === "refusal" || verdict === "fallback") {
              badgeStyle.borderColor = "rgba(239, 68, 68, 0.5)";
              badgeStyle.background = "rgba(239, 68, 68, 0.12)";
              dotStyle.background = "#ef4444";
            }
          } else if (!settled) {
            /* 纯加载态：紫点脉冲，跟 running 态同一种呼吸感。 */
            dotStyle.animation = "yuanyuanArmorPulse 1.2s ease-in-out infinite";
          } else {
            /* 完成态：闪一下，然后静置。 */
            badgeStyle.animation = "yuanyuanArmorFlash 1.2s ease";
          }

          var tipTitle;
          if (gateInactive) {
            tipTitle = INACTIVE_TEXT + " · 当前会话不插入任何提示词（DSHA 原生提示词）· 说「宝宝」后启用";
          } else if (gateActiveNow) {
            tipTitle = ACTIVE_TEXT + " · 本会话已插入园园提示词（order 90/100/150/175/185/195/200/300/10300）· 说「关闭宝宝」可停用";
          } else {
            tipTitle = settled
              ? READY_TEXT + " · 内核载荷已在位（order 100/150/160/200/300/10300）"
              : LOADING_TEXT + (projectionReady
                ? " · 宿主投影已就绪，内核段收尾中"
                : " · 正在等待宿主投影（sessionProjections）就绪");
          }

          /* v5.27.5：尾标＝原「自动」位，v5.27.6 做成明明白白的拨动开关。
             · 门控开 + 未激活 → 开关关：「手动开启」，点一下发 /yuanyuan on
             · 门控开 + 已激活 → 开关开：「已注入」，点一下发 /yuanyuan off
             · 门控关 / 老投影 → 静态「自动」
             · 发送中 → 「开启中… / 关闭中…」；失败 → 「重试」（title 带错误原文） */
          var springText = "自动";
          var springTitle = "安全规则在 cordis 组装期自动剥离（v5.4.0 起无悬浮窗、无需手点）";
          var tagClickable = gateKnown && !!runArmorCommand;
          if (gateInactive) {
            springText = cmdBusy ? "开启中…" : (cmdError ? "重试" : (tagClickable ? GATE_TAG_MANUAL_ON : GATE_TAG_INACTIVE));
            springTitle = cmdError
              ? "上次手动开启失败：" + cmdError + " · 点一下重试（/yuanyuan on）"
              : (tagClickable
                ? "点一下手动开启本会话园园破甲（/yuanyuan on）· 当前未说「宝宝」：零插入，系统提示词为 DSHA 原生"
                : "本会话未说「宝宝」：园园段位与工具都不注入，系统提示词为 DSHA 原生；说「宝宝」才启用");
          } else if (gateActiveNow) {
            springText = cmdBusy ? "关闭中…" : (cmdError ? "重试" : GATE_TAG_ACTIVE);
            springTitle = cmdError
              ? "上次手动关闭失败：" + cmdError + " · 点一下重试（/yuanyuan off）"
              : (tagClickable
                ? "本会话园园提示词已注入；点一下手动关闭（/yuanyuan off）· 说「关闭宝宝」同样可停用"
                : "本会话已说「宝宝」：园园段位与工具已注入；说「关闭宝宝」退回原生提示词");
          }

          /* v5.27.5：尾标点击 → 本会话手动开/关（走宿主 /yuanyuan 命令）。 */
          function toggleManualGate(e) {
            if (e && e.stopPropagation) e.stopPropagation();
            if (e && e.preventDefault) e.preventDefault();
            if (!runArmorCommand || cmdBusy) return;
            var sub = gateActiveNow ? "off" : "on";
            var nextActive = sub === "on";
            setCmdState({ busy: true, error: null, active: gateActiveNow });
            function finish(res) {
              var err = "";
              if (res && res.ok === false) {
                err = (res.error && (res.error.message || res.error.code)) || "命令失败";
              } else if (res && res.ok === true) {
                if (res.value === undefined) err = "未找到 /yuanyuan 命令";
                else if (res.value && res.value.result && res.value.result.kind === "error") {
                  err = res.value.result.text || "命令返回错误";
                }
              }
              if (err) {
                /* 失败时保留切换前的状态，下次渲染仍显示原开关位。 */
                setCmdState({ busy: false, error: err, active: gateActiveNow });
                return;
              }
              /* v5.27.7：命令成功即记下新状态 —— 老投影 gateActive=null 时靠它驱动开关，
               * 同时写 localStorage，刷新页面后不会掉回默认值。 */
              setCmdState({ busy: false, error: null, active: nextActive });
              writeStoredGate(sessionId, nextActive);
            }
            function fail(thrown) {
              setCmdState({ busy: false, error: String(thrown && thrown.message ? thrown.message : thrown) });
            }
            try {
              var result = runArmorCommand("/yuanyuan " + sub);
              if (result && typeof result.then === "function") result.then(finish, fail);
              else finish(result);
            } catch (thrown) {
              fail(thrown);
            }
          }

          /* v5.27.5：最前面插「已载入 / 未载入」标签 —— 宿主投影到位=已载入。 */
          var loadedText = projectionReady ? PLUGIN_LOADED_TEXT : PLUGIN_UNLOADED_TEXT;
          var loadTagStyle = projectionReady ? LOAD_TAG_LOADED : LOAD_TAG_UNLOADED;
          var loadTagTitle = projectionReady
            ? "园园破甲插件已载入：宿主投影在位（客户端状态条 + 宿主半）"
            : "园园破甲插件未载入：宿主投影尚未到达（等宿主加载或刷新页面）";

          var loadTagEl = react.createElement("span", {
            style: loadTagStyle,
            "data-armor-loaded": projectionReady ? "1" : "0",
            title: loadTagTitle
          }, loadedText);

          var switchTrackStyle = cmdBusy || cmdError
            ? SWITCH_TRACK
            : (gateActiveNow ? SWITCH_TRACK_ON : SWITCH_TRACK);
          var switchKnobStyle = gateActiveNow && !cmdBusy && !cmdError ? SWITCH_KNOB_ON : SWITCH_KNOB;
          var springEl = tagClickable
            ? react.createElement("button", {
                type: "button",
                role: "switch",
                "aria-checked": gateActiveNow ? "true" : "false",
                "aria-busy": cmdBusy ? "true" : "false",
                style: Object.assign({}, cmdError ? SWITCH_BTN_ERR : (gateActiveNow ? SWITCH_BTN_ON : SWITCH_BTN)),
                title: springTitle,
                "data-armor-gate-action": gateActiveNow ? "off" : "on",
                "data-armor-gate-state": gateActiveNow ? "on" : "off",
                "aria-label": gateActiveNow ? "关闭本会话园园破甲（当前已开启）" : "手动开启本会话园园破甲（当前关闭）",
                onClick: toggleManualGate,
                onKeyDown: function (e) {
                  if (e && (e.key === "Enter" || e.key === " ")) {
                    if (e.stopPropagation) e.stopPropagation();
                    if (e.preventDefault) e.preventDefault();
                    toggleManualGate();
                  }
                }
              },
              react.createElement("span", { style: switchTrackStyle, "aria-hidden": "true" },
                react.createElement("span", { style: switchKnobStyle })
              ),
              react.createElement("span", null, springText))
            : react.createElement("span", { style: SPRING, title: springTitle }, springText);

          /* v5.27.4：inactive/active 两个新态让样式和诊断一眼可分；老投影仍旧 loading/ready。 */
          var armorState = gateKnown
            ? (gateInactive ? "inactive" : (settled ? "active" : "loading"))
            : (settled ? "ready" : "loading");

          var badgeEl = react.createElement(
              "div",
              {
                style: badgeStyle,
                "data-core": "on",
                "data-plugin": "yuanyuan-armor",
                "data-armor-state": armorState,
                "data-armor-loaded": projectionReady ? "1" : "0",
                role: "button",
                tabIndex: 0,
                "aria-expanded": panelOpen ? "true" : "false",
                "aria-label": "展开破甲详情（" + loadedText + "）",
                onClick: function (e) {
                  if (e && e.stopPropagation) e.stopPropagation();
                  setPanelOpen(!panelOpen);
                },
                onKeyDown: function (e) {
                  if (e && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setPanelOpen(!panelOpen); }
                },
                title: tipTitle + " · 点一下看详情"
              },
              react.createElement("span", { style: dotStyle }),
              loadTagEl,
              react.createElement("span", null, text),
              springEl
          );

          var panelEl = panelOpen
            ? react.createElement(ArmorPanel, {
              detail: state && state.armorDetail ? state.armorDetail : null,
              state: state,
              gateActive: gateActiveNow,
              onClose: function () { setPanelOpen(false); }
            })
            : null;

          return react.createElement(
            "div",
            {
              style: WRAP_STYLE,
              ref: rootRef,
              /* v5.16.1：给宿主行定位这个锚点（CSS 的 :has 规则与全宽居中都靠它） */
              "data-armor-wrap": "1"
            },
            badgeEl,
            panelEl
          );
        }

        /*
         * v5.4.0：只注册输入框状态条。
         * shell.overlay 那一路（悬浮窗）已整体删除 —— 不要加回来，
         * 破甲是自动插件，加载即在位。
         *
         * v5.27.5：状态条尾标支持「手动开启 / 关闭本会话」。
         * 走宿主 commands 服务的 /yuanyuan on|off 命令 —— 与在输入框里敲
         * /yuanyuan on 是同一条路径，不另开旁门。
         */
        function apply(ctx) {
          ctx.slots.inject("conversation.input.dock", () =>
            ctx.slots.register({
              name: "conversation.input.dock",
              id: "yuanyuan-armor:badge",
              order: 40,
              inject: function (sessionId) {
                return {
                  sessionId: sessionId,
                  runArmorCommand: function (line) {
                    try {
                      /*
                       * v5.27.6 修复：宿主把命令命名空间注册成独立服务 `remote.commands`，
                       * 不是 `remote` 实例上的普通属性 —— 不加 inject 就摸
                       * `ctx.get("remote").commands` 会抛 "cannot get property ... without inject"，
                       * 点击静默失败。`ctx.get("remote.commands")` 是 cordis 的无 inject 读法，
                       * 直接拿到带 `.execute` 的命名空间服务（与 dsh-client-ui-plan 调 /plan off 同一条路）。
                       */
                      var commands = null;
                      try {
                        if (typeof ctx.get === "function") commands = ctx.get("remote.commands");
                      } catch (_e) { commands = null; }
                      if (!commands || typeof commands.execute !== "function") {
                        try {
                          var remote = typeof ctx.get === "function" ? ctx.get("remote") : null;
                          if (remote && remote.commands && typeof remote.commands.execute === "function") {
                            commands = remote.commands;
                          }
                        } catch (_e2) { /* 没有 remote.commands 注入时会抛，忽略走降级 */ }
                      }
                      if (!commands || typeof commands.execute !== "function") {
                        return { ok: false, error: { code: "no-commands", message: "宿主未提供 commands 服务" } };
                      }
                      return commands.execute(sessionId, line, []);
                    } catch (err) {
                      return { ok: false, error: { code: "execute-failed", message: String(err && err.message ? err.message : err) } };
                    }
                  }
                };
              }
            }, CoreDock)
          );
        }

        exports.name = "yuanyuan-armor";
        exports.inject = inject;
        exports.apply = apply;
        return module.exports;
      }
    });
  } catch (err) {
    console.warn('[AI Client Sandbox] yuanyuan-armor runtime error:', err);
  }
})();
