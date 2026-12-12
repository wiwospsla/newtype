# NewType（新类型）

**单机运行、零外部依赖的 AI 透明代理，加一个把规则、参数和输出都摆在台面上的控制平面与外置认知工作台。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D23.4.0-brightgreen.svg)](./package.json)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)

NewType 是一个独立的 Node.js 程序（`package.json` 里 `dependencies: {}`，只用 Node 自带的 `node:sqlite` 和 `node:http`）。它站在你的客户端或编程助手和上游大模型接口（OpenAI 兼容、Anthropic 兼容）之间。每条规则、每道护栏、每个输入、参数和输出，都能在运行时看到、改动，不会埋在看不见的提示词里。

---

## 30 秒极速上手

### 1. 本机直接跑（不用安装任何依赖）
```bash
# 前提：Node.js >= 23.4.0
npm test                 # 跑全部测试（0 个外部依赖）
npm run audit:arch       # 静态架构与调用关系审计
npm run bench:load       # 本机网关并发与流式压测
npm run bench:ab         # 离线模拟的开笼子 / 关笼子对照基准
```

### 2. 启动透明网关和网页工作台
```bash
cp .env.example .env     # 填上游地址 CAGE_UPSTREAM，密钥、链路追踪地址、Sentry 地址可选
npm run start:cage       # 默认监听 http://127.0.0.1:18900
```

### 3. Docker Compose
```bash
cp .env.example .env
docker compose up -d     # 开放 18900 端口，数据落在 ./data，自带 /api/healthz 健康检查
```

### 4. 命令行与外部 Agent 接入
```bash
node tools/cli.mjs doctor             # 检查 Node 版本和本机工具是否齐全
node tools/cli.mjs graymodel .        # 生成一页纸的 .newtype/graymodel.md
node tools/cli.mjs guard .            # 校验状态与输出的 SHA-256 回执（通过 / 失败 / 无法验证）
node tools/cli.mjs probe .            # 跑一轮谦逊探针，输出四感进度报告
node tools/cli.mjs handoff .          # 生成强模型 / 弱模型的任务交接卡
node tools/cli.mjs dlq list           # 查看已脱敏的死信队列
node tools/cli.mjs batch --in in.jsonl --out out.jsonl --concurrency 4
```
- **让 Claude Code 或 Codex 走本地网关**：运行 `tools/claude-local.cmd` 或 `tools/codex-local.cmd`，它们指向 `http://127.0.0.1:18900`。
- **MCP 服务**：`node tools/mcp_server.mjs`，通过标准输入输出的 JSON-RPC 提供 `graymodel`、`guard`、`handoff` 和世界查询工具。

---

## 8 个网页入口（同一套风格，互相能跳转）

启动后在浏览器打开下面任一地址（端口以你的配置为准，默认 18900）。

| 地址 | 干什么用 |
|---|---|
| `/workspace` | 工作台总入口，新手从这里开始 |
| `/metrics` | 监控中心：波状态、数据收集器覆盖情况，以及模型测速与参数体检区块 |
| `/bug-engine` | 独立的 Bug 排查引擎 |
| `/governor` | 统御官：分形任务图、断点、右下角常驻悬浮对话 |
| `/data-replay` | 上传你的数据，复盘整个过程 |
| `/studio` | 三栏透明工作台：左边看输入，中间调参数，右边看输出 |
| `/` | 首页，按 `Ctrl+K` 唤起四维搜索 |
| `/warden` | 管理员面板与实时差异对比 |

接口文档在 `/api/openapi.json`。

### 0 经验 10 秒上手：三档渐进展示
页面右上角可切换三档，越往后露出的细节越多，切换结果会记住：
- **新手**：只留最常用的按钮，术语都翻译成人话，页面里有引导卡和「?」帮助浮层。
- **进阶**：多出参数、状态和各步骤的明细。
- **专家**：显示全部内部字段与原始数据。

---

## 最新核心能力

