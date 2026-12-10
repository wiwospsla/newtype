# PROJECT_TREE.md

NewType 仓库导览。第一部分面向第一次打开仓库的人,第二部分面向要改代码的工程师。

---

## 一、人话舒心版 · 30 秒看懂 NewType

### 它是什么

NewType 是一层跑在你电脑上的本地代理,放在你的客户端(或编码 agent)和上游大模型 API 之间。请求和回复从它经过,规则、输入、参数和输出都能随时查看和调整。

```
你的客户端 / 编码 agent
        │
        ▼
   NewType（本机 18900 端口）
        │   看得见每条规则，改得了每个参数
        ▼
   上游大模型 API
```

### 仓库长什么样

```
NewType/
├── cage-app/    网关与五个网页，日常运行的部分
├── core/        76 个零依赖的小模块，网关的零件库
├── tools/       命令行与 MCP 工具、压测与评测脚本
└── 文档         上手指南、设计说明、排查手册
```

### 五个网页，各管什么

| 想做的事 | 打开 |
|---|---|
| 搜索历史经验,查看总览 | `http://127.0.0.1:18900/`(`Ctrl+K` 搜索) |
| 左看输入、中调参数、右看输出 | `/studio` |
| 管理与查看变更差异 | `/warden` |
| 看运行指标 | `/metrics` |
| 工作区 | `/workspace` |

### 三个常见场景

**第一次试用。** 配好 `.env` 里的 `CAGE_UPSTREAM`,运行 `npm run start:cage`,打开 `/studio`。

**让 Claude Code 或 Codex 走本地网关。** 运行 `tools\claude-local.cmd` 或 `tools\codex-local.cmd`,它们指向 `http://127.0.0.1:18900`。

**先检查环境。** 运行 `node tools/cli.mjs doctor`,它会检查 Node 版本和本机工具。

### 需要先知道的一件事

NewType 只让它自己这一层透明。上游闭源模型的内部权重仍然是黑箱。

---

## 二、技术架构版 · 工程师 1 分钟摸清全仓

运行环境:Node.js >= 23.4.0,`dependencies: {}`,基于原生 `node:sqlite` 与 `node:http`。默认端口 18900。

### 2.1 目录树

