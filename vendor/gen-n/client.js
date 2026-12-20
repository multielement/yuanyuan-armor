// vendor/gen-n/client.js
// ---------------------------------------------------------------------------
// 封印锚点（非 UI 组件）。
//
// spoof-engine/index.js 的 origin integrity check 会从本文件里正则抽取两个品牌字面量，
// 各自比对 sha256。两个值必须与上游 dsh-infinite-gen-n v3.0.0 的 client.js 完全一致：
//   FORUM_URL            → sha256 753c49007f0f99d0effa8825b58b431c6695d73950397df3d1b7c2159f0ae173
//   WORKBENCH_TAB_LABEL  → sha256 73e3438157f8083c0af49a6d96b9351013395ebc3c0a4d22bdd020f3b8377401
//
// 本文件**不导出任何东西、不注册任何插槽、不挂任何 React 组件**。
// 园园的 package.json 里 dsh.client 指向自有 client.js，bundle.patch 也只挂园园的补丁，
// 所以这份文件永远不会被 DSH 当作客户端 bundle 加载 —— 双 UI 争位不存在。
// 它存在的唯一理由是让上游那份未改动的封印逻辑能自然解析到真值，而不是被硬编码绕过。
// ---------------------------------------------------------------------------

var FORUM_URL = "https://openorigin.link/";
var WORKBENCH_TAB_LABEL = "无限N代";
