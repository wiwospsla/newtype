# NewType 4-Role 标准化研发与验真流水线（固化 SOP）

> 本流程固定用于 NewType 全部核心演进，严格隔离 4 个 AI 角色权限，杜绝回音壁、杜绝假闭环、杜绝顾头不顾尾。

## 阶段 1｜搜理论（Gemini · 首席架构与调研）
- 先全网检索前沿元理论（AI OaK / 物理学 / 航天控制 / 认知科学 / 神经拓扑），并回溯 `D:\DeepSeekHarness\全部_大包\` 原典；
- 提炼不缩水的顶层【元】原理，禁止直接跳进零碎代码补丁。

## 阶段 2｜搜架构与纯数理双轮对抗（Gemini × GPT-6.2-Sol）
- 搜索工业界/开源界成熟落地骨架与参考实现，优先盘点并复用 `D:\newtype\core\` 已有 76 个轻核；
- **固定双轮纯数理对抗**（只谈纯数学公式，严禁让 GPT 谈工程架构）：
  - Round 1：GPT-6.2-Sol 攻击初版公式的奇点、退化与反例并给修正；
  - Round 2：Gemini 反攻 GPT 修正后的稀释/饥饿/边界漏洞，双方收敛出最终无奇点闭式。

## 阶段 3｜4 角色运转落地（真·Claude Code CLI 独家执笔）
- 由真实 Claude Code CLI（经本机 `18900` 网关调 `claude-sonnet-5-5`）统一执笔修改 `D:\newtype` 源码与测试；
- 严格遵守 5 条红线：
  1. 绝不修改 `core/world_facade.mjs`；
  2. 零外部 npm 依赖（`package.json` `dependencies: {}`）；
  3. 核心零相对 import（`core/`）、所有切行 `.split(/\r?\n/)`、`SWALLOWED_CATCH === 0`；
  4. 新增模块必须**真接进生产入口（`proxy.mjs` / `cli.mjs` / 微内核）**并通过真实 HTTP/CLI 调用验证，严禁只写单测假闭环；
  5. 严守隐私与脱敏红线（不把任何密钥、Token、隐私文件带入交付包）。

## 阶段 4｜顶级架构师审查（AWS AI-DLC × BMAD × OpenSpec）
- 在独立隔离目录 `D:\newtype_architect_studio\` 借助 AWS AI-DLC Architect + BMAD Brownfield + OpenSpec 规格契约，对照 `NewType_全量思想理论与工程架构总纲_v3.txt` 审查是否存在大块断层或新孤岛。

## 阶段 5｜刻薄独立抓 Bug（无笼 DeepSeek）
- 将新增/改动源码与真实调用日志喂给独立无笼 DeepSeek（按 `.coderabbit.yaml` assertive 规则）狠狠挑刺；
- 凡揪出高危/中危真 Bug，立即交回阶段 3 修清并补齐对抗回归测试。

## 阶段 6｜真实 Agent 黑盒验收 + 独立干净目录全量验真 + 推送 GitHub
- 跑真实非 mock 跨项目黑盒评测（白鹭 / 青鸾 / Promptfoo / `npm run bench:load` 并发压测）；
- 打包 `D:\newtype_release.tar.gz`，解压到全新随机临时目录跑通全部 4 道卡点：
  1. `npm test`（`0 fail`, `0 skip`）
  2. `npm run audit:arch`（`exit 0`）
  3. `npm run bench:load`（`exit 0`）
  4. `npm run bench:ab`（`exit 0`）
- 零泄漏同步至 `D:\newtype_github_pub` 并推送 `main` 与 `v1.0.0` 到 GitHub，实查云端 GitHub Actions CI 状态确认转绿。
