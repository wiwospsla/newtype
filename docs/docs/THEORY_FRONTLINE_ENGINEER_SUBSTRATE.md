# 一线工程师底座与无门槛经验迁移研究笔记

> 整理目的：把本轮检索到的真实研究与 NewType v3 现有底座（`experience_schema.json`、`scoped_learning_loop.mjs`、`contradiction_reframer.mjs`、`plugin_runner.mjs`、`live_gate_probe.mjs`）对齐，只写能落成代码与验证的结论。

## 1. 为什么单点 AI 仍不是一线工程师？

检索文献与工程复盘指向同一条断层：
- **单点测试 ≠ 现场整合**：企业与工业部署中，只靠 SOP 或单题基准跑通的智能体在真实环境里大量失效，核心缺口不是模型不会写单段代码，而是缺乏隐性经验（tacit knowledge）与现场摩擦约束（[The Tacit Knowledge Gap](https://agentmarketcap.ai/blog/2026/04/06/tacit-knowledge-gap-enterprise-agents-interloom-seed#1)、[Why Your SOP Isn't Enough](https://beam.ai/agentic-insights/why-sop-not-enough-ai-agent#1)）。
- **语言模型不能包办一切确定性环节**：应把规则校验、边界门禁、状态守恒、回滚隔离交给外部确定性机制，模型只在语义理解与候选生成层发力（[Position: Avoid Overstretching LLMs for every Enterprise Task](https://ar5iv.labs.arxiv.org/html/2605.09365#3)）。
- **现实是最终验证器**：软件工程与现场运维里的“完成”必须来自真实运行、退出码、截图/像素/硬件反馈，而不是模型自报“我改好了”（[Reality Is the Final Verifier](https://www.semanticscholar.org/reader/78658443c0bc5d9138c50f1b6536c338987bfdc4#3)）。

## 2. 通用无门槛经验底座的三条结构要求

1. **双通道分离（`polarity`）**：
   - **`lesson`（负向教训 / 防扭）**：标记“哪些做法会炸、哪些捷径禁止走”，对应防踩坑与红线门禁。
   - **`experience`（正向经验 / 做好）**：标记“可复用的手艺、操作顺序、验证动作”，对应技能与流程复用。
   - 参考：[APEX-EM](https://huggingface.org/papers/2603.29093#1)、[EffectMem](https://aclanthology.org/2026.findings-emnlp.859.pdf#1)。
2. **三层视角分层（`role`）**：
   - **`human_engineer`（全局掌控）**：架构拓扑、跨部件咬合顺序、不可逆物理/持久层摩擦（如 [GS Caltex 制造隐性知识 AI](https://www.venturesquare.net/en/1115983#1) 把老师傅经验挂到具体设备节点）。
   - **`operator`（现场操作）**：界面布局、交互手感、排障快捷键、人话说明。
   - **`agent`（工具纪律）**：代理透传、密钥不入库、证据门禁、防过早闭合。
3. **无门槛迁移（`newtype.experience_pack.v1`）**：
   - 经验必须连同 `boundary`（作用域）、`triggers`（触发词）、`counterexamples`（何时**不能**套用）和 `evidenceRef`（可追溯证据）一起打包导出/导入。
   - 跨项目/跨机器导入时，经严格校验拒收模糊牢骚，并用 `WRONG_CONTEXT_NOT_RULE_FLAW` 收窄边界而非删除好经验。

## 3. 在 NewType v3 中的对应落点

| 原则 | 已落地模块 | 验证入口 |
|---|---|---|
| 经验/教训双通道 + 三层角色 | `contracts/experience_schema.json`、`runtime/scoped_learning_loop.mjs` | `GET /api/ego/learning-loop?polarity=&role=` |
| 无门槛经验包导入导出 | `runtime/experience_ingest.mjs`、`runtime/learning_spine.mjs` | `GET /api/ego/learning-export`、`POST /api/ego/learning-import` |
| 外部插件热替换与回滚接缝 | `runtime/plugin_runner.mjs` | `GET /api/plugins/seam-check`、`tests/l4_disk_plugin_seam.test.mjs` |
| 现实静态门禁（反假绿） | `runtime/live_gate_probe.mjs` | `GET /api/ego/ladder`、`GET /api/ego/representation` |
| 矛盾四分离跳出框架 | `runtime/contradiction_reframer.mjs` | `GET/POST /api/ego/reframe` |

## 4. 边界声明

- 本底座解决的是**经验结构化存储、作用域召回、无门槛迁移、边界门禁与现实证据验真**；它**不是**无人监督 AGI，也不替代一线工程师或操作员对物理现场与业务目标的最终拍板。
