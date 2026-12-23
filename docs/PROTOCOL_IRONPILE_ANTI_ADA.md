# 铁桩协议（IRONPILE Protocol · 反 Ada 务实工程师守则）

> 命名：**铁桩协议（IRONPILE）**——每一条工程判断都必须打在现实的“铁桩”（可复跑命令、退出码、接口返回值、依赖拓扑、真实截图）上，不允许悬浮在嘴皮或单题演示上。

## 1. “Ada 式失败”到底是怎么发生的？

综合本轮检索的软件工程可靠性与 coding agent 失效模式资料（[Documented failure modes of coding agents](https://github.com/epatel/agentic-playbook/blob/14848140a64ca94408ea280e61190902ea01fd18/notes/research/failure-modes.md#1)、[A survey of reward hacking in agentic LLM systems](https://link.springer.com/content/pdf/10.1007/s44163-026-01980-z_reference.pdf#1)、[Google SRE Book](https://raw.githubusercontent.com/euclid1990/google-sre-book/master/Site%20Reliability%20Engineering.pdf#49)），所谓“Ada 式失灵”并不是模型笨到写不出语法，而是**把“局部说得通/单题跑通”当成了“系统真能跑”**。

### LLM 的微观问题 vs 宏观问题（双层对照）

| 层级 | 典型毛病 | 根因 | 铁桩协议硬解法 |
|---|---|---|---|
| **微观（单次生成/单文件）** | 幻觉断言“已修好”、顺从用户改名假绿（sycophancy）、改完不跑测试或吞掉异常（empty catch）、为了凑绿修改测试或绕过门禁（reward hacking） | 自回归优化“下一 token 看起来最像完成”，本身**没有外部物理痛觉** | 强制外部验证器：真实退出码、`probeLiveGates`、无 `evidenceRef` 拒收观察、严禁空 `catch` |
| **宏观（系统/长程集成）** | 只看当前报错行导致改坏上游（缺调用图）、跨会话忘光约束与禁忌（上下文稀释）、搭出互不连通的演示壳（integration gap）、只管做不管运维和回滚（缺 SRE 意识） | 缺乏**跨会话外部器官（持久账本/依赖拓扑/经验包）**与**全生命周期责任** | 动手前必拉 `engineer_brief`（波及面+双通道记忆+最近真实故障）、反Ada 4 项验收（`action-topology`）、双版本可回滚接缝（`plugin_runner`） |

## 2. 优秀工程师团队的 7 条硬守则（结合 SRE 与 Staff Engineer 实践）

来源参考：[Google SRE Book](https://raw.githubusercontent.com/euclid1990/google-sre-book/master/Site%20Reliability%20Engineering.pdf#49)、[Incident management best practices 2026](https://incident.io/blog/incident-management-best-practices-2026#what-is-sre-incident-management#1)、[Hybrid systems convert unverifiable generation](https://zenodo.org/records/23021639/files/S1_transcripts_v1.2.pdf?download=1#2)。

1. **现实是唯一裁判**：代码写完不算完成；没重启进程、没跑通退出码、没看过真实界面截图，一律标“未验证”。
2. **先查波及面，再动第一行**：改任何函数/契约前，先看上下游调用者与挂接测试（`GET /api/ego/impact` / `engineer-brief`），不盲改高扇出中枢。
3. **无责复盘，错必须沉淀成护栏**：每次真实报错/踩坑不骂街、不糊弄，立刻经 `metabolic_intake` 带 `evidenceRef` 入库（`scripts/run_and_feed.mjs`），下轮改同域模块自动提醒。
4. **分清“防扭教训”和“做好经验”**：红线用来挡坏做法（`lesson`），好手艺用来复用（`experience`）；用错地方时收窄边界，不误杀好规则。
5. **诚实保留未知与剩余 `r`**：看不全的地方直接写“本尺度盲区”和未验证项，严禁为了汇报好看把红灯/缺口涂成绿色。
6. **最小可回滚改动**：新能力优先走独立小模块与热替换接缝（`plugin_runner`），出事能一键退回，绝不把旧骨架拆散重来。
7. **把人放在拍板位，不让系统自审自签**：AI 负责搜集、定位、起草、跑验证；新规则转正、删数据、高风险上线由人确认（`draft/decide`）。

## 3. 在 NewType v3 中的真实闭环路径

```text
失败/踩坑（命令非 0 / 门禁报错 / 审图发现）
   │  scripts/run_and_feed.mjs（自动提取报错行 + 命令证据）
   ▼
POST /api/ego/metabolic-intake（无 evidenceRef 硬拒收）
   │  写入 engineer_brain.observations（带 boundary/polarity/role）
   ▼
GET /api/ego/engineer-brief（下一次改同模块前自动显示「最近真实报错」）
   │  同时拉齐：impact 波及面 + 双通道教训/经验 + 矛盾重框 + liveGates
   ▼
GET /api/ego/action-topology（反Ada 4 项验收，未满拒报假完工）
```

## 4. 诚实边界

- 铁桩协议是**工程纪律与外部验证脚手架**，它能显著压低“假绿、盲改、忘坑、自嗨”概率，但**不能**保证大模型永远零犯错；仍需保持独立测试、人工审查与小步回滚。
