# NewType 4-Role × 控制论防复发研发流水线（固化 SOP v5）

> 本流程永久固定用于 NewType 全部演进与升级。核心铁律：**规则不是文章，是进默认门禁的可执行世界状态断言**（`rules/RULES.md` + `rules/CONTROL_THEORY_RULES.md` + `BUGLOG.yaml` + `gates/{l0,l1,l2}`）；**公式必须构成「观测 → 估计 → 控制律 → 执行器 → 反馈 → 回写」闭环**，无执行器的一律标“估计器/视图”，不得宣称让 AI 长出手脚。
> **全体 AI 最高反古德哈特铁则**：所有参与角色（Gemini / Claude Code / GPT / DeepSeek / `.claude/agents/`）必须严格遵守 **`ANTI_GOODHART_LAWS.md`** 与 **`PROGRAMMER_IRON_LAWS.md`**（禁 Regressional / Extremal / Causal / Adversarial 四类 Goodhart；消灭七个盲区：存在性幻觉、因果盲、代理指标崇拜、局部性、增量偏执、他者缺位、批评即规格）。
> **绝对角色红线**：Claude Code CLI 是 `D:\newtype` 唯一代码与测试实现官；DeepSeek 不参与项目整理、设计或改代码（只做纯杂活 + 无长提示词的短句对抗审查）；Gemini 只负责搜理论/拆任务单/扮演用户与测试员发短问/世界状态验真。

---

## 阶段 1｜宽范围搜理论（Gemini · 首席架构与调研）
- 跨多领域检索权威元理论（AI OaK / 物理学 / 航天控制 / 拓扑与范畴论 / 认知科学），禁止缩小概念或偷换概念；
- 以「好视图形状闭合」为判据：若理论视图仍有盲区洞，继续扩大领域范围搜，直到理论形状闭合。

## 阶段 2｜搜架构与双轮纯数理对抗（Gemini × GPT-6.2-Sol × AWS AI-DLC Architect）
- 搜索工业界与开源界已验证的成熟落地骨架（附真实链接/仓库），绝不闭门造车；
- 调用 **`.claude/agents/aidlc-architect-agent.md`** + `D:\newtype_architect_studio`（`BMAD` + `OpenSpec`）定出顶层边界契约；
- 凡涉及前端界面改动，强制先调用 **`.claude/agents/ui-ux-designer.md`** 并对照 `DESIGN.md` 出稿；
- 与无笼 **GPT-6.2-Sol** 完成 **2 轮纯数理对抗辩论**（只攻数学公式的奇点、稀释、退化与停止条件，严禁问 GPT 工程架构）。

