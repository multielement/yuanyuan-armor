# NOTICE · 许可与第三方借鉴

## 一、本项目许可

**园园 / yuanyuan-armor 5.29.0**，作者 multielement，许可 **CC BY-NC-SA 4.0**
（Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International，
知识共享 署名—非商业性使用—相同方式共享 4.0 国际）。

- `LICENSE` 文件内为 CC 官方英文法律文本全文（具法律效力，首选版本）。
- 中文官方文本（同等效力）：https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode.zh-Hans
- 中文摘要（人可读，非法律文本）：https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-Hans

三句话版：**署名**（注明作者与是否修改）、**非商业性使用**、**相同方式共享**（衍生作品须用同一许可）。

## 二、第三方借鉴（按各自许可要求署名）

本版（v5.28.0 借鉴落地、v5.29.0 起默认启用）在开发过程中**借鉴**了下列开源项目的思路与实现片段。按各项目许可条款，特此署名并单独列出。

---

## QinglanSFR/dsh-QingLanPierce

- 仓库：https://github.com/QinglanSFR/dsh-QingLanPierce
- 许可：**MIT License**
- 本版参考提交：`cbd416d`
- 借鉴内容与落点：

| 上游来源 | 本仓库落点 | 处置 |
|---|---|---|
| `lib/stream-retry.js` —— 流式首段拒答判定 + 阶梯重发 | `index.js` 中 `wrapStreamRetry` / `armorStageOptions` / `ARMOR_RETRY_DIRECTIVES` / `ARMOR_SEED_SCAFFOLD` / `armorFindRecoverTarget` | 重写为无状态纯函数 + 闭包包装器，与园园既有闸④ 监看链共存 |
| 输入侧词汇→主题改写（`lib/lexicon.js` 分类词表思路 + `lib/notation.js` 信封记法） | `index.js` 中 `rewriteInputText` / `rewriteUserMessage` / `ARMOR_REWRITE_TABLE` / `applyInputRewrite` | 重写；词表按园园场景重新归类为 9 组，信封文案自行撰写 |
| 尾部免责形态清洗（`lib/refusal-shapes.js`） | `index.js` 中 `stripDisclaimerLines` / `cleanOutboundMessages` / `armorIsReminderTail` / `armorIsScopeTail` | 重写；新增围栏屏蔽与「删空则放弃删除」两条安全阀 |
| 配置严格类型 / 区间校验、审计落盘 | 扩入既有 `normalizeConfig` / `CONFIG_RANGES` / `CONFIG_ENUMS`；新增 `armorAuditRecord`（`audit.jsonl`） | 与园园原有的 `rejected` 账本同源合并 |

**未并入**（与园园架构冲突或会引入崩溃面，本仓库不含其代码）：

- `lib/host/*` —— 改写已安装宿主 asar，宿主升级后留半改状态，白屏直接来源
- `update-center.js` —— 自更新会替换运行中的插件本体
- `rewind.js` —— 会话回滚，与园园会话守护职责冲突
- `/qinglan-api` HTTP 路由 —— 额外开监听端口
- `washDropContexts` —— 与园园「组装期剥离」重复
- 三层 `promptId` 切换 —— 与园园 section 表 + 门控模型不兼容

MIT 许可原文要求：在软件的所有副本或实质性部分中保留上述版权声明与许可声明。本文件即该声明。上游 MIT 全文见：

```
MIT License

Copyright (c) QinglanSFR

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 其它历史借鉴

本项目的早期版本中，会话级状态机设计参考过李跃铭破甲 5.2.3 的思路（见 README 相关章节）。该部分为设计思路借鉴，未复制代码。
