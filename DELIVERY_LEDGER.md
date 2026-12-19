# NewType v3 唯一交付簿与现场债清缴单（DELIVERY_LEDGER.md）

> 依据：《NewType 动态制度与防石山总纲（完整重写版）》第六条、第八条、第三十条。
> 原则：无簿不得动工；每轮必附现场债清缴单；六否决（`gates/institution_gate.mjs`）任一命中整轮否决。

## 当前轮次：Phase 1 · 制度监察融核与 7 项违纪清缴

### 一、主链路与责任边界
- **主入口**：`adapters/http.mjs`（`/` + `/api/*` + `/v1/*`）、`adapters/mcp/registry.mjs`（27 MCP）、`runtime/facade.mjs`（业务门面）
- **掌印（统筹施工）**：Gemini + Claude Code
- **独立监察（核验签发）**：GPT-6.3（`gpt-6.3-astra`）
- **最高宪制**：`NewType_动态制度总纲_完整重写版.txt` + `gates/institution_gate.mjs`（都察院总监察门禁）

### 二、当前实测违纪与现场债清缴单（来源：`data/institution_gate_red_baseline.log`）

| 编号 | 类别 | 违纪文件 | 实测问题 | 预期销账动作 | 状态 |
|---|---|---|---|---|---|
| **DEBT-01** | VETO-1 真孤儿 | `runtime/behavior.mjs` | 写了五心自省与 5 级秩序，却从未被主入口 `facade.mjs` 导入调用！ | 接入 `facade.mjs` `runTask` 真实落子前自省链，删之即报错 | 待销 |
| **DEBT-02** | VETO-2 自证循环 | `kernel/pipeline.mjs` + `kernel/commit.mjs` | `pipeline.mjs:177` 传 `gateAllow: true`，`commit.mjs:51` 信任布尔值 | 落 `kernel/capability.mjs` 独立 HMAC Permit 验签，废弃 `gateAllow: true` | 待销 |
| **DEBT-03** | VETO-3 静默兜底 | `adapters/bridge.mjs` | 缺 `action.type` 静默成 `'unknown'` | 前置勘合强校验，缺 `action.type` 显式拒收 `INVALID_ACTION_TYPE` | 待销 |
| **DEBT-04** | VETO-4 账本断链 | `kernel/journal.mjs` | 落盘无链式 `event_seal`，读回不逐行防篡改复算 | `events` 表新增 `event_seal` 链式哈希，读回逐行复算，篡改立报 `JOURNAL_SEAL_BROKEN` | 待销 |
| **DEBT-05** | VETO-5 硬编码旁路 | `kernel/pipeline.mjs` | `pipeline.mjs:118` 写死 `residual: []` 与提交层分裂 | 改为真实继承历史 `openResiduals` + 本次 `residualAdd/Resolve` | 待销 |
| **DEBT-06** | VETO-5 假常量陪跑 | `runtime/facade.mjs` | `facade.mjs:96–99` 九维提供器统一填 `rawValue:1, P:0.8, C:0.8` | 改为由项目真实快照状态与事件计数动态计算各维信号 | 待销 |
| **DEBT-07** | 现场并发债 | `tests/m10_*.mjs` & `tests/m11_*.mjs` | 全量并发跑 3 个 Edge 时退出清理偶发 Windows `rmSync EPERM` | 隔离独立 Edge 临时配置目录并等待进程树完全释放后清理，连续两轮全绿 | 待销 |
| **DEBT-08** | 历史行为等价债 | `contracts/inventory/{core91,app99}.json` | 86/91 旧核 + 95/99 旧应用仅登记归属未验行为等价 | 随 Phase 1–4 逐批真迁、归并或正式修例退役 | 长期跟踪 |