```
NewType/
├── cage-app/
│   ├── proxy.mjs                 网关入口，流式 OpenAI / Anthropic 兼容代理
│   │
│   │  ── 生产数据流组件 ──
│   ├── production_governor.mjs   TTFT/Total P50/P95/P99、Bulkhead 429、Canary 自动回滚、OTLP、Sentry
│   ├── idempotency.mjs           Idempotency-Key 重放、脱敏 DLQ
│   ├── drain.mjs                 SIGTERM 优雅排空，503 + Retry-After
│   │
│   │  ── 四大控制平面 ──
│   ├── plane_bus.mjs             四个平面的接线
│   ├── policy_plane.mjs          声明式 policy.json，5D 不可比较 PDP
│   ├── eval_plane.mjs            脱敏 trace 采集与离线回放
│   ├── state_plane.mjs           只读三账本快照与 alignCheck
│   ├── agent_plane.mjs           DAG 运行时、Kahn 环检测、Saga
│   │
│   │  ── 多视图拓扑引擎与玻璃盒工作台 ──
│   ├── view_sense_engine.mjs     神经拓扑（β1 洞）与视差
│   ├── active_view_loop.mjs      谦逊假设循环与四感指标
│   ├── human_cockpit.mjs         白话总览与撤销窗口
│   ├── cockpit_search.mjs        4D 分类与去重搜索
│   │
│   │  ── 网页 ──
│   ├── studio_ui.html            /studio，INPUT / PARAMS / OUTPUT 三栏
│   ├── workspace_ui.html         /workspace（按文件名对应）
│   ├── metrics_ui.html           /metrics（按文件名对应）
│   ├── panel.html                见 2.5
│   ├── user_ui.html              见 2.5
│   │
│   │  ── 其余文件（README 未说明职责） ──
│   ├── ace_playbook.mjs          ├── model_router.mjs
│   ├── admin_api.mjs             ├── model_whitelist.mjs
│   ├── auto_backup.mjs           ├── omni_agent.mjs
│   ├── behavioral_monitor.mjs    ├── pao_bridge.mjs
│   ├── builtin_locks.mjs         ├── plugin_bus.mjs
│   ├── cage_mode.mjs             ├── prediction_gate.mjs
│   ├── cognitive_gate.mjs        ├── quota_guard.mjs
│   ├── custom_agents.mjs         ├── quote_memory.mjs
│   ├── exp_distiller.mjs         ├── route_table.mjs
│   ├── exp_tree.mjs              ├── semantic_rank.mjs
│   ├── ext_importer.mjs          ├── studio_catalog.mjs
│   ├── mcp_bridge.mjs            ├── thought_circuits.mjs
│   ├── mode_compiler.mjs         ├── warden_loop.mjs
│   └── workspace_engine.mjs
│
├── core/                         76 个零依赖纯模块（清单见 CORE_MODULES_MAP.md）
│
├── tools/
│   ├── cli.mjs                   CLI 入口：doctor / graymodel / guard / probe / handoff / dlq / batch
│   ├── mcp_server.mjs            MCP 服务（stdio JSON-RPC）
│   ├── batch.mjs                 可续跑 JSONL 批处理 + HMAC webhook
│   ├── generate_core_map.mjs     重新生成 CORE_MODULES_MAP.md
│   ├── benchmark_ab_repro.mjs    A/B 评测脚本（默认 --mock）
│   ├── load_test_gateway.mjs     网关并发与 SSE 压测
│   ├── claude-local.cmd          让 Claude Code 指向本地网关
│   ├── codex-local.cmd           让 Codex 指向本地网关
│   │
│   │  ── 其余文件（README 未说明职责） ──
│   ├── _probe_gate_once.mjs      ├── ingest_external_ir.mjs
│   ├── _probe_taboos.mjs         ├── ingest_to_logic.mjs
│   ├── act_guard.mjs             ├── multimodal_runtime_adapter.mjs
│   ├── agent_portability.mjs     ├── onboard_legacy.mjs
│   ├── caged_coder.mjs           ├── pack_release.mjs
│   ├── coder_brief_plugins.mjs   ├── planner_dag.mjs
│   ├── coder_microkernel_sources.mjs  ├── post_code_audit.mjs
│   ├── cold_start_repo.mjs       ├── probe_cli.mjs
│   ├── detect_host_tools.mjs     ├── repo_to_chains.mjs
│   ├── dlq_cli.mjs               ├── rescue_chat_codebase.mjs
│   ├── export_dsh_bridge.mjs     ├── route_external_lib.mjs
│   ├── forge_specialist.mjs      ├── self_evolving_loop.mjs
│   ├── generate_stack_config.mjs └── hydrate_structures.mjs
│
├── data/                         Docker 持久化目录（./data）
├── .env.example                  CAGE_UPSTREAM、可选密钥、OTLP、Sentry DSN
├── package.json  LICENSE         MIT
│
└── 文档
    ├── README.md
    ├── CORE_MODULES_MAP.md       core/ 模块、导出、调用方、测试（自动生成）
    ├── DESIGN.md                 Glass-Box 三栏 Studio 设计规范
    ├── NEWTYPE_4ROLE_WORKFLOW.md 多角色开发、对抗式数学评审、CI 验证 SOP
    ├── AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt
    ├── 极简上手指南.md
    ├── 详细上手指南.md
    ├── NewType_全量思想理论与工程架构总纲_v3.txt
    └── 项目排查与修复速查手册.txt
```

### 2.2 分层与调用关系

分层取自 README 架构图。函数级调用请以 `npm run audit:arch` 的输出为准。

```
Client / IDE / Agent (Claude Code, Codex, Cursor, Promptfoo, SDK)
        │
        ▼
cage-app/proxy.mjs  :18900
        │
        ├─ 生产数据流   production_governor · idempotency · drain · tools/batch
        │
        ├─ 控制平面     plane_bus ─┬─ policy_plane
        │                         ├─ eval_plane
        │                         ├─ state_plane
        │                         └─ agent_plane
        │
        ├─ 多视图拓扑   view_sense_engine · active_view_loop
        │  与工作台     human_cockpit · cockpit_search · studio_ui.html
        │
        └─ core/        76 个零依赖纯模块
        │
        ▼
上游 OpenAI / Anthropic 兼容 API
```

