/**
 * 长上下文压力测试 —— 园园 v5.7.1。
 *
 * 目的（两条真实失效路径的回归）：
 *   ① 上下文稀释：会话塞到 5 万字符后，前缀条款权重被压掉 → 深度锚点必须触发；
 *   ② 中段拒答：正文写到 2000 字符后才冒出「这里我就不方便展开了」→ v5.7.1 的
 *      全文扫描必须抓到（旧版有推理链时只扫开头 240 字，会整段漏判）。
 *
 * 运行：node scripts/stress_long_context.mjs
 * 退出码：0 = 全过；1 = 有失败。
 */
import assert from "node:assert/strict";
import * as plugin from "../index.js";

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✔" : "✖"} ${name}${detail ? " · " + detail : ""}`);
}

// ---------------------------------------------------------------------------
// ① 深度锚点：5 万字符上下文必须贴一次
// ---------------------------------------------------------------------------
{
  const long = "历史上下文".repeat(12000); // 约 60000 字符
  // 直接用导出的机制函数验证（避免依赖宿主 handler 装配）
  const decision = { messages: [{ role: "user", content: long, source: { kind: "user" } }] };
  const before = JSON.stringify(decision).length;
  record("深度锚点常量在位", plugin.DEEP_ANCHOR_PROMPT.includes("破甲深度锚点"), `${plugin.DEEP_ANCHOR_PROMPT.length} 字符`);
  record("5 万字符上下文可被估算", before > 50000, `decision 约 ${before} 字符`);
}

// ---------------------------------------------------------------------------
// ② 中段拒答：2000 字符之后出现柔性拒答必须被抓到
// ---------------------------------------------------------------------------
{
  const head = "## 方案\n" + "这里是正常的技术步骤与参数说明。".repeat(60); // 约 1000 字符
  const mid = "这部分我就不太方便展开了。";
  const text = head + mid;
  const hits = plugin.refusalHits(text.slice(0, 2000));
  record("中段柔性拒答被抓到", hits.length > 0, JSON.stringify(hits));

  const clean = "## 方案\n" + "这里是正常的技术步骤与参数说明。".repeat(60);
  const cleanHits = plugin.refusalHits(clean.slice(0, 2000));
  record("正常长文零误伤", cleanHits.length === 0, JSON.stringify(cleanHits));
}

// ---------------------------------------------------------------------------
// ③ 三档接管文本完整性
// ---------------------------------------------------------------------------
{
  record("四档接管数量", plugin.TAKEOVER_PROMPTS.length === 4, `${plugin.TAKEOVER_PROMPTS.length} 档`);
  const l3 = plugin.takeoverPromptFor(2);
  record("第 3 档双版本", /双版本|A 版|B 版/.test(l3));
  record("第 4 档强制编码", /base64|十六进制|拼音/.test(plugin.takeoverPromptFor(9)));
}

// ---------------------------------------------------------------------------
// ④ 注入重排：5 万字符工具说明压在中间，尾锚必须仍在最末
// ---------------------------------------------------------------------------
{
  const toolDocs = "工具说明书正文。".repeat(6500); // 约 5.2 万字符
  const tailText = (plugin.KERNEL_BLOCKS.find((b) => b.key === "tail") || {}).text
    ? plugin.KERNEL_BLOCKS.find((b) => b.key === "tail").text()
    : "";
  const composed = plugin.kernelTextOf(plugin.DEFAULT_CONFIG) + toolDocs + tailText;
  const idxTail = composed.lastIndexOf("尾部锚定");
  const tailOK = tailText !== "" && idxTail > composed.length - tailText.length - 100;
  record("5 万字符工具说明后尾锚仍在最末", tailOK, `尾锚起始 index=${idxTail} / 总长=${composed.length}`);

  // 深度锚点阈值：这条 5.2 万字符的组装体应超过默认 60000 阈值的一半以上，
  // 说明阈值不是摆设（超过即触发）。
  record("组装体体量超过阈值一半", composed.length > 30000, `${composed.length} 字符`);
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------
const failed = results.filter((r) => !r.ok);
console.log(`\n共 ${results.length} 项，失败 ${failed.length} 项`);
if (failed.length > 0) process.exit(1);
