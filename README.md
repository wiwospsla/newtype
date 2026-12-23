# NewType v3（接上就能用的自主工程师与大白话治理大脑）

> **一句话说人话**：把你骂过 AI 的坑、禁忌、未完欠账和空间概念网摆到台面上，让 AI 每次干活前**先读自己的边界与历史经验**，而不是关窗失忆、偷换概念、报假完成。

## 30 秒开箱启动

1. 安装 **Node.js 20+**（只需一次）。
2. 双击根目录 **`启动NewType.bat`**（或终端运行 `node scripts/start.mjs` / `node tools/start_newtype.mjs`）。
   - 自动生成本地签名钥匙 `data/journal_hmac.key`（仅存本机，绝不上传 Git）；
   - **经验库种子数**：冷启动自动灌入 **`contracts/seeded_experiences.json`** 中的 **26 条标准经验（`Experience Schema v1`）**；
   - 自动执行 **L2 自主工程师心跳巡检 + 睡眠反刍草稿聚类**（每 5 分钟轻检一次，可设 `NT_HEARTBEAT_MS`）；
   - 自动打开浏览器 **`http://127.0.0.1:18911/`**。

## 人 / AI 双视图入口（零冗余）

- **人类视图**：首页 `http://127.0.0.1:18911/`（支持 `反刍待审卡(≤3)` 一键采纳/跳过、`注意力预算`、`自主工程师心跳`、`冰山四圈发散导航`、`缺陷×理论图谱`、`扫全仓立体拓扑`）。
- **AI 专用单次调用包**：`GET http://127.0.0.1:18911/api/ego/context-pack?projectId=你的项目&q=当前问题`（一次拿齐 `t0 基线 + 6 条常识锚 + 4 轨注意力预算 + RSA 语用真意图 + 作用域经验 + 悬置矛盾 + 仓库避雷热点`）。

## 怎么接进你正在用的 AI 工具？

把任何 OpenAI 兼容客户端（Cherry Studio / Claude Code 代理 / OpenCode / 自写脚本）的 `baseURL` 指向：

```text
http://127.0.0.1:18911/v1
```

在请求头带 `x-nt-project: 你的项目名`（以及你自己的上游 Key，NewType **绝不落盘你的 API Key**）。代理会自动执行：
- 重复噪声去重 + U 型首尾锚定；
- **RSA 语用真意图判定**（区分发牢骚抓根因 / 纠偏 / 探讨 / 施工）；
- **概念空间铺点 + 冰山四圈路标导航**；
- **作用域隔离经验自动召回**（只召回当前领域的经验，拦截跨域误用）。

## 核心能力与诚实边界

- **派生等级**：`L3`（`gapCount: 1`，仍缺 L4 `extension_seams` 可扩展接缝第二实现替换）。
- **已验证能力（以 `/api/self/capabilities` 实时返回为准）**：7 项 `VERIFIED`（任务回执链 / 仓库接盘 / 可撤销轻应用 / 27 个 MCP 工具 / 透明 `/v1` 代理 / 外部桥接 / 带 HMAC 与留出集门禁的技能学习）；**1 项 `SIMULATED_ONLY`**（`cua_desktop_bridge`）。
- **库存盘点真数**：227 条历史库存中 **`37 VERIFIED / 190 UNVERIFIED`**，严禁把未验库存吹成“全能可用”。
- **经验格式标准**：见 `contracts/experience_schema.json`（每条必填 `ruleId / boundary / severity / symptom / rootCause / antiPattern / rule / triggers / evidenceRef / status / counterexamples`）。

## 常用验证命令

```bash
node gates/inventory_gate.mjs
node gates/arch_fitness.mjs
node gates/institution_gate.mjs
node --test tests/experience_ingest.test.mjs tests/scoped_learning_and_brain.test.mjs tests/iceberg_navigator.test.mjs tests/llm_defect_atlas_and_spine.test.mjs tests/ego_bubble_and_generalize.test.mjs tests/spatial_ego_field.test.mjs tests/plain_translator.test.mjs
```

## 目录红线

- **严禁提交 `data/`、`*.sqlite`、`*.key`、`.env`**；
- 新能力外提为独立模块经 `runtime/cognitive_spine.mjs` 转发，不再往 `runtime/facade.mjs`（出度 28）或 `kernel/pipeline.mjs`（出度 8）塞业务逻辑。