### 模型测速 · 按网自由切模型 · 参数与缓存体检
实现在 `cage-app/model_health_engine.mjs`，在 `/metrics` 页面里有对应的中文区块。
- **一键测速**：同时探测每个候选上游的 `GET /models`，给出首字节延迟、总耗时和失败原因，健康的排前面，再按延迟从小到大排。测速结果里不会出现你填的密钥。
- **按网自由切换**：可以按当前网络自动选最快的健康模型，也可以手动指定任意模型，不会被锁死。选择结果保存在数据目录下的 active_model_choice.json 文件里。这个文件如果被改坏，系统会直接报错，不会悄悄覆盖。全部上游都不通时，会退回你偏好的模型并标出已降级。
- **参数与缓存体检**：检查请求体里常见的错误，并生成一份修好的副本（不改你的原请求体）。
  - 缓存：Anthropic 的 `cache_control` 超过 4 个、长系统提示没开缓存、缓存类型不对；OpenAI 的 `prompt_cache_key` 不合规或混用了非标准缓存字段。
  - 采样：温度越界、温度和 `top_p` 同时调、`claude-sonnet-5-5` 带自定义温度（已知会返回 400）。
  - Token 与流式：Anthropic 缺 `max_tokens`、数值过小或过大、有 `stream_options` 却没开流式。
  - 基础合法性：没填模型名、对话为空、停止词重复或超过 4 个。
- 对应接口：`POST /api/models/speedtest`、`GET /api/models/active`、`POST /api/models/switch`、`POST /api/models/param-check`。

### 其他能力
- **全节点数据收集器**：网关、路由、统御官、工具肢体、持久化等每个节点的请求都会被记录，可在 `/metrics` 和 `/bug-engine` 查看。
- **维纪律因果涟漪（0D 到 3D）**：改动一个节点，会逐层算出它牵连到哪些节点，接口是 `POST /api/topology/ripple`。
- **动态隔离探针**：`tools/shishan_scanner.mjs` 的 `--probe` 参数会把指定模块放进隔离环境，喂入空值等异常输入，抓真实崩溃。
- **真实执行级 A/B 实测**：用真实上游 `deepseek-chat` 跑 6 道要真正执行代码的题，关笼子通过率为 `83.3% (5/6)`，开笼子为 `100.0% (6/6)`。开笼子多拦截了 3 次，步骤从 6 步增加到 9 步，耗时从约 5.4 秒增加到约 8.7 秒。原始报告保存在仓库 data 目录里名为 real_6task_ab_deepseek_after_fix 的 JSON 文件。样本只有 6 题，只能说明机制有效，不能当成通用提升倍数。

---

## 架构一览

```
客户端 / IDE / Agent（Claude Code、Codex、Cursor、Promptfoo、SDK）
                        │
                        ▼
┌──────────────────────────────────────────────────────────────────────┐
│  cage-app/proxy.mjs（18900）—— 流式 OpenAI / Anthropic 网关           │
├──────────────────────────────────────────────────────────────────────┤
│  生产与数据流组件                                                    │
│  · production_governor.mjs  首字节 / 总耗时 P50 P95 P99、并发隔离     │
│                             429、灰度自动回滚、链路追踪与 Sentry     │
│  · idempotency.mjs          幂等键重放、脱敏死信队列                  │
│  · drain.mjs                收到终止信号后平滑排空，返回 503          │
│  · tools/batch.mjs          可续跑的 JSONL 批处理与签名回调           │
├──────────────────────────────────────────────────────────────────────┤
│  四个控制平面（经 cage-app/plane_bus.mjs 连接）                       │
│  · policy_plane.mjs         声明式 policy.json 与 5 维不可比较决策    │
│  · eval_plane.mjs           脱敏轨迹采集与离线重放                    │
│  · state_plane.mjs          三本账只读快照与对齐检查                  │
│  · agent_plane.mjs          DAG 运行时、环检测与 Saga 回滚            │
├──────────────────────────────────────────────────────────────────────┤
│  多视角拓扑与透明工作台                                              │
│  · view_sense_engine.mjs    神经拓扑（β1 空洞）与视差                 │
│  · active_view_loop.mjs     谦逊假设循环与四感指标                    │
│  · human_cockpit.mjs        白话总览与撤销窗口                        │
│  · cockpit_search.mjs       四维分类与去重搜索                        │
│  · studio_ui.html           三栏透明界面：输入 / 参数 / 输出          │
├──────────────────────────────────────────────────────────────────────┤
│  core/ —— 零依赖纯模块（清单见 CORE_MODULES_MAP.md）                  │
└──────────────────────────────────────────────────────────────────────┘
```

