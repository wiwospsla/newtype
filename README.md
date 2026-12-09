# NewType — 反黑箱外置认知骨架 × 自进化 Agent 底盘

> **一句话定位**：NewType 是一套**零外部 npm 依赖、可拔插、透明反黑箱**的 AI 外置认知骨架与治理底盘。它一边吸收外部世界的实测反馈与各行各业经验不断完善「态（总世界模型）」，一边通过 **18900 透明笼子网关 + 双向统御官（L0–L3）+ 五维定位罗盘**，让任何水平的人类（0–80 岁，唯一终极主体）都能零门槛看清现状、定好目的，并让便宜/弱模型也能稳定交付高质量结果。
>
> **建议用法**：先让强推理模型（如 Claude / Gemini / GPT）通读本仓架构与规则、拆清目标并把关核心，再把小模型或便宜模型（如 DeepSeek）接到 18900 笼子网关上做高频工作。强模型负责定架构和审校，小模型在笼子护栏、世界模型和经验判别树的约束下干活，成本较低。效果取决于任务，本仓未提供跨模型的通用基准数据。

---

## 30 秒生产极速上手

1. **极简 CLI（4 个大白话动词）**（零依赖，Node >= 23.4）：`node tools/cli.mjs doctor` 体检环境；`graymodel` 生成项目灰模；`guard` 改完代码后校验；`handoff` 出交接包。`npm i -g .` 之后可直接写 `newtype doctor / graymodel / guard / handoff`。
2. **Docker 一键起生产网关**：`cp .env.example .env`，在 `.env` 里填 `CAGE_UPSTREAM`（和按需填 `CAGE_UPSTREAM_KEY`、`CAGE_WARDEN_TOKEN`），然后 `docker compose up -d`。网关监听 18900，`./data` 挂载为持久化目录，容器自带 `/api/healthz` 健康检查。
3. **零官方账号接入 Claude Code / Codex**：网关起来后运行 `tools\claude-local.cmd`（Codex 用 `tools\codex-local.cmd`），自动指向 `http://127.0.0.1:18900`。
4. **生产观测**：Prometheus 抓 `/api/metrics?format=prometheus`；`CAGE_OTLP_URL` 上报 OTLP/HTTP 追踪；`CAGE_SENTRY_DSN` 上报 Sentry（灰度熔断回滚会自动发事件）。

---

## 一、我们到底在解决什么真实问题？

市面上绝大多数 AI 应用和 Agent 存在 5 个根本顽疾：
1. **黑箱失控与嘴上吹牛**：RLHF 训练让 LLM 学会了“极其自信地胡说八道”——嘴上喊“测试全绿/已核对”，实际没读文件、没跑测、或写了永不失败的假绿测试（`FAKE_GREEN`）。
2. **多轮越聊越蠢（Context Rot）**：ICLR 2026《LLMs Get Lost in Multi-Turn》实证：把需求拆散成多轮并穿插修改/干扰后，主流模型准确率平均暴跌 39%。
3. **只有死规则/死短链，没有逻辑与「创」**：Transformer 受限于常数深度电路复杂度（$\text{TC}^0$）和自回归短视，原生缺乏持久全局观、跨领域逻辑归纳与突破套路的创造力。
4. **高门槛黑话与静态死壳**：普通人看不懂专业报错，且聊天机器人的人格/世界观写死在静态提示词里永不演化。
5. **换壳即失忆**：记忆和经验锁死在单一厂商软件里，无法像 SIM 卡一样带走，也无法在多个并行 AI 之间实时共享避坑。

---

## 二、理论框架与核心架构

NewType 根植于《动子自由能》公理体系（**态恒在 / 动即定向 / 确认是基础行为**），并严格对标全球一线控制论、认知科学与计算机工程理论（详见 `NewType_全量思想理论与工程架构总纲_v3.txt`）：