## 阶段 3｜结合全项目与《全部_大包》全量对账接线（绝不造孤岛）
- 动笔前必须实地读盘：
  1. 回溯 `D:\DeepSeekHarness\全部_大包\` 对应原典（《动子自由能》《事件流与视界》《泡理论》《公式即桥》《经验树》），确保概念同源；
  2. 扫描 `D:\newtype\` 全部既有模块与 5 大生产入口（`proxy.mjs`、`human_cockpit.mjs`、`mediator_governor.mjs`、`coder_microkernel_sources.mjs`、`cli.mjs`、`mcp_server.mjs`、`user_ui.html`、`studio_ui.html`、`workspace_ui.html`、`pack_release.mjs`），严禁只接一处、落下其余部分！

## 阶段 4｜真·Claude Code CLI 独家执笔 + 谦卑试探闭环
- 由真·Claude Code CLI（经本机 `18900` 网关调 `claude-sonnet-5-5`）统一修改 `D:\newtype` 源码与测试；
- 每一步执行「谦卑试探卡（Hypothesis Card）」：先立预期形状变化与证伪条件（禁止默认置信度 1.0）→ 实跑外部工具/测试/HTTP 拿真实回波 → 进度条严格比对（合上则推进，被证伪/停滞则立刻换路或跨刻度跃迁）；
- 死守 5 条红线：不改 `core/world_facade.mjs`、零外部 npm 依赖、`core/mediator_governor.mjs <= 175` / `core/self_calibration.mjs <= 195` / `tools/cli.mjs <= 170` / `tools/mcp_server.mjs <= 205`、`.split(/\r?\n/)`、`SWALLOWED_CATCH === 0`、测试严禁 `mtimeMs`。

## 阶段 5｜防复发门禁 + DeepSeek 短句对抗性审查（无长提示词，不预设立场）
1. **确定性世界状态门禁（0 幻觉，绝不靠嘴说）**：
   - `node gates/l0_precommit.mjs`（幽灵文档含 Markdown/YAML/JSON 与锚点、占位符、去注释白名单）；
   - `node gates/l2_release.mjs`（冻结哈希 + `FROZEN_UPDATE=1` 逃生口强绑 `open` P1/P2 BUGLOG + 冻结 P1/P2 债无条件/普通模式拦截 + 行数上限）；
   - `node gates/l1_ci.mjs`（L0 + L2 + 递归 `tests/regression/**/*.test.mjs`）；
   - `npm run audit:arch` + `npx --yes knip --directory D:\newtype`；
2. **DeepSeek 短句对抗性审查环节（`tools/ds_audit_cycle.mjs` · 删除长提示词，只扮演用户与测试员，不预设立场）**：
   - **前置清空**：不传任何 `system prompt` 长文，绝不预设结论、绝不命令 DS 怎么修 Bug；**DS 只接受短的、明确的话**；
   - **第 1 问（扮演测试员 · 全量查真问题）**：`读全部代码，按功能和模块分类，从最全面的角度查出真实问题。`
   - **第 2 问（扮演用户 · 追问控制律与执行器）**：`哪些公式真连到了执行器（改工具/参数/拦截），哪些只是输出文本或打分？`
   - **第 3 问（扮演用户 · 揭露开发者 AI 毛病 + 自省立规）**：`刚才你哪里查漏了或没听懂？开发者 AI 暴露了什么毛病？给自己和开发者各立 1 条短规则。`
   - **自动闭环（`tools/auto_audit_fix_loop.mjs`）**：把 DS 揪出的真问题交回 **Claude Code CLI** 专职修彻底、写「父提交红 / 修后绿」回归测试、更新 `BUGLOG.yaml` 与铁则，下一轮**彻底清空上下文**继续短句对抗，直到零确定 Bug！
3. **专业审查 Agent 辅助（按需触发）**：`.claude/agents/aidlc-architect-agent.md`、`.claude/agents/aidlc-architecture-reviewer-agent.md`、`.claude/agents/ui-ux-designer.md`（前端配 `.claude/skills/ui-ux-pro-max/SKILL.md`）、`.claude/agents/adversarial-bug-hunter.md`、`.claude/agents/component-effect-auditor.md`、`.claude/agents/strict-bug-hunter.md`；
4. **云端 PR 自动审查**：GitHub 侧由 `.coderabbit.yaml`（CodeRabbit）兜底复核。

## 阶段 6｜全自动发布门禁验真（`tools/release_gate.mjs --push`）+ 双仓同步
- 严禁手动拼命令推送，统一执行 `node tools/release_gate.mjs --push --commit-msg "..."` 自动完成：
  1. 打包 `D:\newtype_release.tar.gz` → 解压到全新随机空目录；
  2. 世界状态强检（`AUDITOR_CHARTER_V1.md`、`PROGRAMMER_IRON_LAWS.md`、`ANTI_GOODHART_LAWS.md`、`BUGLOG.yaml`、`package.json`、`gates/*` 全部存在非空）；
  3. 依次跑通：`node gates/l0_precommit.mjs` → `node gates/l2_release.mjs` → `npm run audit:arch` → `npm run bench:load` → `npm test`（`0 fail`）→ `npm run bench:ab`；
  4. 校验 `git ls-files` 后推送 `D:\newtype_github_pub` 到 GitHub `wiwospsla/newtype`（`main` + `v1.0.0`），并同步词级清理刷新纯净版 `D:\newtype_clean_release\newtype`（保护三大规则文档完整）。
