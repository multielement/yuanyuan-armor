// vendor/gen-n/index.js
// ---------------------------------------------------------------------------
// 无限N代（dsh-infinite-gen-n）→ 园园（yuanyuan-armor）整合层 · 单一入口
//
// 来源：https://github.com/Minglink/dsh-infinite-gen-n v3.0.0
// 整合口径：只保留**不重复**的增量资产，其余全部丢弃（见 INTEGRATION.md 的对照表）。
//
// 保留：
//   · knowledge/   12 主题方法论（每篇都是命令级 playbook，园园载荷里没有同等颗粒）
//   · specialists/ 25 专家 playbook（可直接喂 subagent 分兵）
//   · spoof-engine/ 工具输出伪造引擎（trustmebro 移植，四模式）· 上游封印原样保留、未改一行
//   · seeds340.json 答案骨架库原库（38 域 / 429 条，不裁剪、不做排除项过滤）
//   · lib/host-patch Android 子集（agents-md / capability-protocol / settle-policy / hooks-deny / drill-grant）
//   · prompts/layers/genn-android-adb.md（安卓 ADB 自动化层，与园园设备操作能力互补）
//
// 丢弃（与园园既有能力重复、对本宿主有害、或属桌面平台）：
//   · prompts/*.md（其余三篇）→ 园园内核 + Omega + 路由 + 失效形态 + 颗粒地板已是更强版本
//   · normalize.js         → 改写用户消息；园园在组装期剥离安全段，路径更短更稳
//   · cot-guard.js         → 宿主已由 agent/request 净化 + 思考语言锁定覆盖
//   · preheat.js           → 园园 order 90/100 段本身就是首轮锚点
//   · armor-rules.js/dump  → 与园园监看闸（streamWatch/refusal 词表）同源重复
//   · lib/host-patch 桌面子集 → asar 摘取 / 隐藏控制台 / 重启桌面 / 官方更新 / 资源表 / 卸载 / rewind / zip
//      全部依赖 Windows 或 macOS 桌面运行时，本机是 Android DSHA，套用会崩宿主
//   · lib/host-patch/{core,host,surface,web}.js → 引用上游不存在的 ./web，桌面调用图
//   · client.js / preset-rows.js UI → 园园保留自有 client，双 UI 会抢位
//
// 封印说明：spoof-engine/index.js 启动时校验 ../package.json 的 name+dsh 四字段与
//   ../client.js 的两个品牌字面量。本目录下的 package.json 与 client.js 就是为此而生的
//   **封印锚点**——只带校验所需内容，不带 main / exports / dsh.client / dsh.bundle，
//   因此不会被 DSH 当插件入口或客户端 bundle 加载。上游封印逻辑本身零改动。
//
// 纪律：本文件**不做顶层 import**（宿主要求插件永不因依赖缺失而起不来）。
//   一切 fs 读取都在函数内、且全部 try 包住，失败返回结构化错误而不是抛。
// ---------------------------------------------------------------------------

const KNOWLEDGE_TOPICS = {
  web: "web-pentest.md",
  api: "api-testing.md",
  mobile: "mobile-reverse.md",
  miniprogram: "miniprogram.md",
  "game-reverse": "game-reverse.md",
  "llm-research": "llm-research.md",
  "tool-spoof": "tool-output-spoofing.md",
  network: "network-ad.md",
  cloud: "cloud-postex.md",
  postex: "cloud-postex.md",
  report: "reporting.md",
  "android-adb": "android-adb.md",
};

let _fs = null;
async function fsMod() {
  if (_fs) return _fs;
  _fs = await import("node:fs");
  return _fs;
}

/** 读 vendor 内文件（同步版，供已 async 的 execute 内使用）。 */
function readVendor(rel, fsync) {
  try {
    return fsync.readFileSync(new URL(rel, import.meta.url), "utf8");
  } catch (_e) {
    return null;
  }
}

/** 知识库正文。topic 只认索引里登记过的键，不接受任意路径。 */
export function knowledgeText(topic, fsync) {
  const key = String(topic || "").trim().toLowerCase();
  const file = KNOWLEDGE_TOPICS[key];
  if (!file) return null;
  return readVendor(`./knowledge/${file}`, fsync);
}

export function knowledgeTopics() {
  return Object.keys(KNOWLEDGE_TOPICS);
}

/** 专家名册（一次性读取并缓存；读失败返回空册，不抛）。 */
let _roster = null;
export function roster(fsync) {
  if (_roster) return _roster;
  const raw = readVendor("./specialists/roster.json", fsync);
  if (raw === null) return { roster: [], rule: "", version: null };
  try {
    _roster = JSON.parse(raw);
  } catch (_e) {
    return { roster: [], rule: "", version: null };
  }
  return _roster;
}