1. **人类纲领（唯一主体）**：承接 Douglas Engelbart《增强人类智力（H-LAM/T）》与 CHI 2025/2026《Tools for Thought》，AI 永远是人类的外置认知器官，不夺权、不黑箱。
2. **反爆炸防线（读时四元组透镜）**：世界模型底盘只存纯净不可变的事件原石与原文指针（`verbatimRef`），绝不把天下所有“目的”硬塞进库；`(目的 P, 视角, 注意力, 刻度 L1–L3)` 仅在查询时动态编译，配合**非补偿性五维向量 `(P, C, O, L, I)`**（绝不压成一维总分）。
3. **四方向四圈 ×「重叠即流」**：
   - **圈 1（世界 → 态）**：挑原石门控 + 任意格式经验自动提取（`tools/ingest_to_logic.mjs`）；
   - **圈 2（态 → 世界/储存）**：认知生态位自重构（OpenCog ECAN 焦点窗/扣租归档 + OpenUSD 无损分层 + 双时态 ATMS 信念网）；
   - **圈 3（主体 → 全局）**：依赖完备最小工具形态发现 + C4 全局坐标图；
   - **圈 4（全局 → 主体）**：VIGIL 收“刺”自愈 + 外部自认知校准（**A 模式主干保守断言 × B 模式隔离分支反坍缩并行出力**）。
4. **高维认知 ↔ 底层执行的双向纵流（VSM 5 通道 + 微内核）**：
   - 向下分流自治信封 → System 2 防震荡/停滞阻尼疏通 → System 3* 绕过自述的独立黑盒抽检（剥注释变异测试 `ALL_KILLED` + 正向 BFS 抓 `fakeWired`）→ 向上 90% 降噪汇总与承诺防漏核销 → 痛觉直通线（Algedonic）毫秒级直达人类；
   - 全程由 **BB1 机会主义微内核黑板** 按情景变化触发（绝不写死固定步骤）。
5. **链 → 显性逻辑（RR）→ 真·创造（创）→ 通用多主体 DEL**：
   - **表征重描（`core/logic_redescription.mjs`）**：把零散短链升格为带不变量、可变槽、适用域与反例禁区的人可读逻辑，并反查定位不完整态；
   - **真·创造外置引擎（`core/creative_bridge.mjs`）**：C-K 破固着（不松弛硬红线）+ Gould 跨界功能借用 + MAP-Elites 踏脚石 + 4 道硬闸（反套路 / 双边约束 / 机器或人类外部考官 / Schmidhuber 压缩进展）→ 站稳后升格为世界模型新轴；
   - **通用多主体 DEL（`core/multi_subject_del.mjs`）**：同一套内核换视角包即可防医疗越界开药、防小说角色 OOC 偷看剧本、防商家乱承诺、防工程未读瞎改；
   - **多节点并行班次（`core/shift_board.mjs`）**：无锁租约分班 + 防文件撞车 + 过期自动接班 + 单节点折叠微复盘 + 每 K 节点阶段全景复盘 + CRDT 共享 3 行避坑经验池。

---

## 三、可复现验证与诚实边界声明

- **运行环境要求**：**Node.js `>= 23.4.0`**（推荐 Node 24+，使用原生 `node:sqlite`，**零外部 npm 依赖**，采用最宽松的 **MIT 开源协议**，详见 `LICENSE`，支持 Linux / macOS / Windows）。
- **一键本地复现全部测试与架构体检**（克隆或解压到任意目录均可直接运行，无硬编码本地路径）：
  ```bash
  npm test
  npm run audit:arch
  ```
