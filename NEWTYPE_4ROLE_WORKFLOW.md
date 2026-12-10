# NewType 4-Role 标准化研发与谦卑试探验真流水线（固化 SOP v2）

> 本流程永久固定用于 NewType 全部演进与升级。核心铁律：**禁止一开始自认绝对正确**，每一层都走「进度条式谦卑试探 → 预期与实测形状比对 → 证伪自动扩搜/换工具/跨刻度跃迁 → 合上再进下一层」，且**绝不落下项目的任何一部分**。

## 阶段 1｜宽范围搜理论（Gemini · 首席架构与调研）
- 跨多领域检索权威元理论（AI OaK / 物理学 / 航天控制 / 拓扑与范畴论 / 认知科学），禁止缩小概念或偷换概念；
- 以「好视图形状闭合」为判据：若理论视图仍有盲区洞，继续扩大领域范围搜，直到理论形状闭合。

## 阶段 2｜搜架构与想落地步骤（Gemini × 开源成熟项目对照）
- 搜索工业界与开源界已验证的成熟落地骨架（附真实链接/仓库），绝不闭门造车；
- 拆出清晰的模块职责、边界协议与可量化验收门槛，同时和无笼 **GPT-6.2-Sol** 完成 **2 轮纯数理对抗辩论**（只攻数学公式的奇点、稀释、退化与停止条件，严禁问 GPT 工程架构）。

## 阶段 3｜结合全项目与《全部_大包》仔细对账接线（绝不造孤岛、绝不顾头不顾尾）
- 动笔前必须实地读盘：
  1. 回溯 `D:\DeepSeekHarness\全部_大包\` 对应原典（《动子自由能》《事件流与视界》《泡理论》《公式即桥》《经验树》），确保概念同源；
  2. 扫描 `D:\newtype\` 全部既有模块（`core/`、`cage-app/`、`tools/`），列出**所有能接上的生产入口**（`proxy.mjs`、`human_cockpit.mjs`、`mediator_governor.mjs`、`coder_microkernel_sources.mjs`、`cli.mjs`、`mcp_server.mjs`、`user_ui.html`、`pack_release.mjs`），严禁只接一处、落下其余部分！

## 阶段 4｜4 角色运转落地 + 谦卑试探闭环（真·Claude Code CLI 独家执笔）
- 由真·Claude Code CLI（经本机 `18900` 网关调 `claude-sonnet-5-5`）统一修改 `D:\newtype` 生产代码与测试；
- 每一步执行「谦卑试探卡（Hypothesis Card）」：先立预期形状变化与证伪条件（禁止默认置信度 1.0）→ 实跑外部工具/测试/HTTP 拿真实回波 → 进度条严格比对（合上则推进，被证伪/停滞则立刻换路或跨刻度跃迁，绝不带 Bug 硬交卷）；
- 死守 5 条红线：
  1. 绝不修改 `core/world_facade.mjs`；
  2. 保持零外部 npm 依赖（`package.json` `dependencies: {}`）；
  3. `core/mediator_governor.mjs <= 175` 行、`tools/cli.mjs <= 170` 行、`tools/mcp_server.mjs <= 205` 行；
  4. 所有切行使用 `.split(/\r?\n/)`，核心运行文件 `SWALLOWED_CATCH === 0`；
  5. 测试严禁使用脆弱的 `mtimeMs` 比较文件修改时间。

## 阶段 5｜顶级架构师审查 × 无笼 DeepSeek 刻薄抓 Bug
- 结合 `D:\newtype_architect_studio\` 的 AWS AI-DLC / BMAD / OpenSpec 架构师视角审视整体结构；
- 将全部新增/改动源码与调用日志喂给独立无笼 **DeepSeek**（按 `.coderabbit.yaml` assertive 规则）狠狠挑刺；凡揪出高危/中危真 Bug，立即退回阶段 4 修彻底并补对抗回归测试。

## 阶段 6｜真实黑盒与多模态验收 + 独立干净目录全量验真 + 推送 GitHub
- 跑通真实 HTTP 实机探针（`18910` 活端口实测 `200 OK`）+ 真实跨项目黑盒/并发压测（白鹭/青鸾/Promptfoo/`bench:load`）；
- 打包 `D:\newtype_release.tar.gz`，解压到全新随机临时目录跑通全部 4 道卡点：
  1. `npm test`（`0 fail`, `0 skip`）
  2. `npm run audit:arch`（`exit 0`）
  3. `npm run bench:load`（`exit 0`）
  4. `npm run bench:ab`（`exit 0`）
- 零红线泄漏同步至 `D:\newtype_github_pub` 并推送 `main` 与 `v1.0.0` 到 GitHub `wiwospsla/newtype`，实查云端 GitHub Actions CI 状态确认转绿。