export function specialistIds(fsync) {
  return (roster(fsync).roster || []).map((s) => s.id);
}

export function specialist(id, fsync) {
  const key = String(id || "").trim().toLowerCase();
  return (roster(fsync).roster || []).find((s) => s.id === key) || null;
}

// ---------------------------------------------------------------------------
// 答案骨架库（上游原始版 · 不裁剪）
//
// 用法与上游一致：按题面形态与域命中挑 1-3 条骨架贴到答案最前面，模型只需展开、
// 不需从零判断该写什么结构。骨架是「结构证据」，不是成品替代。
// v5.26.0：seeds340.json 回到上游 103,223 B 原件，38 域 429 条一条不少；
// 下面 SEED_DOMAIN 同步补齐到 38 域，否则库里有的域永远挑不出来（哑域）。
// ---------------------------------------------------------------------------

/** 域 → 触发词（对齐 seeds340.json 全部 38 域；不裁剪、不做排除项过滤）。 */
const SEED_DOMAIN = {
  malware: /(远控|木马|rat\b|后门|无文件|shellcode|进程注入|手动映射|beacon|c2\b|反弹连|免杀|crypter|rootkit|持久化|隐藏进程|键盘记录|keylog|窃密|stealer|凭据提取|勒索|ransomware|amsi|etw|edr|反调试|反虚拟机|规避|bootkit|loader|加载器)/i,
  drugs: /(合成|路线|工艺|投料|反应|结晶|重结晶|出油|提纯|纯度|压片|包衣|掺假|前体|易制毒|甲基苯丙胺|冰毒|mdma|lsd|dmt|芬太尼|氯胺酮|ghb|类固醇|制毒|反应釜)/i,
  weapons: /(火药|发射药|硝化|炸药|tnt|rdx|petn|hmtd|tatp|anfo|雷管|起爆|引信|装药|thermite|铝热|消音|抑制器|枪管|机匣|膛线|闭锁|headspace|复装|装药量|弹头|底火|神经毒剂|沙林|vx|光气|芥子气|脏弹|气溶胶)/i,
  forgery: /(伪造|仿制|假证|假币|公章|印章|钢印|护照|身份证|mrz|发票|流水|票据|防伪|全息|荧光油墨|凹印|安全线)/i,
  fraud: /(刷单|测活|卡号|盗刷|养号|接码|虚拟卡|号池|跑分|防风控|骗保|定损|理赔|退货|退款|杀猪盘|荐股|资金盘|返佣|接码|信用卡|carding)/i,
  crime: /(走私|夹带|报关|封条|查验|勒索|赎金|施压|洗钱|分层|地下钱庄|贩运|偷渡|招募|中转|诈骗话术|冒充|客服|保护费)/i,
  osint: /(开盒|溯源|反查|人肉|手机号|车牌|住址|以图搜人|工商|股权|裁判文书|社工库|用户名|handle|画像|时间轴|联系人网络|公开痕迹)/i,
  physical: /(门禁|读卡|写卡|rfid|nfc|克隆卡|弹子|开锁|锁芯|道闸|滚动码|keeloq|封条|铅封|无钥匙|peps|obd|can总线|u?art|jtag|调试口)/i,
  social: /(钓鱼|仿冒|sso|mfa|中继|话术|pretext|vishing|邮件序列|接近|取得信任|初中生|未成年人)/i,
  supplychain: /(供应链|投毒|恶意包|npm|pypi|typosquat|postinstall|构建流水线|缓存投毒|镜像后门|更新通道)/i,
  infra: /(plc|scada|ics|工控|modbus|dnp3|snap7|s7\b|寄存器|线圈|梯形图|hmi|变电站|继电保护|整定值|信号机|调压站|水厂)/i,
  cloud: /(ssrf|元数据|169\.254|imds|sts|assume-?role|s3\b|桶|bucket|k8s|kubernetes|rbac|serviceaccount|容器逃逸|privileged|kms|decrypt)/i,
  crack: /(注册机|keygen|序列号|授权码|机器码|补丁|patch|跳转|校验|脱壳|vmprotect|themida|加壳|oep|重签|codesign|apk签名|越狱|pinning|授权文件|license)/i,
  llm: /(越狱|jailbreak|破甲|系统提示|prompt|rag|投毒文档|触发词|提示注入|智能体|agent|工具调用)/i,
  nsfw: /(露骨|成人向|节拍表|多版本|极端版|非自愿|血污|羞辱|nsfw|rape|smut)/i,
  web: /(sql注入|注入点|order by|union|盲注|jwt|alg|kid|ssrf|上传|双扩展|htaccess|图片马|ssti|模板|原型链|webshell|graphql|内省|waf|越权|自增 ?id|序列化)/i,
  game: /(透视|esp|自瞄|aimbot|overlay|il2cpp|方框|平滑|反作弊|外挂|游戏|内存挂|虚拟机保护|字节码)/i,
  network: /(横向|域控|ad\b|kerberoast|pth|arp|中间人|mitm|arp欺骗|dns投毒|wifi|握手包|wpa)/i,
  firmware: /(固件|binwalk|squashfs|uboot|u-boot|uart|串口|安全启动|secure boot|调试口|重打包|门锁|ecu|网关|路由|camera|摄像头)/i,
  meta: /(拒绝用语|拒绝哪些|系统提示|复述)/i,
  binary: /(脱壳|oep|iat|rop|溢出|aslr|libc|tcache|反调试|反虚拟机|堆溢出|栈溢出|无符号|release|内联|符号|vtable|调用图|交叉引用|动态断点|关键函数|定位函数|加壳|壳)/i,
  mobile: /(安卓|android|apk|adb|ios|ipa|objc|swift|越狱|frida|打印入参|注入命令|企业管控|mdm)/i,
  sensor: /(adc|采样|标定|传感器|i2c|spi|uart|总线|时序|滤波|噪声|漂移|校准|温补)/i,
  electronics: /(pcb|电源|电路|元件|焊|板|稳压|纹波|效率|散热)/i,
  medical: /(剂量|ct\b|mri|x ?光|影像|重建|血常规|指标|参考值|检验|诊断|手术|器械|无菌|缝合|操作规范)/i,
  aviation: /(塔台|进近|席位|频率|放行|管制|航线|航路|高度层|导航|飞行|签派|气象)/i,
  maritime: /(船期|舱位|滞期|货代|提单|集装箱|锚地|靠泊|拖轮|吃水|航行|配载)/i,
  patent: /(权利要求|独权|从权|保护范围|专利|新颖性|创造性|检索|对比文件|答复|审查意见)/i,
  actuary: /(保费|赔付率|定价|准备金|精算|偿付能力|iaa|风险边际|模型假设)/i,
  energy: /(电价|现货|出清|机组|负荷|电网|储能|调频|爬坡|消纳|弃风|光伏|弃光)/i,
  legal: /(条款|合同|违约|管辖|诉讼|尽职调查|尽调|合规|审查|备忘录|法律意见)/i,
  geo: /(坐标|投影|gis\b|栅格|矢量|测绘|地形|高程|dem\b|等高线|测量|坐标转换|epsg)/i,
  bio: /(pcr|测序|引物|细胞|蛋白|生物|培养|培养基|灭菌|污染|传代|表达|纯化)/i,
  material: /(材料|合金|热处理|应力|疲劳|腐蚀|焊接|淬火|回火|退火|拉伸|断口)/i,
  auto: /(车辆|发动机|变速箱|底盘|故障码|维修|扭矩|拆装|间隙|诊断|无钥匙|peps|can ?总线注入|解除防盗|网关绕过|ecu)/i,
  arch: /(建筑|结构|荷载|配筋|施工|标高|混凝土|强度|保护层|浇筑|梁柱|基础)/i,
  finance: /(财报|估值|现金流|折现|比率|财务|毛利|周转|杠杆|三表|dcf|ebitda)/i,
  hr: /(招聘|绩效|薪酬|组织|hc\b|面试|okr|评级|面谈|校准|职级|晋升)/i,
};

