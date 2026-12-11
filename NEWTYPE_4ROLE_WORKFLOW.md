# NewType 4-Role × 全高压审计官联合门禁研发流水线（固化 SOP v4）

> 本流程永久固定用于 NewType 全部演进与升级。核心铁律：**禁止一开始自认绝对正确**，每一层都走「进度条式谦卑试探 → 预期与实测形状比对 → 证伪自动扩搜/换工具/跨刻度跃迁 → 合上再进下一层」，且**必须过全套 6 位专业审计官 + 确定性铁锤联合高压门禁**。
> **全体 AI 最高反古德哈特铁则**：所有参与角色（Gemini / Claude Code / GPT / DeepSeek / 全部 `.claude/agents/` 审查官）必须严格遵守 **`ANTI_GOODHART_LAWS.md`**（禁 Regressional / Extremal / Causal / Adversarial 四类 Goodhart；80% 逐行读函数体与构造可执行反例、20% 写报告；强制维护已读/未读账本；异常优先不搞结论先行；绝不把报告长度、表格或自检绿灯当真完成）！
> **绝对角色红线**：DeepSeek 不参与项目内容整理、架构设计或代码修改（只负责安装软件、打包上传类纯杂活与极简三步循环独立审计）；项目整理、研究与统筹由 Gemini 或 Claude Code 亲自负责。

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

## 阶段 5｜全套 6 位高压审计官联合过堂（确定性铁锤 + 专业审查 Agent，缺一不可！）
1. **确定性机器审计官（0 幻觉，绝不靠嘴说）**：
   - `npm run audit:arch`（含 `callGraphAudit` 抓孤儿模块、反向依赖、静默吞错、硬编码路径）；
   - `npx --yes knip --directory D:\newtype`（零依赖外置扫描未使用文件与死导出，严防“写了一堆却接不上”）；
2. **AWS AI-DLC 架构师与架构审查官（2 位）**：`.claude/agents/aidlc-architect-agent.md` + `.claude/agents/aidlc-architecture-reviewer-agent.md`；
3. **专业 UI/UX 设计师审查官（涉及前端必过）**：`.claude/agents/ui-ux-designer.md` + `.claude/skills/ui-ux-pro-max/SKILL.md`；
4. **开源对抗排 Bug 审计官（`codexstar69/bug-hunter`）**：`.claude/agents/adversarial-bug-hunter.md`；
5. **部件实效与变异审计官（专查各部分真起作用、防假接线与空壳）**：`.claude/agents/component-effect-auditor.md`；
6. **零情面地基排 Bug 师 + 独立无笼 DeepSeek 刻薄审查官**：`.claude/agents/strict-bug-hunter.md` + 无笼 DeepSeek（按 `.coderabbit.yaml` assertive 规则）双路挑刺，**强制核查每项新认知/世界模型能力是否输出明确可执行动作信号（`whatToDo / whichTool / expectedBehavior / injectPrompt`）并真喂进 AI 热路径（`coder_microkernel_sources.mjs` `INJECT_STEP`），只吐数字不驱动 AI 行为一律判高危退回修彻底**！
   - **DeepSeek 审计自进化循环流程（永久固化）**：
     1. **清爽起手**：清空除铁则（`AUDITOR_CHARTER_V1.md`）之外的一切提示词，**分析全部代码，每次都读全部代码，然后按照功能分类和模块分类指定各自最全面的角度查**；
     2. **强制自省**：审完后立刻追问 DS——“反思你这一轮审计哪里做错了”；
     3. **双边立规**：让 DS 分别给自己（审计官）和给开发者（Gemini/Claude）提新规则，并入 `AUDITOR_CHARTER_V1.md` / `PROGRAMMER_IRON_LAWS.md` 与 `data/experiences_data.json`；
     4. **清空重来**：按揪出的确定函数级 Bug 全部修彻底并补“修前必红、修后必绿”回归测试，下一轮**彻底清空上下文，只带更新后的铁则**再次开审，循环直到真正无 Bug！
   - **审查沉淀铁律**：每次 DeepSeek 审计官揪出的真实缺点、Bug 与审计步骤，修彻底的同时**必须蒸馏为结构化经验写入 `data/experiences_data.json`**，防止同类架构债复发！
   - **审计直至无 Bug 闭环铁律（Audit-Until-Zero-Bugs，严禁问用户“要不要修”、严禁滑轨压线敷衍！）**：只要任意审计官（无笼 DeepSeek 三步循环审计官 / 部件实效审计官 / `audit:arch` / `tools/playbook_audit.mjs`）揪出 P0、高危或中危真 Bug / 假通电 / 盲区，**必须自动进入「修彻底 → 补对抗测试 → 记入经验 → 重新原样复审」循环，直到真正无 Bug 才允许结单汇报！**
7. **云端 PR 自动审查**：GitHub 侧由 `.coderabbit.yaml`（CodeRabbit）兜底复核。

## 阶段 6｜真实黑盒与混沌压测 + 独立干净目录全量验真 + 推送 GitHub
- 跑通 6 关全仓混沌压测（`tests/full_repo_chaos_stress.test.mjs`）、多模态大工程施工前全链路实测（`tests/multimodal_mega_project_e2e.test.mjs`）与在线活端口 `18910` 实测全部端点 `HTTP 200 OK`；
- 打包 `D:\newtype_release.tar.gz`，解压到全新随机临时目录跑通全部 4 道卡点：
  1. `npm test`（`0 fail`, `0 skip`）
  2. `npm run audit:arch`（`exit 0`）
  3. `npm run bench:load`（`exit 0`）
  4. `npm run bench:ab`（`exit 0`）
- 零红线泄漏同步至 `D:\newtype_github_pub` 并推送 `main` 与 `v1.0.0` 到 GitHub `wiwospsla/newtype`，实查云端 GitHub Actions CI 状态确认转绿。
