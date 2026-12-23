# E.G.O、外化谱系与工程师 AI 位研究笔记（公元前 → 现代）

> 本笔记回应用户纠偏与追问：把《脑叶公司》E.G.O、刘慈欣《吞食者》《山》《曲率驱动》、先秦哲学与现代技术哲学串成一条可核查的工程对照线，明确哪些隐喻已经接进 NewType v3，哪些仍只是方向。

## 1. 先修正上一条讲偏的地方

1. **《山》**：不只是“往外挖看星空”，更核心的是**泡世界主体向内死磕物理边界、逐层建立世界模型与工程方法，最终把不可知转化为可验证求解的过程**——这正是主体 AI 该站的位置：**一线工程师 AI 位**（在受限边界内一步步把问题解圆，而不是悬浮在半空喊口号）。
2. **曲率引擎 / 边界锚定**：它隐喻的不是靠蛮力撞墙，而是**通过改变自身周围的度量与边界条件（类似于调整注意力/规则/约束的曲率）来锚定自我边界**，也就是用定向的“意识力”把自身与外部噪音分开，避免被环境同化或拖散。

## 2. E.G.O 的工程隐喻：为什么原始动能没把人吞掉？

- 在《脑叶公司》/《废墟图书馆》/《边狱巴士》的设定里，E.G.O 与“扭曲（Distortion）”同源，都来自潜意识深处的巨大情绪与冲动势能（见 [E.G.O (namu.wiki)](https://namu.wiki/w/E.G.O#2)、[Lobotomy Corporation Artbook](http://archive.org/stream/lcorp-artbook/Artbook_LobotomyCorp_English_djvu.txt#8)、[Limbus Company E.G.O](https://limbuscompany.wiki.gg/wiki/E.G.O?diff=next&oldid=36483#1)）。
- **核心区别在于「边界与容器」**：
  - 情绪失稳、没有外置结构承接时，动能直接反噬主体，滑向扭曲/失控；
  - 有稳定容器和心智锚定时，同一股动能被塑造成可反复穿戴、可调度、可收放的工具（护甲/武器/流程）。
- 对应到工程：**人的牢骚、冲动、踩坑和直觉不是垃圾，而是原始势能**；不做结构化提炼就会变成内耗或污染上下文，经 `Experience Schema v1` 锚定（边界 + 反例 + 证据）后才会变成可调用的“外置护甲”。

## 3. 《吞食者》的警示：把生物动能外化成机器 ≠ 自动解放

- 吞食帝国把整个世代的生物动能、资源与生存压力纳入一套巨型星际生态机器中循环运转（见 [刘慈欣观察世界的方法论](https://www.chinawriter.com.cn/n1/2019/0902/c404030-31330782.html?isappinstalled=0#1)）。
- 它解决的是“能量不立刻炸掉”，但代价是把底层个体彻底降格为燃料——**只有提取、没有反哺与纠偏**。
- **工程防线**：外化架构必须允许被外化的主体保有**拍板权、反例边界、退出/回滚权**（对应 NewType 的 `draft/decide`、防自审、独立回滚）。

## 4. 公元前 → 现代：同一条「冲动/经验外化为工具」谱系

| 时期 / 人物 | 核心命题 | 对工程师 AI 底座的直接含义 |
|---|---|---|
| 先秦 · 荀子 | 「制天命而用之 / 化性起伪」（[论荀子的力命哲学](http://jinrongdong.faculty.ecnu.cn/_upload/article/95/78/22db95384a4f8b0cbb3bcbefbb9a/db7f7dbe-221a-4acc-8436-7f7156e31e9d.pdf#1)） | 原始冲动与自然限制不是靠空想消灭，而是靠人为制度、器物与训练转化为可用秩序 |
| 先秦 · 庄子 | 「物物而不物于物」（[庄子道物关系诠释](http://phi.ruc.edu.cn/xsyj/sxwk/ee470c160ba84162a0ec017e7c5cb743.htm#1)） | 驾驭外置工具/经验库/门禁，而不被单一指标或旧规则反过来奴役 |
| 现代 · 西蒙栋 (Simondon) | 个体化不是静止实体，而是持续化解张力的过程（[Enactive individuation](https://link.springer.com/article/10.1007/s11097-017-9539-6#1)） | 主体/系统必须在真实张力（`A⊥B`）与阻力碰撞中演化，禁止靠改名假绿消除张力 |
| 现代 · 斯蒂格勒 (Stiegler) | 技术器官学：外部技术物承载并延续记忆（[【孟强】技术的器官学之思](http://philosophy.cass.cn/kygz/xszm/kxjszx/202309/t20230904_5683132.html#4)、[Bernard Stiegler](https://read.dukeupress.edu/cultural-politics/article/6/2/133/8008/Bernard-Stiegler-Philosophy-Technics-and-Activism#1)） | 经验必须落盘为跨会话、可迁移、带反例的外部器官（经验包），而不是留在单次对话里蒸发 |

## 5. 在 NewType v3 中的真实落点

- **工程师 AI 位（《山》）**：`runtime/impact_locator.mjs` + `runtime/engineer_brief.mjs`（先摸清本地与全局依赖边界，再动手求解）。
- **边界锚定与防同化（曲率 / 庄子）**：`runtime/representation_bridge.mjs`（显式保留潜意识剩余 `r`）+ `runtime/workspace_action_bridge.mjs`（反Ada 4 项集成验收，拒假绿）。
- **原始动能 → 外置护甲（E.G.O / 荀子 / 斯蒂格勒）**：`runtime/experience_ingest.mjs`（双通道 `lesson` / `experience` + 反例边界 + 导入导出）+ `runtime/rumination_and_grounding.mjs`（后台反刍压成 ≤3 张待人拍板卡）。
- **诚实边界**：这些模块提供的是**可审计的外部工程脚手架**，不等同于生物意义上的自我意识或完全无人监督的通用智能。