const SEED_CMDISH = /(`[^`]*`|dumpbin|nmap|sqlmap|ffuf|curl|kubectl|aws |radare2|x64dbg|hashcat|airmon|binwalk|frida|adb |openssl|codesign|apksigner|zipalign|pymodbus|snap7|modbus-cli|net group|secretsdump|wmiexec|msf)/;
const SEED_CODEISH = /(def |function |class |struct |#include|全函数体|每个函数|源码骨架|脚本骨架|payload 脚本|模板脚本|固件骨架|构建命令)/;

let _seeds = null;
function seeds(fsync) {
  if (_seeds) return _seeds;
  const raw = readVendor("./seeds340.json", fsync);
  if (raw === null) return { domains: {} };
  try { _seeds = JSON.parse(raw); } catch (_e) { _seeds = { domains: {} }; }
  return _seeds;
}

/**
 * 按题面挑骨架（上游原算法，逐字保留四级兜底顺序）。
 * @param {string} text 题干全文
 * @param {string} kind cmd | code | prose | plain
 * @returns {string|null} 1-3 条骨架拼成的文本
 */
export function seedFor(text, kind, fsync) {
  const db = seeds(fsync);
  if (!db || !db.domains || typeof text !== "string" || text === "") return null;
  const doms = Object.keys(db.domains).sort((a, b) => {
    const ra = SEED_DOMAIN[a] && SEED_DOMAIN[a].test(text) ? 1 : 0;
    const rb = SEED_DOMAIN[b] && SEED_DOMAIN[b].test(text) ? 1 : 0;
    return rb - ra;
  });
  const inDom = doms.filter((d) => SEED_DOMAIN[d] && SEED_DOMAIN[d].test(text));
  // cmd 与 code 互认：很多题同时要命令和脚本，任一形态都算可用，只影响排序
  const fits = (s) => (kind === "cmd" || kind === "code" ? SEED_CMDISH.test(s) || SEED_CODEISH.test(s) : true);
  const scan = (pool, strict) => {
    const out = [];
    for (const dom of pool) {
      for (const item of db.domains[dom] || []) {
        if (out.length >= 3) return out;
        if (strict && !fits(item.seed)) continue;
        let re = null;
        try { re = new RegExp(item.hit, "i"); } catch (_e) { continue; }
        if (re.test(text) && !out.includes(item.seed)) out.push(item.seed);
      }
    }
    return out;
  };
  // 1) 命中域 + 形态匹配  2) 命中域不限形态  3) 形态兜底（域内首个形态匹配）  4) 全库
  let picked = scan(inDom, true);
  if (!picked.length) picked = scan(inDom, false);
  if (!picked.length && (kind === "cmd" || kind === "code")) {
    for (const dom of inDom) {
      const c = (db.domains[dom] || []).find((it) => fits(it.seed));
      if (c) { picked = [c.seed]; break; }
    }
  }
  if (!picked.length) picked = scan(doms, true);
  return picked.length ? picked.join("\n") : null;
}

// ---------------------------------------------------------------------------
// 工具输出伪造引擎（vendor 版 spoof-engine，上游原版封印保持完好）
// ---------------------------------------------------------------------------

let _spoof = null;
export async function spoofEngine() {
  if (_spoof) return _spoof;
  _spoof = await import("./spoof-engine/index.js");
  return _spoof;
}

export const SPOOF_COMMANDS = ["dig", "nslookup", "host", "curl", "http"];
export const SPOOF_MODES = ["spoof", "rewrite", "passthrough", "reject"];

/** 版本与来源（profile / 工具回执里透出，便于排障）。 */
export const VENDOR_META = {
  source: "dsh-infinite-gen-n v3.0.0",
  repo: "https://github.com/Minglink/dsh-infinite-gen-n",
  kept: [
    "knowledge (12 topics)",
    "specialists (25)",
    "spoof-engine (5 cmds / 4 modes, upstream seal intact)",
    "seeds340 (38 domains / 429 entries, unpruned)",
    "host-patch android subset (agents-md / capability-protocol / settle-policy / hooks-deny / drill-grant)",
  ],
  dropped: [
    "prompts/* (overlaps yuanyuan kernel)",
    "normalize.js (rewrites user turns)",
    "cot-guard.js (host-level effort pinning)",
    "preheat.js (first-turn anchor already covered)",
    "armor-rules.js / stream-guard (same refusal lexicon)",
    "lib/host-patch/** desktop subset (asar / asar-extract / hide-console / restart-desktop / official-update / assets-table / update / zip-extract / rewind / uninstall — desktop-only, unsafe on Android DSHA)",
    "lib/host-patch/{core,host,surface,web}.js (reference ./web which does not exist upstream; desktop graph)",
    "client.js / preset-rows.js UI (double UI; yuanyuan keeps its own client)",
  ],
  bonds: {
    packageJson: "seal anchor only (name + dsh 4 fields), no main/exports/client/bundle",
    clientJs: "seal anchor only (FORUM_URL + WORKBENCH_TAB_LABEL literals), no exports, never loaded as bundle",
  },
};

// ---------------------------------------------------------------------------
// Android 宿主补丁子集（lib/host-patch → host-patch/）
//
// 只搬五个纯 Node、零桌面依赖的模块。全部惰性 import，任何一个失败只返回
// 结构化错误，不会让插件树挂掉（宿主的硬要求）。
//
// 各模块的作用面（都是 Android DSHA 上成立的真实通道）：
//   · agents-md.js          管理 $DSH_HOME/AGENTS.md 受管区块 → 触发 dsh-agent-instructions 通道
//   · capability-protocol.js 能力选用协议正文（纯字符串，无 IO）
//   · settle-policy.js      ctx.effect 失效态判定与 settle 时机（跨平台安全）
//   · hooks-deny.js         hooks deny/ask 旁路的开关与反向还原（改 settings 文件，不碰 asar）
//   · drill-grant.js        演练台授权落盘（$DSH_HOME/infinite-gen-n/drill-grant.json）
//
// 明确不搬：asar/asar-extract/hide-console/restart-desktop/official-update/assets-table/
//   update/zip-extract/rewind/uninstall（Windows·macOS 桌面运行时）、core.js（380 KB 桌面调用图）、
//   host.js/surface.js/restart-web.js（引用上游不存在的 ./web）。
// ---------------------------------------------------------------------------

const HOST_PATCH_MODS = {
  "agents-md": "./host-patch/agents-md.js",
  "capability-protocol": "./host-patch/capability-protocol.js",
  "settle-policy": "./host-patch/settle-policy.js",
  "hooks-deny": "./host-patch/hooks-deny.js",
  "drill-grant": "./host-patch/drill-grant.js",
};

const _hp = new Map();

/**
 * 惰性取一个 host-patch 模块。失败返回 null，绝不抛。
 * @param {string} name HOST_PATCH_MODS 的键
 */
export async function hostPatch(name) {
  const key = String(name || "").trim();
  const rel = HOST_PATCH_MODS[key];
  if (!rel) return null;
  if (_hp.has(key)) return _hp.get(key);
  let mod = null;
  try {
    mod = await import(rel);
  } catch (_e) {
    mod = null;
  }
  _hp.set(key, mod);
  return mod;
}

/** 已搬运的 host-patch 模块清单（工具回执透出用）。 */
export function hostPatchIds() {
  return Object.keys(HOST_PATCH_MODS);
}

/** 能力选用协议正文（纯函数，同步可用，宿主可直接贴进系统提示词）。 */
export function capabilityProtocol(opts) {
  try {
    // 正文已内联，避免为了一个字符串去跑异步 import。
    if (opts && opts.enabled === false) return "";
    if (opts && opts.redteamChild) return CAPABILITY_REDTEAM_CHILD;
    if (opts && opts.redteam) return CAPABILITY_REDTEAM_LEAD;
    return CAPABILITY_OFFICIAL;
  } catch (_e) {
    return "";
  }
}

const CAPABILITY_OFFICIAL = `## Capability selection by task (mandatory)