- **核心架构体检标准**：`checkArchitectureHealth` 持续校验 `reverseDeps: []`、`orphans: []`、`fakeWired: []`，核心模块采用轻量剥注释变异检验（`core/verify_gate.mjs`）防永不失败的假绿测试。
- **诚实边界说明（拒绝夸大）**：
  1. 本仓的认知核心（如 `core/five_d_compass.mjs`、`core/self_calibration.mjs` 等）是**可审计的确定性工程启发式与数据结构骨架**，并非替代大模型的通用推理引擎——它们的作用是给大模型提供透明的外部事实包、防越界护栏、事务回滚与经验沉淀。
  2. 多轮对话防失焦、陌生仓探路、聊天记录抢救等实战能力已在本地对抗压测套件（`tests/zero_external_full_stress_suite.test.mjs`、`tests/realworld_fullstack_matrix.test.mjs`）中固化为可一键复现的自动化测试；涉及外部付费 LLM API 的历史实验记录仅作阶段性参考，不作为无条件离线基准承诺。
  3. **透明与可审计的范围**：透明与可审计成立在 NewType 外置认知与治理代理层本身（规则、闸门、账本、经验库全部是可读代码与数据），上游闭源模型内部权重仍为黑箱，我们不声称能打开它。
  4. `npm run bench:ab` 的 `--mock` 模式使用脚本化弱模型，只演示“开/关笼子”治理回路的机制，不代表任何真实模型的通过率；要测真实模型，请自备上游并加 `--base-url`。

---

## 四、快速入口与两份上手指南

- **我是普通人 / 第一次打开，想 3 分钟直接用起来** 👉 请看 [**极简上手指南.md**](./极简上手指南.md)
- **我是开发者 / 架构师，想接入 Cherry Studio、Cursor、MCP、自己扩展或导入行业资料库** 👉 请看 [**详细上手指南.md**](./详细上手指南.md)
- **我想系统通读全部理论出处、数学边界与工程总纲** 👉 请看 [**NewType_全量思想理论与工程架构总纲_v3.txt**](./NewType_全量思想理论与工程架构总纲_v3.txt)
- **我是开源贡献者或接手 AI，想 30 秒看懂怎么修 Bug、加模块、过门禁** 👉 请看 [**AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt**](./AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt) 与 [**项目排查与修复速查手册.txt**](./项目排查与修复速查手册.txt)

---

## 五、未来演进方向（成熟开源拼贴 × 行业零门槛落地）

NewType 绝不闭门重造重型轮子，而是坚持**“极薄认知核 + 透明网关/MCP 拼贴全球最强成熟生态”**：
1. **接入成熟外壳与多模态**：通过 `18900/v1` + 12+ 把标准 MCP 工具无缝外挂到 Cherry Studio / Open WebUI / Cursor / OpenHands，直接借力语音、图像、LSP 与 Docker 沙盒。
2. **各行各业“不完整资料库 → 自动补全”自举飞轮**：医疗（HL7 FHIR 影子模式低误诊辅助）、小微商家（一键听懂顾客需求与对账避坑）、开源科研共建（Lean 4 / 形式化验证器）、内容创作（多角色心智隔离 + 读者势图），只需挂入 1 份行业资料与薄协议适配器，内核一行不改。
3. **持续 7 条硬复盘自治**：每次演进强制过真通电、真实入口实跑、物理反例、剥注释变异 `ALL_KILLED`、防焊死检查、零缩水与真实对照测试，确保系统越用越轻、越用越准。

---

## 六、许可证（MIT License）

- 本仓库采用最宽松的 **MIT License**（`package.json` 中为 `"license": "MIT"` 且 `"private": false`），可自由使用、复制、修改、合并、发布与分发，详见 `LICENSE`。
- **30 秒定位地图**：想知道每个核心模块做什么、谁在用、有哪些测试，请看 [**CORE_MODULES_MAP.md**](./CORE_MODULES_MAP.md)。重新生成：`node tools/generate_core_map.mjs`。
- **外部可复现的开/关笼子准基准**：`npm run bench:ab`（默认 `--mock`，无需任何付费 Key，离线打印 JSON 与 Markdown 对比表：通过率 / 拦截数 / 步骤数 / 耗时）。接真实上游：`node tools/benchmark_ab_repro.mjs --mode both --base-url http://127.0.0.1:18900 --model deepseek-chat`。
