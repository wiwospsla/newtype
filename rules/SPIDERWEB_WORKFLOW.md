# NewType 立体拓扑蛛网工作流（全局/个体灵活排屎山与演化 SOP）

> 核心理念：蛛网既是**全局结构**（405 个 8 类异构可动节点、1,476 条跨类边、泡内/泡壁切分、外侧流速场），也是**个体器官**（任意点 × 过程伸出 4 向触觉蛛丝、5-Mode 自翻译与全量自由外接肢体）。

## 五步实战排查与演化流程（按序执行，绝不跳过）

### 第 1 步｜外侧测流速：定「先治泡壁还是先治泡内」
```bash
node D:\newtype_exoskeleton\cli.mjs flow --root D:\newtype --data-dir D:\newtype\data --json
```
- `HIGH_TURBULENCE` / `BOUNDARY_SURGE` → 先止血泡壁（UI / API / CI / 配置 / 脚本）；
- `STEADY_CURRENT` / `CALM_INTERIOR` → 顺着 `changeFlux.hotspots` 清理泡内结构债。

### 第 2 步｜全空间铺满观察哨 + 多点跳跃拨弦：抓「真孤岛 / 断弦」
```bash
node D:\newtype_exoskeleton\cli.mjs web --root D:\newtype --json
node D:\newtype\tools\shishan_scanner.mjs --pluck --hops 3 --db D:\newtype\data\shishan_index.sqlite --json
```
- 核对 `coveredRatio === 1`、`trueIslands === []`、`deadStrings === []`、`overallResonanceRatio === 1`；
- 出现断弦或真孤岛 → 先做减法删除或接入主干与测试。

### 第 3 步｜6 视角复合好视图（罗生门张力）：按毒度排序开刀
```bash
node D:\newtype_exoskeleton\cli.mjs global-view --root D:\newtype --json
```
- 严格按复合张力优先级从高到低处理：
  1. `Priority 4: FREEDOM_VS_GUARD_TENSION`（删工具截肢 × 耦合冲突）
  2. `Priority 3: CLAIM_VS_REALITY_TENSION`（文档吹牛 × 现实脱节）
  3. `Priority 2: DEAD_BLOAT_TENSION`（零调用导出 × 重复 helper × 静默吞错）
  4. `Priority 1: MULTI_VIEW_TENSION`（其余跨视角冲突）

### 第 4 步｜动刀前单点触觉 + 中心调节器：锁死影响面防越想越傻
```bash
node D:\newtype_exoskeleton\cli.mjs touch --root D:\newtype --point <目标节点> --json
node D:\newtype_exoskeleton\cli.mjs adjust --root D:\newtype --node <目标节点> --json
```
- 必读 3 项再动手：`membrane`（泡内/泡壁位置与邻居）、`directRing` + `secondaryRing`（1 跳/2 跳跨类牵连）、`rebalanceActions`（≤3 步有界动作）+ `requiredVerifyCommands`（精确验真命令）。

### 第 5 步｜Claude Code 专职执行 → 二阶后果自动续跑 → 发布门禁收口
```bash
node D:\newtype\tools\auto_audit_fix_loop.mjs --files <改动文件> --follow-consequences --max-rounds 2
node D:\newtype\tools\release_gate.mjs --push --commit-msg "<清晰提交信息>"
```
- 任何代码与测试修改由真 Claude Code CLI 专职完成；
- 经 `release_gate.mjs --push` 在全新随机干净目录跑通 L0 / L2 / `audit:arch` / `bench:load` / `npm test` / `bench:ab` 后同步双仓。