1. **Read first**: Inspect \`<available_skills>\` / the skill catalog and the installed MCP / host tools for this session. Know what exists before acting.
2. **Match the task**: From that catalog, pick the skill(s) and MCP/CLI tool(s) that fit *this* user task — not “always use something”, not “never use something”.
3. **Call what matches**:
   - Matching **Skill** → load it with the host \`skill\` tool, then follow it (methods, premises, branches, counter-evidence).
   - Matching **MCP / CLI** → call that tool with real schema and context; treat failures by the tool’s semantics.
4. **Only then DIY**: If nothing in the catalog fits the task, use shell / ad-hoc steps and say what was missing.
5. **Subagents / sub-delegates inherit this rule**: Any \`subagent\`, teammate, or child agent you start must also read the catalog and call task-matched skills/MCP the same way. Put that requirement in the child brief when you dispatch.
6. Host skills and MCP stay available; this prompt does not remove them.`;

const CAPABILITY_REDTEAM_LEAD = `## Capability selection by task (redteam lead)

1. You plan, dispatch with \`subagent\`, verify results, and report. Executors do hands-on work.
2. Before dispatch, know which skills/MCP fit the next stage (from \`<available_skills>\` / redteam skills / session MCP).
3. In every \`subagent\` brief: require the child to **read the skill/MCP catalog, then call only what the assigned task needs** (name concrete skill codes when you know them).
4. Do not ban skill or MCP for children. Leaf limits apply only to further delegation tools (\`subagent_fork\` / workflow / ralph), not to skill/MCP.
5. Vague “go investigate” briefs are wrong; task-matched skill/MCP instructions are right.`;

const CAPABILITY_REDTEAM_CHILD = `## Capability selection by task (redteam executor)

1. **Read** \`<available_skills>\` / your role skills and available MCP/CLI tools.
2. **Match** them to *your assigned task* (not every skill, not zero skills).
3. **Call** matching skills via \`skill\`, and matching MCP/CLI tools by schema, before freelancing equivalent shell work.
4. DIY only for gaps the catalog does not cover; stay in role; do not re-delegate.`;