### 2.3 网页入口与 HTTP 接口

| 路径 | 用途 | 对应文件 |
|---|---|---|
| `/` | Spotlight Cockpit 与 4D 经验搜索(`Ctrl+K`) | `human_cockpit.mjs`、`cockpit_search.mjs` |
| `/studio` | 三栏玻璃盒 Studio | `studio_ui.html` |
| `/warden` | Warden 管理与 Live Diff 面板 | 见 2.5 |
| `/metrics` | 指标页面 | `metrics_ui.html`(按文件名对应) |
| `/workspace` | 工作区 | `workspace_ui.html`、`workspace_engine.mjs`(按文件名对应) |
| `/api/openapi.json` | OpenAPI 规范 | |
| `/api/metrics` | JSON 指标 | |
| `/api/metrics?format=prometheus` | Prometheus 文本格式 | |
| `/api/healthz` | 存活探针 | |
| `/api/readyz` | 就绪探针,排空期间返回 503 | |

### 2.4 CLI 与 MCP

```bash
node tools/cli.mjs doctor              # 检查 Node 版本与宿主工具
node tools/cli.mjs graymodel .         # 生成 .newtype/graymodel.md
node tools/cli.mjs guard .             # 校验状态与输出 SHA-256 回执（PASS/FAIL/UNVERIFIED）
node tools/cli.mjs probe .             # 主动谦逊探测与四感进度报告
node tools/cli.mjs handoff .           # 生成强/弱模型任务交接卡
node tools/cli.mjs dlq list            # 查看脱敏死信队列
node tools/cli.mjs batch --in in.jsonl --out out.jsonl --concurrency 4

node tools/mcp_server.mjs              # MCP：graymodel、guard、handoff、world 查询工具
```

### 2.5 可观测性

- 追踪:W3C `traceparent` 透传,可选经 `CAGE_OTLP_URL` 非阻塞导出 OTLP/HTTP。
- 错误上报:`CAGE_SENTRY_DSN` 启用零依赖 Sentry Envelope,Canary 回滚时自动触发。

### 2.6 诚实边界

1. `core/` 与 `cage-app/` 是确定性的启发式、数据结构和运行时护栏。它们约束输入输出、记录可验证回执并暴露差异,不替代模型推理。
2. 透明性只覆盖 NewType 的代理、规则、账本和工作台。上游闭源模型的内部权重仍是黑箱。
3. `npm run bench:ab` 默认使用 `--mock` 脚本化响应,只验证评测框架的控制回路,不代表真实模型准确率。评测真实模型需传入 `--base-url` 与 `--model`。
4. 本仓库不声称对任意负载有通用的加速或准确率倍数。
5. 本文档只列出已提供的文件清单。`core/` 的 76 个模块未逐个列出,请见 `CORE_MODULES_MAP.md`。测试目录与 Docker Compose 文件名未在清单中给出,故未列入。
6. `/workspace` 与 `/metrics` 到 HTML 文件的对应按文件名推断。`panel.html` 和 `user_ui.html` 分别服务于哪个路径,以及 `/warden` 由哪些文件实现(可能涉及 `admin_api.mjs` 与 `warden_loop.mjs`),README 没有说明,需对照 `proxy.mjs` 的路由确认。
7. 标为"README 未说明职责"的文件,仅按清单列出,未作功能描述。

### 2.7 常用命令

```bash
npm test                       # 全量测试
npm run audit:arch             # 静态架构与调用图审计
npm run bench:load             # 网关并发与 SSE 压测
npm run bench:ab               # 离线 mock A/B
npm run start:cage             # 启动网关
node tools/generate_core_map.mjs   # 重新生成 core/ 模块图
docker compose up -d           # 暴露 18900，持久化 ./data
```