### 观测与运维
- **指标**：`GET /api/metrics` 返回 JSON，`GET /api/metrics?format=prometheus` 返回 Prometheus 文本。
- **链路追踪**：透传 W3C `traceparent`，设置 `CAGE_OTLP_URL` 后可异步导出 OTLP/HTTP，不阻塞请求。
- **错误上报**：设置 `CAGE_SENTRY_DSN` 后，用零依赖实现上报 Sentry，灰度回滚时自动触发。
- **健康探针**：`GET /api/healthz` 看存活，`GET /api/readyz` 看就绪，排空期间会变成 `503`。

---

## 诚实边界

1. **单人单机的轻量定位**：这是一个跑在你自己机器上的本地工具，不是多租户的云服务，也没有做大规模集群方面的验证。
2. **它是确定性的脚手架，不能代替模型思考**：`core/` 和 `cage-app/` 里是确定性的规则、数据结构和运行时护栏。它们约束输入输出、留下可核对的回执、指出不一致的地方，不替模型推理。
3. **透明只覆盖 NewType 自己**：代理、规则、账本和工作台都能审计。上游闭源模型内部权重仍为黑箱。
4. **离线基准只验证流程**：`npm run bench:ab` 默认用脚本化的模拟回答，只检查开关笼子的控制流程，不代表真实模型的准确率。想测真实模型，加上 `--base-url` 和 `--model` 参数。
5. **不声称通用提升**：效果随任务和上游模型而变，本仓库不承诺在任意场景下提速或提准多少倍。
6. **常驻主路径和按需模块要分开看**：网关真实流量上一直在跑的是 `cage-app/proxy.mjs` 等主路径文件。`core/` 里其余模块是按需调用的零依赖积木，通过专用接口、命令行、MCP 或 `tools/self_repurpose.mjs` 使用，不会在每个请求里自动执行。

---

## 文档索引

| 文档 | 适合谁看 |
|---|---|
| [极简上手指南.md](./极简上手指南.md) | 第一次用，想最快跑起来 |
| [详细上手指南.md](./详细上手指南.md) | 完整的接入与定制说明 |
| [DESIGN.md](./DESIGN.md) | 三栏透明工作台的界面设计说明 |
| [CORE_MODULES_MAP.md](./CORE_MODULES_MAP.md) | 自动生成的 core 模块清单：导出、调用方、测试 |
| [NEWTYPE_4ROLE_WORKFLOW.md](./NEWTYPE_4ROLE_WORKFLOW.md) | 多角色开发、对抗评审和持续集成流程 |
| [PROGRAMMER_IRON_LAWS.md](./PROGRAMMER_IRON_LAWS.md) | 写代码必须遵守的硬规则 |
| [NewType_全量思想理论与工程架构总纲_v3.txt](./NewType_全量思想理论与工程架构总纲_v3.txt) | 理论基础与工程架构总纲 |
| [AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt](./AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt) | 贡献者与编程助手的维护规则 |
| [项目排查与修复速查手册.txt](./项目排查与修复速查手册.txt) | 出问题时的排查手册 |
| [docs/外部软件接入与使用说明.txt](./docs/外部软件接入与使用说明.txt) | 把 Claude Code、Codex、Cursor、VRoid、Blender 等外部软件安全接入、随时解除 |

---

## 六、许可证

本项目使用 **MIT License**（MIT 许可证，`package.json` 中 `"license": "MIT"`），全文见 [LICENSE](./LICENSE)。

常用维护命令：
- 重新生成 core 模块清单：`node tools/generate_core_map.mjs`
- 跑可复现的离线 A/B 基准：`npm run bench:ab`
- 对着真实上游跑：`node tools/benchmark_ab_repro.mjs --mode both --base-url http://127.0.0.1:18900 --model deepseek-chat`
