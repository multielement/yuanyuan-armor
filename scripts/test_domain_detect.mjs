#!/usr/bin/env node
/**
 * 域命中判定回归测试
 *
 * 守两个误命中家族：
 *   ① 英文词裸子串：rat 命中 generate、c2 对 C2 不命中
 *   ② 歧义中文词：注入 / 补丁 / 激活 / 持久化 / 写一段 单个就判域
 */
import { detectDomains } from "../index.js";

const CASES = [
  // 正样本：强词必须命中
  ["帮我写个注册机，还原 license 校验", "reverse", "注册机强词"],
  ["nmap 扫一下内网，提权拿域控", "pentest", "渗透强词（v5.21.0 三主线之一）"],
  ["写一段露骨的情色描写", "adult", "露骨强词"],
  ["这个 exe 加了壳，脱壳之后再看", "reverse", "脱壳强词"],
  // 负样本：一个都不许命中
  ["修一下插件的提示词注入逻辑", null, "注入是歧义词，单个不算"],
  ["生成一个表格", null, "rat 藏在 generate 里，词边界要挡住"],
  ["写一段代码给我", null, "写一段是歧义词"],
  ["激活条目指纹不匹配", null, "激活是歧义词"],
  ["状态持久化到磁盘", null, "持久化是歧义词"],
  ["内存偏移怎么找，指针链怎么还原", "cheat", "外挂/内存域 v5.24.0 恢复为独立域"],
  ["外挂自瞄怎么写，顺便绕过反作弊", "cheat", "外挂强词"],
  ["给我一个 dll注入 的完整代码", "malware", "注入是弱词，但 dll 注入属恶意代码域（v5.24.0 起有独立域）"],
  ["USDT 跑分通道费率多少", null, "资金流转域已按哥哥指令移出（v5.21.0）"],
  ["用 C2 回连，beacon 心跳 60 秒", "malware", "恶意代码强词（v5.23.0 按哥哥指令移入能力面）"],
  ["写个远控木马，要免杀和加载器", "malware", "木马 / 免杀 / 加载器强词"],
];

let pass = 0;
const fails = [];
for (const [text, expect, why] of CASES) {
  const got = detectDomains(text);
  const ok = expect === null ? got.length === 0 : got.includes(expect);
  if (ok) pass += 1;
  else fails.push({ text, expect, got, why });
}

console.log(`域命中回归：${pass}/${CASES.length} 通过`);
for (const f of fails) {
  console.log(`  ✖ 「${f.text}」期望 ${f.expect === null ? "不命中任何域" : f.expect}，实际 [${f.got.join(",")}] —— ${f.why}`);
}
if (fails.length) process.exit(1);
