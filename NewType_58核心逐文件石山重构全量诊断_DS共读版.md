# 《NewType v3 全部 58 个 Core 逐文件对照 Lore 石山重构全量诊断（DS 八批完整 58/58 合订版）》



---

# 批次 1：kernel (前 7)

# kernel (14 files) 逐行对照 Lore 的石山重构诊断

---

## 1. `kernel/audit_seal_chain.mjs` (47L | in=1 | facade.mjs)

**真实作用与现状定位**
- 只做一件事：append-only 的 hash 链 seal 日志，`verifySealedLog()` 回读全表重算 sha256。
- **in=1，调用者只有 `runtime/facade.mjs`**。它在整条 pipeline 里挂的位置非常窄——只有 `pipeline.mjs` 尾部那一句 `deps.sealChannel?.appendSeal({ table: 'gate_verdict', ... })` 落到这里。
- 现状是**恰好挂在犄角旮旯里的门神**：它记的是"gate_verdict"这一张表，但 `commit.mjs` 里真正的 sealed 事务日志（`appendEvent` + `computeSeal`）已经自己走 `journal.mjs` 了。**两个 seal 体系（audit_seal_chain + journal 的 event_seal）语义上有重叠，但没有对齐**。

**被 Gemini 想简单的地方**
- 这里被当成"就一个 append-only 日志"，但它其实是 Lore 里**"好视图的交叠相容判据"**的最直接载体：链式 sha + seq 连续，就是层论 cocycle condition 的最糙实现——**任一节点被改，prevSeal 与 seal 立刻失联**。这就是"交叠处相容性"的物理保证。
- 它可以动态承担：**包住整条 pipeline 的每一个 stage**（decode 前走一次 seal，plan 走一次，commit 走一次，outbound 走一次），而不只是「gate_verdict」这一张表——那才叫"全链路视图交叠的 cocycle 检查"。现在它只 seal 了 gate 的一个瞬间，等于**一条本可以沿全生命周期咬合 sutured 的边被裁成了单点**。

**石山重构建议：【扶正到主干 + 动态延伸扩展】**
- 保留 hard-edge（append-only + hash chain 不可改），但把它**从"gate_verdict 专属"抬升成整条 pipeline 的 seal scheduler**：每个 stage（decode→boundary→guard→plan→lens→tree→envelope→proof→outbound→commit→seal）都向它 append 一条 `{stage, digest, prevSeal}`。
- 与 `journal.mjs` 的 event_seal 不是"二选一"，而是**分工**：journal 保 sealed 提交链（写世界）；audit_seal_chain 保"读→算→证→投"的整段探索链（读世界）。**合成一条双分录的"世界侧 seal"**，直接插进 Lore「环 5 世界照见 + 快照沉淀」的位置，而不是现在这样只剩 gate 一个点。

---

## 2. `kernel/boundary_codec.mjs` (114L | in=3 | pipeline, facade, topology_tour_inspector)

**真实作用与现状定位**
- 四个函数群：inbound forgery 拒绝（`FORGED_KEYS=['verified','authority','gate','gateAllow']`）、outbound 递归 strip gate + 三元校验（`encodeOutbound` 会把 `forbiddenKeys` 连同其 value 一起扫出来防止偷运）、raw stone store（`putRawStone` + `deepFreeze` + sha256 + version）、`foldSpace`/`expandSpace` 递归折叠+展开。
- **in=3，但每一个调用都非常重**（pipeline 的 decodeStage/boundaryStage/outbound）。属于"从主干被流放到一个角落文件里，只是因为文件夹叫 kernel"。
- `foldSpace` 有个硬伤：**它把父层的 `rawPayload` 折叠成 `rawRef` 后，展开时是递归重建；一旦 `rawStore` 里 rawId 缺失或 sha256 不匹配，整个 `expandSpace` 直接 fail**。这是"边=礁石、体=海"里被漏掉的一条：**边界的可用性依赖外部海（rawStore）**，但整个文件没有任何"探测性探查缺失边界"的入口——它只会 fail。

**被 Gemini 想简单的地方**
- 它被当成"编解码 + 防伪造"，但 Lore 里对应的是**"好视图交叠处的 foregery 检测 = cocycle 破裂点检测"**：`FORGED_KEYS`（verified/authority/gate/gateAllow）正是"私造证据、绕过边界"的注册表，这在 Lore 里是**"非保形扩张"（non-homotopy branch）的入侵指纹**。
- `putRawStone` 里 `deepFreeze(JSON.parse(JSON.stringify(payload)))` 是**"体（stone）是不可变礁石"**的最纯净实现——但它只存、不扩。它本该可以承担**"从 raw stone 反推同伦类"**——即 `foldSpace` 把 children 展开成 rawRef 后，可以在 expand 时向 Lore「双向互喂」注入"我是从这块礁石长出来的"tag。现在这个语义完全丢在 expandSpace 里只是重建，没有注入回溯粘附记录。
- `encodeOutbound` 的 `collectForbiddenValues` 明显是为"**任何 gate/authority 值不得落入 outbound**"设计的，但它**只对 Object 值扫描、不追数组之外 typed value**（虽然内层走 `encodedViolates` 递归），且它没有把"扫描命中的违规边界"作为一次 **resistance 事件**回喂到 tree。也就是它只做 forbidden 判定，**不做失配回流**——这是 Lore「第 5 类失配碰撞」明明能做却未做的地方。

**石山重构建议：【扶正到主干 + 合并瘦身 + 动态延伸扩展】**
- `FORGED_KEYS` + `encodedViolates` 抽成公共函数，让 pipeline、contract、outbound（见 contract.mjs 里 GATE_ESCALATION_FORBIDDEN 也自成一套）**共用一套禁止清单**——现在这套判定在 `contract.mjs/verifyProofBundle` 里又重写了一遍，是重复石山。
- `foldSpace`/`expandSpace` 里加一个 **`danglingRef` 分类反馈**：返回的 fail 带上 "这是边=礁石缺失，还是体=海污染"，让上层 `guardStage` 能把它作为 `postResistance`（`fractal_tree.mjs`）事件推给旁支。这才是"发现边界缺失→失配碰撞→意图澄清"的动态闭环。
- `putRawStone` 保留 hard-edge（deep freeze + sha），但**加一个 `provenance` 字段**记录"哪次 expand 生成了它、来自哪块 parent raw stone"——即"回溯粘附链"。这条从 Lore 出发，把 rawStore 从"状态缓存"抬回"合生切面"。

---

## 3. `kernel/capability.mjs` (55L | in=2 | commit, facade)

**真实作用与现状定位**
- HMAC 签发与验证 gate permit：`digestAction`（把 eventType/subjectId/coord/patch 一起 hash）、`issueGatePermit`（带 ttl）、`verifyGatePermit`（timingSafeEqual）、`createPermitAuthority`（闭包封存 secret，只暴露 sign/verify 两个 handle）。
- 注释写了 `createMandateAuthority` 是 alias——**历史遗留**。in=2 是真的（commit 走 verifyPermit，facade 走 createPermitAuthority 生成 secret）。
- 这套是**很干净的 hard-edge**：secret 从不出闭包，permit 绑 projectId+receiptId+actionDigest+expiresAt，过期/跨 receipt 都 fail closed。**没有石山**。

**被 Gemini 想简单的地方**
- 它被当成"gate 的密码学实现"，但 Lore 里它的位置是**"外部锚 = 可证伪的物理凭证"**（Lore 环 4：外部锚 = 一条预期观测或一次可逆交错验证）。`issued permit` 就是那个「外部锚」的凭据，permitId 就应该是**可以反向映射回 exploration 的探索路径**的 id 前缀。
- 更"活"的用法：让它承担**"从 permint 反推 last 同伦类"**——即 Lore「未来完成式与探索过程互相换用」：一份已经签发的 permit 记录着"这次提交被视为已完成态"，那么它签发后可以被读回去当"这次提交是从哪条探索分支来的"的**滞留结晶**。目前 permit **没有被 journal 收录**（commit.mjs 只对 visit 校验门 field），签发完就丢了。这恰恰是**"已完成态的滞留"漏掉的一环**。

**石山重构建议：【扶正到主干 + 动态延伸扩展】**
- 保留 hard-edge 一字不动。
- **将 permitId 随 `appendSeal`/`appendEvent` 一起落盘**（在 `journal.mjs` 加一列 permit_id 或进 event_seal 的算料），这样"未来完成式 ↔ 探索过程换用"就有了物理凭证：读 permit 就回看"当初凭什么许可这么做"。
- `createMandateAuthority` 是与 `createPermitAuthority` 同实现的 alias，**可以保留作别名，也可直接去除**——现在它只是名字挂了，实际没独立语义，**退役 alias，只留 createPermitAuthority**。

---

## 4. `kernel/commit.mjs` (108L | in=1 | pipeline)

**真实作用与现状定位**
- 唯一写入口。做的事都对：`validate`、`checkGate`（拒 proposal 自带 verifyPermit callback、必须 gatePermit、验证走 injected verifyPermit）、`checkSigners`（三办公室分离）、`beginImmediate`（对 SQLITE_BUSY 做有界指数退避）、`applyInTx`（同事务内 receipt 幂等 + confirmToken 只用一次 + expectedRevision CAS + appendEvent）。
- **in=1（只有 pipeline）**是对的——它是唯一写入口，这是设计。
- 现状是**主干最硬的一段**。

**被 Gemini 想简单的地方**
- 它被当成"事务包装"，但 Lore 关系很大：
  - `expectedRevision` 的 CAS = **世界快照与非世界快照的交叠处必须相容**（层论 cocycle condition）：写的是 append-only 事件流，读的是快照，二者 revision 一致才允许提交。
  - `receiptId` 幂等 = **"已完成态的滞留"物理实现**（一份 receipt 已经过的事，不改二次）。这条属性本来可以**直接语义化成"这份 receipt 的回执就是将来回读探索的锚"**——现在它只在 journal 里当外键，没有回读接口。
  - `checkSigners` 三办公室分离 = Lore「主动推理给具象化做外部锚」——**锚的签发、封口、验明必须三方分离**。
- **最大的漏点：commit.** 完全**没有把 commit 结果回喂给 tree**。`applyInTx` 返回 `{revision}`，pipeline 就扔了。**一次成功的未来完成式结晶（commit）本该作为 `postResistance` 的"世界成功反馈"**——分支走过一遭，resistance 记录了"这条分支能走通"，供旁支阅读（`readResistances`）。现在这条完全断了，树里只有"失败反馈"，没有"成功反馈"。这就是 Lore「双向互喂」里最重要的**成功回喂通道**被掐灭了。

**石山重构建议：【扶正到主干 + 动态延伸扩展（回喂闭环）】**
- 保留 hard-edge（CAS + receipt + token + 三办公室 + 闭包 permit）。
- **在 commit 成功后，把 `{branchId, revision, receiptId, permitId}` 作为一条"世界通过"resistance 事件回喂到 `fractal_tree.resistances`**。这样在 `readResistances` 里能同时看到「旁支走不通（阻力）」和「旁支走通了（成功回喂）」——这一步就把 Lore 里「HER 后见经验重放」最核心的"成功标签"复活了。
- `permitFor`/`actionDigestOf` 这两个 helper 是为主干隐藏 secret 依赖而诞生的，保留；它清楚地把 capability 与 commit 的耦合压在极小面。

---

## 5. `kernel/contract.mjs` (156L | in=4 | commit, pipeline, behavior, facade_institution)

**真实作用与现状定位**
- 六大块：
  1. `ALLOWED_KINDS`（6 种事件，与 journal.mjs 的 reduceEvent 一一对应）
  2. `canonicalStringify` + `computeEnvelopeDigest`
  3. `assertPlainData` + `createReferenceSnapshot`（L5 root anchor，deep frozen）
  4. `createEnvelope` + `validateEnvelope` + `verifyProofBundle`
  5. `checkRawRefs`（向 rawStore 校验 sha）
  6. **`assayFreedomState`**（"自由态"内在测定，五个准则：EMPTY_CONDITIONS / INVALID_EXTERNAL_ANCHOR / MISSING_INTRINSIC_WITNESS / BROKEN_CONDITION_CHAIN / CIRCULAR_GUARANTEE_FORBIDDEN / PSEUDO_SELF_HOLDING_UNGROUNDED / ANCHOR_INVALIDATED_BY_WORLD）
- in=4，**但 `assayFreedomState` 谁在调？本批没有调用者提及**——它在本批是"挂在方法包里没人真用"。四槽里其它函数都在用，只有它空着。

**被 Gemini 想简单的地方**
- `assayFreedomState` 是 Lore「自由态」原典里最直接的一项：**五项准则（内部锚 / 内在见证 / 依赖链无非循环 / grouned+realityCoupled / worldFacts 反证）**。Lore 说"没有外部尺度、没有纠正，只做 pass/fail"。这就是**"好视图"的判据**——不是一个 view 长什么样，而是这个 view 能不能"自撑"。
- 现在它被埋得很深，pipeline 从来没用过它。这就是 Lore 里的**"能动态多处复用"被挤到犄角旮旯**的典型：
  - 它可以被 `pipeline.mjs` 的 guardStage 调用：**每个 proposal 提交前，先用 assayFreedomState 检查"这份意图是否内在圆融"**——不圆融就不进 commit。
  - 它应该是 `createReferenceSnapshot`（L5 root anchor）的**对称物**：reference_snapshot 是"根锚是什么"，freedom_state 是"根锚是否成立"。两者一起才是 Lore 的「双分录 + 锚」。
  - 它在 Lore 的「环 3 候选分化」中恰好是"三重约束的硬核版"：融贯性（grounded）、可错性（realityCoupled + invalidationRule）、可逆（条件是内部+见证非循环）。**这些条件在 assayFreedomState 里已经有了**，但**外部锚（worldFacts）可以来自探针**——也就是 `journal` 的 `queryEulerField/queryLagrangeTrajectory` 结果可以喂给它。

**石山重构建议：【扶正到主干 + 动态延伸扩展】**
- **把 `assayFreedomState` 接回 `pipeline.guardStage`**：可选校验"当前意图的自由态"，不通过就 reject，并把它作为 resistance 推给 tree。
- `worldFacts` 不应是裸对象——**让它能接受 `journal` 的查询结果**（探针照见），这就把 Lore 的「外部锚」从"静态字段"变活：`{ probe: queryEulerField(...) }` 就是一次只读探针。
- `assertPlainData` / `createReferenceSnapshot` 是 hard-edge（deep freeze + non-plain data 拒），保留。这一块是全 kernel 最净的。

---

## 6. `kernel/fractal_tree.mjs` (144L | in=3 | pipeline, facade, facade_institution)

**真实作用与现状定位**
- 两大块：**分形分支树**（extendBranch 带 ROOT_GOAL_DRIFT + GATE_ESCALATION 硬检查、revokeBranch 递归重认、listActiveBranches、postResistance/readResistances 侧向黑盘）+ **证据 DAG**（addEvidenceNode 支持 groups 的 OR/AND、groundedSet 最小不动点、retractEvidence 级联失活 + 提出 EVIDENCE_RETRACT 建议）。
- in=3，**主干的 pipeline 会走 extendBranch**，其它函数在 facade 里有零星探。
- 现状**明显是"两个功能被合在一个文件"**——树和 DAG 走了两条语义，被压在同一个文件名下。

**被 Gemini 想简单的地方**
- **树 = Lore `保真生长的分支蔓延`** 的最直接实现：ROOT_GOAL_DRIFT 硬门 + GATE_ESCALATION 硬门 = 同伦类不变 + 相容性保持。**这两个硬门是 Lore 三条判据的前两条**，它们在这里是完整的。
- **第三条：可回溯粘附** —— 现在 `extendBranch` **不检查 branch 是否真的能回溯到 root**。它信任 `branch.rootGoal === tree.rootGoal`（字段相等），但**没有强制"这条 branch 的 parent 链是否一直追溯到 root"**。这是 Lore 里"飘到别的拓扑类"的检测缺口。**该补的 `extendBranch` 里没补**。
- `postResistance`（侧向黑盘）是 Lore「第 5 类失配碰撞」+「HER 后见经验重放」的物理底座，但**被挤出主干**——pipeline 里没有一行调用它。`commit.mjs` 成功后也没有回喂（见 4）。**→ 侧向黑盘明明是 Lore 里最"活"、最该多触点复用的一块，被冷落在犄角旮旯**。
- **`addEvidenceNode` 的 groups 结构是 Lore "多义候选集分层保留"** 的骨架：一条 supportGroup 是一组前提，多组 OR = 一个证据可被多条路径支撑——这就是"被逼出来的多义不是噪声，要保留而不是坍缩"。这点是很正确的。但**它在 pipeline 里的接入很单薄**（`guardStage` 只用 `deps.dag.nodes.get(requiredEvidenceId)?.active`，只看 active 布尔，不引用 support group 结构）。

**石山重构建议：【扶正到主干 + 合并瘦身 + 动态延伸扩展】**
- **`extendBranch` 补"可回溯粘附"硬检查**：branch 必须指定 parentId 且该 parent 链要能回溯到 root（递归 isDescendantOf），否则返回 `UNATTACHED_BRANCH_FORBIDDEN`。这是 Lore 三条判据里唯一还空着的一条。
- **把 `postResistance`/`readResistances` 接到核心主干**：pipeline 在每个 guard/plan/proof 失败点都 post 一条 resistance；在 commit 成功点（见 4）也 post 一条"通过"事件。这样侧向黑盘不再是"被封存的工具"，而是"探索树自带的内存"。
- **树与 DAG 拆成两个文件**（`fractal_tree.mjs` + `evidence_dag.mjs`）——它们只是共享 "immutable 更新 + proposal 建议" 格式，语义完全独立。这是典型的"合瘦成肥"石山反例。
- `revokeBranch` 现在只把 revoked 字段置真，**没有把 revoked 事件回喂到 resistance**——被撤销的分支从未被记住为"走不通"。**应加一条 `postResistance({kind:'REVOKED', ...})`**。

---

## 7. `kernel/gradient_linker.mjs` (47L | in=1 | pipeline)

**真实作用与现状定位**
- `linkByGradients`：从 providers 里按 `servesRootGoal === true` 筛 selected，其余进 parked。带 `maxCandidatesPerProvider` / `maxTotalCandidates` 上限。`strictDataOnly` 拒绝 callback（L4 不能绕 L3）。
- `selectNonDominated`：Pareto 支配判定（全维不比、至少一维严格赢才构成支配），供 `pipeline.planStage` 用 `['P','C']` 两维。
- in=1，只 pipeline。

**被 Gemini 想简单的地方**
- 它被当成"预算过滤 + Pareto 筛"，但 Lo

---

# 批次 2：dims (前 7)

# dims/ 九文件逐行完整阅读与石山重构研判

先把本批的总体症候说在前面（这不是泛泛而谈，是从九文件的行数、import 关系、`in=` 调用数直接读出来的）：

- **九文件全在 `in=2~4` 之间，全部靠 `asXOperator()` 的模板化 run 被 `runtime/facade.mjs` 拉进统一循环**——也就是说 **dims/ 已经整体退化成"闸门流水线上的九个零件"**，每个文件真正的数学本钱（CW 胞腔、sheaf 粘附、Euler-Lagrange 双分录、Dung/FCA、位时 ATMS、Exner 输沙、Reynolds 湍流）被压成"一次性造空壳 + 一条合成 demo 指标"。
- **九文件里几乎没有一个函数把"铺点→铺线→铺边→圈面→成体"真正连起来**：S 有 `addCellPoint/Line/Face`，但 L 只从 `points` 拉边、不读 `lines/faces`；C 的 ATMS 只看 `existence_state.events`、不看 `cell`；I 只看 `topology_connectivity.graph.edges`、不看 `simple` 层。**骨架间完全不相咬**——这正是 lore 说的"非粘附割裂"。
- **好视图（交叠相容）、立体系（3-cell 层）、未来完成式（已完成态 ↔ 探索过程双向换用）在九个文件里根本没有出生地**。`E/T` 有双分录但只记 coord/subject，没有"未来完成式 → 反向回写探索树"的入口；`L.checkSheafGlue` 有交叠判据但没有被任何地方当脊柱用；`S.CellComplex` 停在 F，没有 3-cell。

下面逐文件来。

---

## 1. `dims/C.mjs`（210L｜in=3｜callers: facade / facade_helpers / mcp.registry）

### 1.1 真实作用与现状定位
- **数学骨架最重的一份**：`assertClaim / retractClaim / queryClaimsAt` 是位时（bitemporal: `validFrom/validTo` + `recordedAt/retractedAt`）ATMS；`computeDungGrounded` 是 Dung 论证理论的 grounded least fixed point；`computeFcaClosure` 是 Wille 形式概念闭包；`extractHorizon` 是视野 h / 残差 r 的守恒切分；`computePosteriorEntropy` + `computeBrierScore` 是概率度量；`computeObligationGap` 是 B(obligations) 与 P(proven) 之间的差集。
- **现状**：`in=3` 但**三处都在"当工具函数集被 imports 去用"**——`facade_helpers` 拿来当模板填充，`registry.mjs` 是 MCP 工具注册，`facade.mjs` 是统一 operator 循环。**没有任何真活路径把 ATMS 当 belief revision 脊柱在用**：`asCOperator()` 只从 `existence_state.events` 抽 `c->a->o` 三元串、`derivedFrom:[]` 全空、`now:0` 时间冻结，一条 `assertClaim` 就进 `active`。**位时 ATMS 这一大杀器的 `retractClaim` 级联、`queryClaimsAt` 的历史回放，在 operator 里一次没被调**。
- **`computeDungGrounded` / `computeFcaClosure` 全仓无外部调用**（本文件内也没被 asCOperator 调）——**文件内自给自足的孤儿函数**。
- **`extractHorizon` 的 `|h| + |r| === |s|` 守恒**只做过 `BAD_ARGS / INVALID_VISIBLE_KEY` 校验，没在任何真数据上跑；`asCOperator` 的 metrics 里也没有 horizon 相关的指标。
- **`computeObligationGap` 定义为义务 B 与已证 P 的差**——但 `asCOperator` 压根没调它，B 和 P 在运行时是空壳。

### 1.2 被 Gemini 想简单的地方
- Gemini 大概只看到"位时查询 + 熵 + Brier"就当指标层，**完全没看见这里的**`retractClaim` 级联 + `supportGroups` 合取**是保真立体化里"失配碰撞 → 撤回已结晶假设 → 沿粘附链回溯整棵探索树"的数学容器**——正是 lore 三判据里"①可回溯粘附"的动态版本。每一次 `retractClaim` 沿 `derivedFrom` 的回溯，就是"同伦保形扩张"里支朝根坍缩、回看边界粘附是否还成立。
- **`queryClaimsAt(validAt, recordedAt)` 就是"未来完成式 ↔ 探索过程双向换用"的最直接算子**：`validAt`= 已结晶态的某刻，`recordedAt`= 当时从走探索路能知道多少。**这不是审计查询——它就是 HER（Hindsight Experience Replay）的位时直译**：把失败轨迹按"当时能知道多少"重新贴标。
- **`extractHorizon` 的 h/r 守恒，是"边是礁石体是海"的正宗容器**：h 是礁石（可见子集、当前闭包），r 是海（残差，待探针去碰）。**目前它被当一次性切片，还没接上 I 的 `fluxPressure`（海的那一侧）和 L 的 conduit 权重（礁石的那一侧）**。
- **`computeDungGrounded` / `computeFcaClosure` 被当 "术语点缀"**，实际上：Dung grounded = "在相互攻击的候选里，谁被接受、谁被拒、谁未决（undecided）"——**这就是环 3 的三重约束选择**的正式版（undecided 保留=意义盈余），而不是 `asCOperator` 里"一条 claim 直接落 active"这种**无差异化塌缩**。FCA 闭包 = "共享属性的公共范围"，**这就是 L 的 sheaf 交叠层在没有交叠声明时的兜底闭包**，可以直接喂给 `checkSheafGlue`。

### 1.3 石山重构建议：**【扶正到主干 + 动态延伸扩展】**
- **保留 C 的内存骨架**（纯函数、零依赖）——它天生就是 belief revision + 位时回放 + Dung/FCA 的好引擎。
- **扶正 `assertClaim/retractClaim/queryClaimsAt` 为运行时 belief 主干**：
  - `asCOperator.run` **不许再造空 ATMS**；改为`从存在库读 active claims（跑 add/retract 真逻辑）`，用 `derivedFrom` 挂上 `verbatimRef` / `ev.id` / `coord`——**让 claim 有真正的锚**（现在 `verbatimRef: ev.verbatimRef` 是唯一还活着的外部锚，但 `derivedFrom` 全空是致命的）。
  - `retractClaim` 的级联必须接进**失真检验**：新分支的 claim 若沿 `derivedFrom` 链回不到根，就由 retract 触发**支朝坍缩**——这才是保真生长的负向防错。
- **动态延伸 1｜位时 ↔ HER 双向换用**：新增一个"已完成态注入"的入口——把某个目标态以 `validFrom = T_future` 写入 ATMS，`queryClaimsAt(validAt=T_future, recordedAt=now)` 拉出"当前从探索路能看到多少未来完成式"，**它就是 P 维度 frontier 排序的先验**（现在 P 是纯静态 `[0.5,0.5]` 蒙的，`c=0.5+0.1*act` 是硬编码偏移）。
- **动态延伸 2｜`extractHorizon` 挂到 L 的 conduit 图**：h=礁石=高置信 edge（走 conduit 权重），r=海=低权/待探 edge；`computeObligationGap` 的 "B\P"= 海里的义务——**obligations 来自 C，proof 来自 evidenceRef**。
- **Dung + FCA 从孤儿激活**：把 `computeDungGrounded` 挂进 `asCOperator` 的候选筛选（把"能选出候选且未塌缩"作为指标）；把 `computeFcaClosure` 挂进 L 的 sheaf 交叠层——**两组孤儿函数变收益中心，零新造**。
- **合并瘦身**：`readCMetrics` 的 `confirmationRatio` 与 `activeClaims` 与 `historicalClaims` 全是基于 `store.claims` 的重复投影，可让 `readCMetrics` 复用 `queryClaimsAt` 的位时窗口，**不再有"总计数 vs 活计数"两个口径**。

---

## 2. `dims/E.mjs`（111L｜in=2｜callers: dims/T.mjs, facade）

### 2.1 真实作用与现状定位
- **`E` 维的对外门面是它，但内部大半是给 T 共享的公用层**：`normalizeEvent / validateJournalEvents / projectEulerFromEvents / projectLagrangeFromEvents / verifyETConservation / distillWorkedExample / gateEvents` 全是**"journal 事件 → 坐标投影（Euler 侧：coord→cell 计数） / subject 投影（Lagrange 侧：subject→trajectory）"**。
- **实体真正是"双分录（Euler + Lagrange）守恒"**：`verifyETConservation` 比对两投影的 eventIds 排序全等，**这是"边是礁石体是海"在事件分解上的忠实执行**：Euler 看 coord 聚合（礁石），Lagrange 看 subject 轨迹（海）。
- **现状被挤**：`in=2` 且**T 直接 re-export 了它所有的函数**——也就是说 T 是 E 的**包装门面**，E 是**T 的内脏**。这层 fold-in 有 ROI，**但让 E 的 `asEOperator` 变成了一个只从 `raw_input` 抽一条事件的 demo operator（`gateEvents` 里 `raw0` 兜底）**——和 C/S/T 的 operator 不同，E 更退化。
- `verifyETConservation` 需要同时有 euler、lag 和原始 events 三方比对——但运行时只被 `asEOperator.run` 走单事件算一遍，**守恒判据形同虚设**。

### 2.2 被 Gemini 想简单的地方
- Gemini 把 E 只当 "Euler 特征数/coord 计数"，**完全漏了它的 Lagrange 侧才是"主体轨迹"**，而**"主体轨迹"正是探索期"延续/延长漫延的保真度检验器"**——同一 subject 在多次投影里若坐标不连续、跳跃过大、无粘附边界，就是"失真漂移"。`distillWorkedExample` 现在只统计 start/end/length，**实际上它是"轨迹→可复盘范例"的入口**，可以喂给 T 的 `mountL1Case`（当前 T 的 L1 靠外部喂、E 里现成算好却没人喂）。
- **`gateEvents` 的"gate_verdict.allow === false 就返回 []"** 是一次**极简但极重要的负向防错**——gate 拒的动作不该进双分录（否则污染账本）。但 Gemini 大概率只当"过滤"。它真正的语义是：**"被 G 否的动作连账都不进"——这是双分录的底线**，必须保留并接入 L 的 conduit（被否动作 → conduit 边权重衰减 → 支朝自然凋亡）。
- **`verifyETConservation` 是"同伦类不变"的最硬判据**——两个投影的 eventId 排序完全相等 = 每个事件在 Euler 与 Lagrange 侧的代表一致。**这是唯一能证明"没把高维压扁成低维"的探针**，目前压根没接进 `asEOperator` 的真实路径（只从单 raw 事件走）。

### 2.3 石山重构建议：**【合并瘦身 + 扶正到主干】**
- **主干**：`E.mjs` 保留共享工具层地位（因为 T 直接 re-export，零重叠），**但删掉它的 `asEOperator` 里 `raw0` 假造路的低层 demo 路径**——`asEOperator` 应该打开**全 journal 事件流**做 E 投影，而不是只看 `raw_input` 一条。
- **扶正 1｜`verifyETConservation` 升为运行时巡检**：每次 `facade.mjs` 统一 operator 循环结束后跑一次"E/Lagrange/events 三方守恒"校验，**违约即报警/回滚**——这是位时 ATMS 的位时一致性用双分录加固，**跟 C 的 `queryClaimsAt` 天然咬合**（同一事件在 C 的 recordedAt、E 的 coord、Lag 的 subject 三侧必须能对得上）。**零新造平行账本**。
- **扶正 2｜`distillWorkedExample` 接 T 的 `mountL1Case`**：从 Lagrange trajectory 立刻产出 L1 case，`evidenceRef` 用 trajectory 里该事件的 `verbatimRef` 填充——**T 的抽象飞轮有了自生饲料**，不再靠外部塞。
- **合并瘦身**：`gateEvents` 是 E 与 T 共享的"从 ctx 拉事件"，**归入 E（保留），但 T 里明确 import 不再重拼**（现在已经 import，OK）。
- **动态延伸**：`gateEvents` 的 `ctx.gate_verdict.allow === false` 分支**接 L.conduit 权衰减**——被 G 否的事件对应的 conduit 边 `weight *= (1-rate)`，**让"礁石被冲回海"**。这是零新造、纯语义接线的接法。

---

## 3. `dims/G.mjs`（106L｜in=3｜callers: runtime/behavior.mjs, facade, mcp.registry）

### 3.1 真实作用与现状定位
- **唯一的"硬闸"文件**——`evaluateHardGate` 是**不可补偿（non-compensable）0/1 判决**：`allowedCapabilities·negativeSpace·maxReversibility·confirmToken`。四道并行拒绝，任何一道 deny 就不许 pass。
- **`negativeSpace` / `confirmToken` / `reversibility` 都是"负向防错"的正确形态**，**这也是九文件里唯一没被降维成 demo 的**——`in=3` 且 `behavior.mjs` 真的在用它。
- **但 `asGOperator` 里 `createGatePolicy({allowedCapabilities:['read'], taboos:['rm_rf']})` 是硬编码**——和 `facade.mjs` 外部传入的 policy 完全脱钩。**运行时没有任何地方把 facade 的 policy 注进 G**；`usedTokens` 每次 `new Set()` 新建——**`consumeConfirmToken` 从没被运行时调**（正确，因为 caller-owned），但因此 **token 单次性在 `evaluateHardGate` 侧靠 `usedTokens` 存在的 Set 一拒，形同"当场造新鲜 Set"= 永不 REPLAY**。这是"看起来严谨实则送分"的隐藏空洞。

### 3.2 被 Gemini 想简单的地方
- Gemini 把 G 当成"权限校验工具"——是的，但它真正的活儿在 Lore 里对应**"负向防错 / 不可补偿"**：lore 讲"分层回写时禁止把快照降为状态缓存"，**在 G 就是不可补偿的 R2/R3 硬闸**。**几乎没人把 G 的 `negativeSpace` 当"失真漂移的禁忌清单"用**——`taboos` 目前是 `rm_rf` 这类系统级，**应该由 C 的 `retractClaim` 触发产生运行时禁忌**（"曾因失配撤回的能力/目标/角色，记入 taboos，短期不许再撞"），这样 G 与 C 形成负反馈闭环。
- **`reversibility` 四级 R0~R3 的灵活性在类型学上等于 Lore 的"可错性 / 可逆交错"**：R0=只读探针（环 2），R1=可逆写，R2/R3=需 confirm token（不可逆必须单次性）。**这条阶梯就是"探针预算 + 可错性"的硬通货**——现在没被 `I` 的 `fluxPressure`（压力）拿去决定"当前压力高 → 只准 R0/R1"。
- **`readGMetrics` 的 allow/deny/violations** 已经算账，**但没和 C 的 `activeClaims`、I 的 `focus` 联表**——理论上"高 deny + 高后验熵 + 高 focus 压力"就是**分布在高危区的注意力**，可产出"在礁石上挂标签"的告警。**没一处接**。

### 3.3 石山重构建议：**【保留硬边 + 动态延伸扩展】**
- **保留硬边**：G 的"不可补偿 0/1"是 Lore 里"负向防错 ⊥ 正向延优"的硬核，**不许软化、不许平均化**。`evaluateHardGate` 保持单调。
- **扶正 policy 注入**：`asGOperator` 不许再硬编码 policy。**改为从 ctx 读 `ctx.gate_policy`（由 `facade.mjs` 注入），不然硬失败。** 现有的硬编码路径是"藏雷"，必须拆。
- **动态延伸 1｜taboo 与 C 联动**：`C.retractClaim` 报告 `retractedIds` 时，把"造成撤回的 capability/action"作为短时 taboo 写进 `negativeSpace`（**带 TTL**，过期自动弹回）——**保留"死亡禁忌"的自由度，同时不永久黑名单**。`addNegativeAntiChain` 已备好接口，零新造。
- **动态延伸 2｜reversibility ↔ fluxPressure 联表**：当 `I.fluxPressure` 高（探索压力大），G 的 `maxReversibility` 收紧到 R1——**探针/动作级的自动化收敛**，未必要新增函数，只在 `facade.mjs` 注入 policy 时按压力选档。
- **动态延伸 3｜`usedTokens` 归 runtime 持有**：把 `usedTokens` 的生命周期从"asGOperator 内的 `new Set()`"搬到 runtime 的 session 层（`facade.mjs` 持有），**让 token 单次性真的活起来**，别再送分。**零新造，只是搬家**。
- **metrics 闭环**：`readGMetrics` 的输出**要写进 C 的 audit（作为 `assertClaim` 的 `derivedFrom` 之一）**——"每次 deny 生成一条可证伪的 claim"，让 G 的判决有可回读的账。

---

## 4. `dims/I.mjs`（104L｜in=3｜callers: facade, learning, mcp.registry）

### 4.1 真实作用与现状定位
- **两个真引擎**：`AttentionBank`（ECAN 风格，`sti`+`capacity`+`refocus`）——**"注意力预算"**；`DelayedUcb`（`stats.{n,sum,sumSq}` + `decisions` + `receipts`）——**延迟奖励 UCB**。
- **`settleDelayedReward` 的三重拒绝（回执已见 / 决策已结 / 参数无效）** 是"单次结算"的硬约束。**`receipts` 是幂等键**——**这正是 Lore 里"探针预算 / 可逆交错"的工程形态**。
- **但 `asIOperator` 是彻底的假造**：`createDelayedUcb` 每次新建、`chooseAction(contextBucket:'default', actions:['hold','advance'])` 走一次、**随后既不 `settleDelayedReward` 也不把 ucb 往外带**——**延迟奖励没被真正延迟、结算全丢**。`readIMetrics` 的 `settled` 永远是 0。**这就是"挂在方法包里没人真用"的典型**。
- **`fluxPressure` 是真材实料**：`reynolds.re` 优先，否则 `metrics.predictionErrorRate`，映射到 `p/(1+p)` 的 [0,1)——**是"海的压力"的一次正规压缩**。**但只有 `asIOperator` 在用它构造 `action:hold` vs `action:advance` 的 STI**——一次性分配，**没有和 C 的 entropy、G 的 deny 联表**。

### 4.2 被 Gemini 想简单的地方
- Gemini 只看到"STI + UCB + pressure"三块——**完全漏了 `DelayedUcb` 的延迟奖励是替"探索期—完成态双向换用"提供反馈通道的**：探索当下做 `chooseAction`，**在完成态（合法探针后）才能 `settle`**——**这是 HER 的"事后再贴标签"的正式闭环**。现在 **UCB 每次作废**，等于把闭环一刀切掉。
- **`allocateAttention` 的 STI 与 L.conduit 的 weight 完全是两套并行的"注意力/通路"度量**——**这已经是一个平行石山**。Lore 说"边是礁石体是海"，`conduit.weight` 就是"礁石朝海的显露度"，STI 也是同一物的另一表示——**本该统一到 conduit 上**：`STI = conduit.weight * (1 + fluxPressure)` 之类的确定性映射，**让 I 的 bank 不再独立长个 sti 字典**。
- **`decisions` 的 `settled:false` 状态** 是"悬置候选集"（Lore 环 1 的 SUSPEND）——**这张地图应该接 `behavior.mjs` 的 SelfState**，让"探索中候选"与"已结算候选"分道，**回读时能拿候选全集**（当前 decisions 是纯内嵌，外部完全拿不到）。
- **`receipts` 的幂等键** 与 **`E`/`T` 的 `eventId`（`receipt_id`）都是同一 id 家族**——不联通是漏接。**`receiptId` 应当既是 UCB 结算键，也是双分录的 eventId**，这样奖励、事件、主体、坐标、token 共用一把锁。

### 4.3 石山重构建议：**【扶正到主干 + 合并瘦身 + 动态延伸扩展】**
- **扶正 UCB 的"延迟结算"主干**：`asIOperator` 不许再 `createDelayedUcb` 新造；**ucb 必须从 ctx 接手（由 runtime 持有）**，`chooseAction` 后**必须把 `decisionId` 带出**；结算由`settleDelayedReward` 在**完成态**触发（走 `facade_institution.afterRunCommit` 之类），**`settled` 才是真数字**。
- **合并瘦身｜STI 并入 conduit**：`bank.sti` 与 `L.conduit.edges[id].weight` 统一——**`allocateAttention` 改走 conduit 写**，`bank` 只保留 `focus` 与 `capacity`（不再自己存一份 sti）。**零新造，去重复**。
- **动态延伸 1｜`receipts` 与 `E`/`T` 的 `receipt_id` 同源**：让 `settleDelayedReward` 和 `attach/verifyETConservation` 共享一个 eventId。这样"一次探索的奖励回执"就是"事件账本的一行"，**位时可回读**。
- **动态延伸 2｜decisions.settled=false 接 behavior.SelfState**：把未结算决策表当成"悬置候选集"，供环 1 的 SUSPEND 消费；**不新表，只是把 decisions 对象透传出去**。
- **动态延伸 3｜`fluxPressure` 写入 G 的 policy 注入**：见上（G 的动态延伸 2）——**I 的产出（海压）立刻消解 G 的静态硬码**。
- **度量加锚**：`readIMetrics` 增加 `pendings = decisions 里 settled:false 数`——直接反映 SUSPEND 深度，不给新字段也能算。

---

## 5. `dims/L.mjs`（83L｜in=3｜callers: facade, topology_tour_inspector, mcp.registry）

### 5.1 真实作用与现状定位
- **`checkSheafGlue` 是全仓最接近 Lore "好视图交叠相容"的数学函数**：三态 `CONFLICT / UNCERTAIN / CONSISTENT` 一一对应 Lore 判据 —— 冲突 c ycle 破裂 = 失真；不交叠 = 意义盈余保留；相容 = 可粘成整体截面。**这是唯一一个"能识别失真"的函数**。
- **`createConduitGraph / addConduitEdge / applyConduitPlasticity` 是真动力学**：`weight` 夹在 `[minW, maxW]`，`trace *= e^{-dt/τ}`，`weight += trace*reward`——**这就是"礁石权重靠探索潮汐塑形"**，是保真生长"每支新分支都要沿边界咬进已有骨架"的显式权重场。
- **`analyzeReachability` 的 `walk` 用 `onPath` 判回溯**（"祖先集"逻辑）——**支持的正是"可回溯粘附"判据**：路径一旦成立即算一次"回溯到根的粘附"，`pathCount` 就是回溯数。
- **但 `asLOperator` 完全没用到 `checkSheafGlue`、`applyConduitPlasticity`、`analyzeReachability`**！它只做了：
  - 从 `existence_state.complex.points` 取点，**顺序连成 e1,e2,...**（**一条线性的假图**，不是礁石全貌）
  - `addConduitEdge` 权重固定 0.5
  - `readLMetrics` 给 meanWeight
  - **sheaf 交叠层与 conduit plasticity 一次没被调**。
- **`in=3` 的 3 个 caller 里 `topology_tour_inspector` 是唯一可能真用 conduit/simple 的**——`facade` 和 `mcp.registry` 只是让它做 operator。**L 被挤在与 S 点、与事件无关的位置**。

### 5.2 被 Gemini 想简单的地方
- Gemini 只看到"sheaf + conduit + reachability"三块工具——**这恰恰是 lore 里"立体化"的最关键（且最被忽略）的数学骨架**：
  - **`checkSheafGlue` 是"好视图"的判据**，应当作为**每次尝试 C 的 assertClaim 之前**的**预检**——新增 claim 前后每一对视图（不同 scope/不同 derivedFrom 分支）交叠必须 CONSISTENT / UNCERTAIN（保留），冲突则**在该点被 retract**（接 C 的级联）——**这是"不失真"的第一道运行时闸**。
  - **`applyConduitPlasticity` 是"海与礁石共振"的外观**：`trace` 就是 Lore 里"残留（retention）"——某条边被探索走过的痕迹；`weight` 靠 `trace*reward` 生长；`reward` 的来源**应当取 `I.fluxPressure` 的符号化输出**（探索成功就拿正压反向增权，失配就拿负压衰减）。**整条链：探针(环2)→ 失配(环3)→ retract(接C)→ conduit 权衰减(接L)→ 下次 STI 换档(接I)**——**这是唯一一条"从探针到通路塑形"的动态闭环，现在被拆成四堆石头**。
  - **`analyzeReachability` 的回溯数是"同伦类不变"判据的运行版**——应当接进 `facade` 的校验点，与 E/T 守恒一起跑。当前只在 `topology_tour_inspector` 看一眼。

### 5.3 石山重构建议：**【扶正到主干 + 动态延伸扩展】**
- **扶正 1｜`checkSheafGlue` 成为 C 的 `assertClaim` 前置钩**：`asCOperator` 中每次 `assertClaim` 前把当前 view 集放一起跑 `checkSheafGlue`——**CONSISTENT 才落 active，UNCERTAIN 存 pending（保留意义盈余），CONFLICT 直接 retract。** 接法零新造：`assertClaim` 加前置校验；或者写一个 `glueBeforeAssert` 在 facade 侧注入。
- **扶正 2｜`asLOperator` 从"线性假图"改为"读 S 的 cell complex"**：`asLOperator` 应当 **读 `existence_state.complex.{points,lines,faces}` 三件套**——`points→0-cell 节点锚`，`lines→conduit 边 source`，`faces→闭合圈（环）判据`；**不再从 points 挨个连线**。这就是 Lore 里"铺点铺线铺边"在运行时的真正执行：**每一步新边必须两端各有一个已有 point，每个 face 必须由已有 lines 围成**——已经在 `S.addCellLine/addCellFace` 里备好，L 现在只是没读它。
- **动态延伸｜`applyConduitPlasticity` 接探索回执**：`I.settleDelayedReward` 的 `reward` 或 `G.evaluateHardGate` 的 deny 都触发 `applyConduitPlasticity`——**用现有函数，不需新增**。让"海压/失配"刻在礁石权重上。
- **动态延伸｜`analyzeReachability` 复用到 `facade` 的守恒点**：`verifyETConservation` 通过后跑一次 reachability——**check 每个 subject（Lagrange 支）都能回溯到根 point 到 root（总起点）**，不可回 = 真"失真漂移"。这条**与 E 的"同伦类不变"是同义判据**，一起做旁路审计。
- **保留**：`minW/maxW` 权界是"边"的硬边——不软化。

---

## 6. `dims/O.mjs`（108L｜in=2｜callers: facade, mcp.registry）

### 6.1 真实作用与现状定位
- **三个真引擎**：`stepChannelFlux`（Exner 输沙方程：河床随输沙散度变化）、`computeReynolds`（Reynolds 数 `driveI*inertia/damping`，判 TURBULENT/LAMINAR）、`predict/reconcileTransition`（转移模型，预测误差率）。
- **`tickBehaviorTree` 是行为树的真·执行器**：`ancestors` 集回溯**允许 DAG 共享子树、拒绝真环**（"祖先集"判据——**这是"边是礁石体是海"里最漂亮的一处**——DAG 可被多处复用，但循环不允许，**对应 Lore 的"共享边界就是信息不丢失的物理保证" vs "非平凡塌缩"**）。
- **但 `asOOperator` 又是假造的**：`predictTransition/reconcileTransition` 从 `purpose_proposals.frontier.length` 造 `s0/s1/...` 假状态，**预测后立刻 reconcile 同值**——`predictionErrorRate` 恒 0，**metrics 是摆设**。`stepChannelFlux` 和 `computeReynolds` **一次没在 asOOperator 里调**——它们**只在 facades 外/仅在测试里活**（读代码，本文件内无它们被 operator 调）。**这是九文件里最典型的"数学被挤到角落"**。

### 6.2 被 Gemini 想简单的地方
- Gemini 只看到"flux 步进、Reynolds、转移模型、BT tick"——**完全漏了 `stepChannelFlux` 就是"海（时间-空间）改变礁石（河床、坐标）”的连续时间动力学**：河床是礁石层，输沙是海流——**正是 Lore 说的"空间化把时间变成可操作体积"**。**`dt/porosity` 是真实探索节拍**——目前 dt=0，白白浪费。
- **`computeReynolds` 是 `fluxPressure` 的上游**（I 的 `fluxPressure` 优先读 `reynolds.re`）——**这是 I 与 O 之间的显式接点**，但现在**没人把 O 的 Reynolds 真正写到能喂 I 的地方**（asOOperator 没产出 reynolds）。**接点放着空转**。
- **`predictTransition/reconcileTransition` 是"延迟奖励的转移模型版"**：预测（探索前）→ 实观测（门后）→ 误差 → 学习更新——**和 I 的 `DelayedUcb.settle` 是同构物（延迟＋对账）**，两处各自造了一套，**平行石山**。
- **`tickBehaviorTree` 的 DAG 共享语义可承载"好视图"的多重交叠**：同一子树被多处调用 = 同一视图被多个底空间邻域复用；**环路 = 非平凡循环塌缩**，必须拒。**这是"铺点铺线铺边"的 runtime 执行验证**——**`tick` 的 visitedPath 回放相当于"回溯到根"的现场演示**。当前 `asOOperator` 里压根没调 `tickBehaviorTree`。

### 6.3 石山重构建议：**【扶正到主干 + 合并瘦身 + 动态延伸扩展】**
- **扶正 1｜`asOOperator` 真做 O 的事**：不再造 `s0/s1` 假状态——**接上 `existence_state.events` 的真实状态转移**：预测后**必须 reconcile 用 `I` 结算后的 `actualPost`**，误差进 `readOMetrics` → 喂 `I.fluxPressure`。**预测误差率是有内容的**。
- **动态延伸｜`stepChannelFlux` → 位时账本的真时钟**：探索节拍 `dt` 由 `events.length` 推进，河床 `bed` 就是 `C.queryClaimsAt` 的"某 scope 已涨的信念体积"——**把 C 的 ATMS 时间坐标与 O 的 Exner 输沙统一**（离散化即"河床涨落"），**步进参数记进 journal**，新造零，纯对齐。
- **合并瘦身｜转移模型与 UCB 结算同床**：`predict/reconcileTransition` 的 `tm.errors/total

---

# 批次 3：runtime Part 1 (14)

# 本批 14 文件逐行共读与石山重构判定

> 先亮总判断：这一批是**facade 主干 + 制度侧枝 + 观测台**三股线绞在一起。真正的主干只有 `facade.mjs`（唯一入口）、`behavior.mjs`（五级神经序与三通道残差）、`facade_institution.mjs`（承诺单/四通道/自持重组）三块，其余十一块中**有 4 块真正压在主干上、3 块是主干被肢解后的碎片、4 块是旁挂观测台、1 块是纯工具、1 块是外设桥**。下面逐个落到 Lore 的「好视图 / 边礁石体海 / 铺点铺线铺边 / 立体体积 / 未来完成式」去评。

---

## 1. `runtime/behavior.mjs`（244L，in=2）

**真实作用与现状定位**：行为层硬核。`checkLegalAction` 六要素 + 七维硬闸、`computeFiveHearts` 五心、`classifyVerdict` 判定分类、`introspectBeforeAction` 事前自省、`governanceTraceToTrajectory` 把治理轨迹反向喂成轨迹、`dispatchNeuralOrder` 五级神经序防 L5→L1 直跳、`verifyActionDiff`/`enforceReplan`/`createHomeostaticBound`/`reorganizeSelfHoldingState` 自持重组、`createCommitmentSlip` 承诺单、`createSelfState`/`recordFirstPersonStep` 第一人称记账、`evaluateFourChannels` 四通道、`computeThreeChannelResidual` 三通道残差。**in=2 只被 facade 与 facade_institution 调用**，这是主干没错，但主干被切成两半，行为层的活全在这里，制度层在 façade_institution，facade 只做编排。

**被 Gemini 想简单的地方**：
- `computeThreeChannelResidual` —— **这是三通道残差向量，被当作一次性的 L2 判定**，完全**没被 "好视图交叠" 接上**。Lore 说好视图的本质是**交叠区相容**，三通道 O/C/自认知对同一个根意图的**三份局部截面**，它们的交叠区（同一残差条目在 O 通道的漂移、C 通道的缺口、自认知的未验证）**应当互相约束**：一个候选同时被三个通道咬合才算相容，否则就是 cocycle 破裂点。现状是三条各自 breached，没互喂，等于把"交叠相容"降维成"三条各自及格"。
- `createHomeostaticBound` —— 只算 golden mean 归中，**没接回根意图骨骼**。Lore 说"根意图生长"，homeostatic 归中是保形扩张的局部稳态器，但它丢掉了"归中后必须回写根意图生长历史"这一环，变成局部私有的归中器。
- `recordFirstPersonStep` / `createSelfState` / `evaluateFourChannels` —— 第一人称只是**逐条 step 记账**，但 Lore 的未来完成式 `modo futuri exacti` 说：成功轨迹要能被**回读为"以已达成点为目标的成功轨迹"**（HER 式重新标注）。现状 `selfState.history` 是一串平铺，**没有任何"已达成态反推回探索路径"的反向标注接口**，未来完成式的筹划模态没落地。
- `reorganizeSelfHoldingState` —— 依赖失效传递是对的（沿 `dependsOn` 沿骨架边递归失效，这本身就是"边与边的铺边"的严格数学义），但它**只处理单层 condition 集合**，没有把这条传播接到洛尔说"新胞腔边界必须粘到已有骨架"的**分叉蔓延可回溯粘附**判据上。它目前是"局部自持修复器"，不是"骨架失稳时的保形级联重挂"。

**石山重构建议**：
- **扶正到主干**：`computeThreeChannelResidual` 升级为三通道互喂接口——增加一个把三个通道的 `breached` 与残差 id 求交集、得 cocycle 破裂点集合的导出函数 `findCocycleBreakers(residual)`，让 facade 的 `getResidualVector` 直接把它喂进 `introspect` 作为干预信号，**不用新建残差引擎**，只是加一个求交函数，把三通道变立体。
- **动态延伸扩展**：`recordFirstPersonStep` 加一条"完成后回读"的 HER 风格接口——不是新表，是在 `selfState.history` 每条 entry 补 `retroLabel` 字段，允许事后标注 "以已达成结果为目标" 的轨迹，这就是洛尔的"未来完成式 ↔ 探索过程互喂"零新造落地。
- **保留硬边**：`dispatchNeuralOrder` 的 L5→L1 禁区、`classifyVerdict` 的 OBSERVED→UNKNOWN 语义、`reorganizeSelfHoldingState` 的传递失效——这几条边界语义是 Lore 里"同伦保住"的最小可行表达，不许削。

---

## 2. `runtime/breaker.mjs`（129L，in=2）

**真实作用与现状定位**：两块拼在一起：`createProcessBreaker` 进程树熔断（OS 级 kill，工业级健壮）与 `createBridgeSession` 十态外部软件桥（DISCONNECTED→PROBING→READY→ATTACHING→ATTACHED→EXECUTING/BACK…）。**in=2 = adapters/bridge.mjs + cua_bridge.mjs**，是外设桥，不接触 Core 主干。

**被 Gemini 想简单的地方**：
- 十态桥只被当"外设连接状态机"，没接上 Lore 的"外部世界锚定"链环 5 与"好视图交叠相容"。**外部软件是可读可写的外部空间**，桥的 `takeBridgeSnapshot` 拿到的应该是"外部世界的一份局部截面"（layer），进 `journal.world_snapshots` 就是"外部视图的结晶切面"，从而可以作为"意图 ↔ 外部世界"合生的交叠区。现状把 snapshot 存进 `s.snapshots` 内存数组，**快照没回到 journal，外部世界的截面没和意图侧合生**——这在 Lore 上叫"交叠区没有粘到根意图骨架"。
- `executeBridgeAction` 的幂等重放/失败隔离很硬，但 `irreversible:true` 标记只做回滚拒绝，**没有把"不可逆外部动作为了在意图骨架上挂一个不可撤销的边"这件事记录为"根意图的一个既成事实边"**——Lore 说边要在已有骨架上咬合，不可逆动作就是不可撤的咬合边，现状丢掉了这个"边"的语义。

**石山重构建议**：
- **动态延伸扩展（关键）**：`takeBridgeSnapshot` 产出的 snapshotId 与内容要**同步回写 journal.world_snapshots**（复用现成表），让"外部世界的快照"进主干快照池，与意图侧快照同台，Lore 的"自认知侧提供胞腔分解，世界认知侧提供粘附锚点"才真正合体。这就是"扶正到主干"，不新建表。
- **保留硬边**：`forceKill` 的跨平台、幂等键重放、`rollbackBridge` 的不可逆检测——工业级硬边，不要碰。

---

## 3. `runtime/chain_auditor.mjs`（89L，in=1）

**真实作用与现状定位**：**in=1，只被 hub_router 调**。`auditProjectChain` → `JOURNAL_SEAL_BROKEN` 时写 ESB.LOCK + 把 subjects 全 exile；`unfreezeEsb` 双 HMAC 签名 + 重放证据哈希，rail 极硬。**是"链审计"这一条应急旁路**，不是主干但接了 quarantine/legitimacy/precedent_book 三个制度件，**是 Lore 里"根意图骨架被封存"时不可绕过的硬闸**。

**被 Gemini 想简单的地方**：
- Lore 说"根意图不能是死冰块，探索会使其生长"，但现在审计逻辑是纯粹的**事后破损检测（seal broken → 冻结）**，没有任何"生长中骨架"的**同伦类不变量证明**。也就是**链审计只能检查 seal 的完整性**，检查不了"整棵探索树是否还在根意图的同伦类里"（Lore 的三条操作判据之一）。两条裂缝：链 seal 完整 ≠ 树还在同伦类；链 seal 破损也未必跳到异伦类——只是**骨架被损坏的证据**。
- `unfreezeEsb` 用 `replayEvidenceHash` 做一次性证据，但它**不检查是否重放真的通过了**（`replayPassed` 只是布尔声明）。Lore 的"可错性/反馈约束"要求"实现不被装饰"，现状明显会滑成"两次签名 + 一个布尔"这种自证闭环。

**石山重构建议**：
- **动态延伸扩展（关键）**：在 `auditProjectChain` 加一条"同伦类不变性登记"——不是新建同伦引擎，是**每次 `loadProjectState` 之后在返回的 state 上打一个 `homotopyClassHash`**（把 (rootGoal, 分支血缘 sha) 哈希），下次审计时和上次 declared 的 hash 比对，**破裂即视为潜在失真蔓延**，即便链 seal 未破也要告警。**落地接入：复用 legitimacy 已有的"跨主体链"数据**，不新增表。
- **保留硬边**：双 HMAC 与 `timingSafeEqual`、写 ESB.LOCK、quarantine.exile——这是不可绕的应急硬闸，别动。

---

## 4. `runtime/constitution_journal.mjs`（40L，in=1）

**真实作用与现状定位**：**in=1（hub_router）**。宪法修订链 `recordRevision` 做 versionFrom→versionTo 连续链和 integrity seal，`supersededClauses`/`deprecatesRefs` 记录被废条款。干净、单薄、但是真实的"历史版本链"。

**被 Gemini 想简单的地方**：
- 被当做"版本记录表"用，没接上 Lore 的**铺点铺线铺边**里"每条新修正案必须挂到已有的条款边上"这个严格含义。现状只检查版本链幂等（`versionFrom` 连续），**不检查 `deprecatesRefs` 里的旧条款确实存在且确实未被已废**——严格义上，**废一条条款＝在已建骨架上圈一个新的 2-胞腔，必须满足"边界沿已有条款边咬合"**，现状完全不检查"这条被废条款是否真的在骨架上"。
- 和 Lore 的"未来完成式"无关——宪法修订是**已发生事件的结晶**，没有"以未来完成态反推现在该怎么修"的筹划入口。

**石山重构建议**：
- **扶正到主干（小步）**：在 `recordRevision` 里加**"被废引用一致性校验"**——对每个 `deprecatesRefs` 项，若该条款 id 已在更早 revision 中被废，则拒绝（防二次废弃）；若不在历史条款集合里，拒绝（防悬空引用）。这是 Lore 里"边界必须落在已有骨架上"的落地，**零新表，只用 rows 内存里的既有历史**。
- **保留硬边**：`CONSTITUTION_JOURNAL_CORRUPT` 严格抛、append-only JSONL——这是"修宪必须可追溯"的硬边界。

---

## 5. `runtime/facade_helpers.mjs`（144L，in=1）

**真实作用与现状定位**：从 facade 里被抠出来的一堆"纯函数"：路由评估 `evaluateRoute`（5D Pareto + 半衰期前馈）、路径历史 `createRouteFeedback`（接 SQLite `route_outcomes`）、本地影响 `evaluateLocalImpact`、UI 投影 `projectUi`、撤回实验。**in=1（facade.mjs）**——就是从 facade 里拆出来减负，但拆出的全是真正在用的活。

**被 Gemini 想简单的地方**：
- **最刺眼——`evaluateRoute` 的 5D Pareto 前沿 + 半衰期前馈是"好视图交叠"的绝佳代理，却被当作"选一条路"用**。Lore 说"好视图不是看得多，是交叠区相容"，Pareto 前沿就是"多目标交叠下没被压扁的那组点"，feedback 半衰期就是"交叠区相容度随时间的衰减"。这套东西本来是**根意图立体化时的候选面粘附选择器**，现状被降级成"选 A1 还是 A2"——**把地图当路牌用**。
- `DEFAULT_CANDIDATES` 只有 2 条硬编码路由，`VIEWPOINTS` 只有 understand/frugal 两个——**这是把 Lore 的"多义候选分层保留"压成二元选择**，Lore 明说"被逼出的多义作为候选的分层结构保留，不硬拧成一个"。现状是"一选就走"，把意义盈余掐死。
- `senseSignals` 返回 rawValue/P/C 三个信号，**这三个信号本来应该是"信号层"被喂给**所有 9 个维度**作为统一的"意图现状观察"的**，现状只喂给 `operators` 装配点（在 facade 里通过 buildDeps 用），**没有下放到"好视图交叠"的 9 维候选交叠区**——信号方向被一次性拍死。

**石山重构建议**：
- **扶正到主干**：把 `evaluateRoute` 从"选一条路"升级为"评分一组候选并保留 Pareto 前沿 + 半衰期，且**把前沿本身作为一个可回读的'好视图交叠快照'回写 journal**（复用现成快照表，加个 `routeFrontier` 字段）"。这样 Lore 的"交叠区相容度就是好视图的判据"成了可审的记录，而不是一次性内存结果。
- **动态延伸扩展**：`VIEWPOINTS` 和 `DEFAULT_CANDIDATES` 扩到从项目 `state.openResiduals` 与 `state.rootGoal` 动态构造，**不再硬编码 2 条**——候选是从骨架边上长出来的，不是开局就 2 条。
- **合并瘦身**：`projectUi`/`runRetractExperiment` 这类"演示/测试用"函数，要么挂成 facade 的 debug 接口（不暴露给 adapters），要么直接留给测试套件，**别和 evaluateRoute 这类主干函数混在一个 helper 文件里**——这是被"石山共读"里指出的"方法包"形态。

---

## 6. `runtime/facade_institution.mjs`（178L，in=1）

**真实作用与现状定位**：制度操作。`measureExploreFreedom`（探索自由度：格覆盖、证据增益、过早提交）、`createInstitutionOps` 聚合 institution_hub 后暴露给 facade，含：`runInstitutionTour`/`arbitrateGoalChange`/`postBranchResistance`/`readBranchResistances`/`revokeProjectBranch`/`listProjectBranches`/`assayProjectFreedom`/`reorganizeProjectFreedom`/`issueCommitmentSlip`，**关键**是 `beforeRunCommit`（承诺单闸门）与 `afterRunCommit`（四通道评估 + 双分录写 + 快照压缩 + 第一人称记账）。**in=1（facade）**，实打实的主干外皮。

**被 Gemini 想简单的地方**：
- **`measureExploreFreedom` 是 Lore 世界观的超级浓缩，被低估到极致**。Lore 说"探索是前摄的展开，已完成态是滞留的结晶，两者在当下活体验中交错"——`coverage.occupied / reachableCells` 就是"前摄踩到了多少个胞腔"，`evidenceGain` 是"探索过程真的产生了多少可错性锚"，`prematureCommitCount` 挡的是"过早坍缩成单一候选"。**这是 Lore 的探索自由度的数学形式，却被当作"返回 3 个数字"的小工具复用**，没有把它接进 `introspectBeforeAction` 作为"超时未覆盖 / 过早提交"的**干预信号**，也就没接回"自省→阻止→gather_evidence"的闭环。
- `postBranchResistance` / `readBranchResistances` ——这明明是 Lore 说的"世界用阻力/回映/失配"里**阻力**的唯一入口，写着"分叉树上的阻力点"，现状是**只在 explore 模式返回给调用者读，从来没被 evaluateRoute 或 introspect 反喂回去影响下一轮**。**阻力读出来没人用 → 世界澄清机制断在最后一英里**。
- `beforeRunCommit` 的承诺单闸门很硬，但 `recallTransferableRules` 是**把学习层规则当装饰**——`if(!pre.ok)` 返回 ok=false 就短路，**但不把 gateSignal.color 的颜色如实写进 selfState.lessons 或 firstPerson 记录里**，导致 RED/YELLOW 这两类"失配碰撞"信号丢失——Lore 说"失配是最强澄清器"，这里把最强澄清器的颜色丢了。
- `afterRunCommit` 的四通道 `freedomProof.availableOptions = Math.max(1, listProjectBranches(projectId).length)` —— **未验证时强行 Math.max(1, …) 制造"至少 1 个选项"**，违背 Lore 的"freedom is proven, never inferred from absence of bad facts"（behavior.mjs 第 12 行原注释！）。一处小小的默认值，正是 Lore 里最忌的"融贯性自洽但可错性为零"。

**石山重构建议**：
- **扶正到主干**：`measureExploreFreedom` 返回的东西接进 `introspect` 的 `trajectory` 装配器——在 facade 里把 `exploreFreedomMetrics` 加一个字段喂进 `computeFiveHearts` 或直接作为 `introspectBeforeAction` 的一个输入。**这一接，探索自由度就不是报告，而是干预信号。**（改造点：behavior.mjs 加一段可选输入，零新造）
- **扶正到主干**：`readBranchResistances` 的结果在 `evaluateRoute` 里作为候选的**阻力惩罚项**加进 scoreOf——阻力高的路评分降。这一接，**世界澄清→候选分化→排序** 成为真闭环，不再是把阻力读了不反馈。
- **保留硬边**：承诺单缺失/无 maxLoss 的 fail-closed 判定、`BLAME_RE` 拒推责——Lore 三约束里的可错性与自持硬边，不要削。
- **降级退役**：`Math.max(1, …)` 那句删掉，未测量时诚实填 `availableOptions: 0` 从而 freedom.ok=false。这一改反而是保真，不是降级。

---

## 7. `runtime/facade.mjs`（220L，in=1）

**真实作用与现状定位**：整个运行时唯一入口。装配 journal/rawStore/policy/metronome/learning/inst/quarantine/legitimacy 九维 operators + dep 装配 + `runTask`（含 explore/commit 双模）+ `getProjectSnapshot`/`getResidualVector`/`evaluateGate` + close。**in=1 == self_cognition（其实是测试/自查侧）**，但 adapters 都通过 http 走这个 facade——所以它是**实际主干，appearant in=1**。

**被 Gemini 想简单的地方（最重的一块，Lore 的"主轴"被压在 facade 里）**：

- **`runTask` 的 explore/commit 双模是 Lore 全篇最重要的一次"时间互换"落地，现状却被当"分支路由"用**。看这一段：`if (input.mode === 'explore')` 做的是"零副作用证明 + 独立 L3 verdict + 不写 journal"，这在 Lore 里叫"以未来完成态（不做/只观测）来筹划现在"——**这就是舒茨的未来完成式最纯的算法形态**。但现状它只是"explore 分支"，**和 commit 里的 `beforeRunCommit`/`afterRunCommit`、`introspect`、`enforceReplan` 是断成两截的**：explore 不写 journal，commit 写 journal，两者**没有从 explore 到 commit 的"下一步必然接收上一轮 explore 结论"的桥**（explore 的 `exploreFreedomMetrics`、`resistances`、`routePlan` 全部瞬时返回就扔了）。**Lore 说未来完成式是与探索过程互喂的**，这里双向互喂只做了一半（前向），后向（已达成态回写）**断头**。
- **`getResidualVector` 里 `provenP: []` 硬编码成空数组**——三通道里的 C 通道 `missingH` 永远等于 `openResiduals` 全量，**永远不可能 any proven**，这个通道**永久 breached**。这是**为了让它过不了而做的硬编码**，把 C 通道从"真实形状的隐性义务封闭度"废成"永远欠债"的噪音。Lore 说三通道是"交叠处相容"，这叫"交叠处硬塞一个永远破裂，破到麻木"。
- **`projectOf` 只在内存里 `projects.set`，和 journal 的 `loadProjectState` 双写且不同源**：`p.world` 存在内存里，`state.worldState` 在 journal 里，靠 `p.world.layers.find main entities` 手动 structuredClone 去写回 granary（`recordGoodPatch`）。**两条世界副本，无合并器**。Lore 说"边界是礁石，体是海"——**这里是"礁石和两片海没接"**，越走越分叉。
- **`buildDeps` 里 `sensed.signals.P/C` 只对 9 维的 providers 用一次，作为 `rawValue/metrics` 拼在 provider 上**——但 9 个 operators 的 `metricKind:'IG'` 和 `rawValue` 全都共用同一个 sensed 信号，**每个维度拿到的是同一条输入线**，而不是各自读自己的局部视图（O 读自己的漂移通道、C 读自己的残差通道、自认知读自己的能力仓）。**这是"好视图交叠"被反过来压成的反面**——9 个视图共享同一份原始输入，本应"各有各的局部截面、交叠处相容"，现在是"9 个替身说同一句话"。

**石山重构建议**：
- **扶正到主干（最优先）**：**explore → commit 的互喂桥**——在 explore 的返回值里留一个 `handoff: {exploreFreedomMetrics, resistances, routePlan, provenZeroSideEffects}`，调 commit 时**可选带入 `input.priorExploreHandoff`**，`beforeRunCommit` 拿它做一致性校验（如：priorExplore 里未覆盖的胞腔本轮必须被覆盖或显式声明跳过）。零新表，只是字段在手，把 Lore 的"未来完成式筹划 → 现在行动"接成真双向。
- **扶正到主干**：`getResidualVector` 的 `provenP: []` 必须从 `state.provenEvidence`（或 dag 里已 activate 的 evidence）实读。若真是空，那就不该硬编码空数组制造永远 breached 的噪音，应如实返回。
- **扶正到主干**：`buildDeps` 让 9 维各自读自己的局部观察——O 从 `getResidualVector.channels.O` 拿、C 从 `channels.C` 拿、自认知通道从 `inspectSelfCapabilities` 拿。**这才是 Lore 的"好视图交叠"**：九份局部截面，交叠处由硬闸/残差求交验证相容。**这是本批最值钱的一改**。
- **合并瘦身**：`p.world` 与 journal `state.worldState` 双副本——**加一个 `syncWorldToJournal(projectId)`，在每次 `runTask` 成功后双写保持同源**，或干脆让 `projectOf` 每次都从 `loadProjectState` 重建（性能换一致）。这是"边是礁石"的活。

---

## 8. `runtime/governor_a11y.mjs`（202L，in=1）

**真实作用与现状定位**：**in=1（仅 facade_helpers）**。`safeNodeId`、`parseUiCommand`、`deriveFourElements`（把 ESB/SOP 冻结/黄榜等状态翻译成"可行动/被禁/需证据/担责"四元素）、`buildChineseReportTxt`（8 节中文诚实汇报）、`modulateLivingMold` / `evaluateMoldReopen`（活模）、`projectA11yIr`（把 UI 命令投影成 A11y-IR 节点树）。**表面是 UI 层，实际是"把状态翻译为人类可核对的形式"的观测台**。

**被 Gemini 想简单的地方**：
- **四元素 + 8 节报告是 Lore"好视图交叠"的最落地体现**——它们把"根意图 / 未闭合残差 / 三通道残差 / 撤销"这些都铺到一页可核对里，就是"交叠区的相容性检查清单"。Gemini 大概只把它当"输出格式化"。**它本来可以当主干的可核对视图**——现状是 `buildChineseReportTxt` 完全是**被动生成**，谁调用谁拿结果，**没有人把它作为"每次 commit 后必须审计一次的强制视图"挂回去**。Lore 说"好视图不是看得多，是交叠处相容"，这就是该在每次 commit 后自动跑一遍的——**现在是"要才来"、不是"必要就走"**。
- `modulateLivingMold` / `evaluateMoldReopen` 做"意图/viewpoint → 冻结工具形"，`reopenTrigger` 有 maxMismatches / expiresAt——**这活脱脱是 Lore 说的"边是礁石"——一套临时冻结的胞腔结构，一旦 mismatch 触及或过期就必须重圈**。现状是"UI 侧调一次就完"，**没有把 reopen 检查结果回写 journal**——如果 mold 的 mismatch 是探索中探针命中的，那**这就是"失配碰撞"的观测入口**，但 reopen 的 reasons 没有被 `behavior.mjs` 的三心/三通道看到，**失配闭环断在 A11y 层**。
- `parseUiCommand` 里 `run_task` 命令**没有携带 viewpoint / mode / exploreCandidates**——自然语言命令路径，进不了 explore 模式，**导致"通过 UI 碰世界澄清意图"这条路是断的**。

**石山重构建议**：
- **扶正到主干**：`buildChineseReportTxt` → 在 `afterRunCommit` 成功路径里"若 revision % 10 == 0"时自动生成一份附加进自省轨迹或写进 snapshot，让**"好视图审计"从被动变主动**（复用已存的 snapshot 表，加 `reportTxt` 字段）。零新表。
- **动态延伸扩展**：`evaluateMoldReopen` 的 reasons（尤其 `MISMATCH_THRESHOLD_REACHED`）**回写进 `behavior.mjs` 的 trajectory**，让 `computeFiveHearts` 的 slip/stubborn 读的到。**这一接，A11y 层变失配碰撞来源，不再是边缘层。**
- **保留硬边**：`deriveFourElements` 的四态（ESB/SOP/YELLOW/NORMAL）与"必须证据"语义——Lore 里"门闸要有具体证据"的落地，守住。
- **降级退役**：`safeNodeId` 之类纯 function 可以留在本文件，但 `parseUiCommand` 若不适配 explore，就把它挪到一个"legacy_nl_bridge"旁注里，别和主干翻译混在一起。

---

## 9. `runtime/granary.mjs`（62L，in=1）

**真实作用与现状定位**：**in=1（institution_hub）**。常平仓——有界持久化的好补丁储备，每 bodyId 一个 JSONL 文件，cap 8 条，读写原子（tmp+rename）。**小而硬**。

**被 Gemini 想简单的地方**：
- `store` 是无条件覆盖式写入：旧补丁被 shift 掉，**没有"备份恢复闭环"的记录**——Lore 说"未来完成式 ↔ 探索过程能互换"，常平仓里的旧补丁就是"虽已撤下但可回读的探索过程"。现状 `draw` 只能拉**最新的**一条（`hits[hits.length-1]`），**旧条永久丢失**。Lore 说"保留意义盈余"，就是不该急着丢。
- 好补丁是"一次成功提交的结晶"，但**没有和 journal revision 绑定**——`store` 里的 payload 没带 revision，`draw` 时不知道是哪个 revision 的补丁，**这不叫"可回溯粘附"**，Lore 说新胞腔边界必须粘回骨架边，这个"边界"（revision）都丢了。

**石山重构建议**：
- **扶正到主干（小改）**：`store` 时在 payload 里要求带 `revision` 和 `projectId`，`draw` 提供 "draw by revision" 或 "draw prior-to-revision" 的选项（不新表，只在文件名/内容字段加）。**这一步让常平仓成为"可回溯的骨架上的一段"，而非随机 old-good blob。**
- **保留硬边**：tmp+rename 的原子写、SAFE_NAME 与 hash 双键防撞、GRANARY_STORE_CORRUPT 严格抛——都是硬边，不碰。

---

## 10. `runtime/hub_router.mjs`（67L，in=1）

**真实作用与现状定位**：**in=1（adapters/http.mjs）**。薄的 HTTP-facing router，聚合 6 个制度 hub 的只读 snapshot + crisis（含 memorial 的门限 + vitality）+ 周期审计（`startPeriodicAudit` 定时轮询项目审计，1h/24h 按高并发）。

**被 Gemini 想简单的地方**：
- `startPeriodicAudit` 是唯一"自动化"路径，但**它只调用 `desk.auditProjectChain`（破封→冻结）**——**只做"事后破损检测"**，不是 Lore 说的"根意图之树沿骨架边生长并监视同伦类不变"。当前周期审计是"每天拿一次封条是否还在"的震动器，没有"枝蔓延时是否还在同伦类"的连续监视。
- `crisis.vitality` 返回 `computeInstitutionalVitality`——这个方法诚实地返回 UNKNOWN 无样本（好）。但**router 把它包进 `crisis` 分组，而不是当成主干监控的一等公民**——**制度活力是 Lore 说的"根意图生长史"的体温计，应该是主干读，不是旁路读**。
- `snapshot(kind)` 只覆盖 6 个 hub 的只读汇总，**没有 `runTask` 或 `getResidualVector` 之类的 facade 主干读**——**观测台看不见主干，只看枝叶**。

**石山重构建议**：
- **动态延伸扩展**：`startPeriodicAudit` 里加**同伦类不变性 tick**（调用 `chain_auditor` 的 `homotopyClassHash` 比对；零新表，落在 chain_auditor 已有 dataDir 里）。
- **扶正到主干**：`crisis.vitality` 上提成和 `snapshot` 同级的入口（比如 `vitality()` 顶层方法），作为 Http 观测面的头等公民——**它是 Lore 里"合生是否在活"的体检项**。
- **保留硬边**：`EMPTY_PROJECT_ID` 拒绝、`UNKNOWN_HUB` fail-closed、周期性 timer unref——不要碰。

---

## 11. `runtime/ingest.mjs`（149L，in=3）

**真实作用与现状定位**：**in=3（facade + facade_helpers + self_cognition）**。本地仓库摄入：符号链接环安全遍历、sha256、import 邻接、`completeness: COMPLETE/PARTIAL` 诚实标注（unreadFiles/missingImports/unresolvedImports 全部声明）。`computeReverseImpact` 做反向影响传播 BFS。**本批质量最高的工程模块之一**。

**被 Gemini 想简单的地方**：
- 被当"读仓库 + 建 import 上图"用，但 Lore 里**它其实是"意图要立体化的外部世界的一份代表性截面"**——**ingest 出来的 `files/adjacency` 就是"世界认知侧提供的粘附锚点集合"**。`computeReverseImpact` 从改动点沿邻接反向找依赖，**这正是 Lore "新胞腔边界沿已有骨架"的反向诊断接口**。现状只有 `evaluateLocalImpact` 拿来做"改完是否完整"，**没有把 `computeReverseImpact` 的输出喂回 `evaluateRoute` 或 `evaluateGate` 作为"哪些骨架上已有胞腔会被牵动"的评估**——**知识图谱就摆在那儿，没接进决定环**。
- `unresolvedImports`（动态非字面 import）与 `missingImports` 的区分很诚实，但**没有接上"缺失锚点"的概念**——Lore 说交叠处如果缺一部分则是 cocycle 破裂需要补探针，`missingImports` 就是"世界锚点缺口"，现状是报告，不喂进 `introspect`，**探针补采入口被忽略**。

**石山重构建议**：
- **扶正到主干**：`computeReverseImpact` 的输出在 `evaluateLocalImpact` 已经能拿到 `affectedFiles`——现在让它**顺手喂给 `evaluateRoute`** 作为候选的"骨架牵动半径"惩罚项（影响面大的路由在 Pareto 前沿里自然下沉）。**这不是新引擎，是把已经算出的结果交给下游**。
- **动态延伸扩展**：`missingImports` 在 explore 模式下必须变成 `gather_evidence` 探针候选——探索阶段看到 world anchor 缺口，进自省轨迹。零新表。
- **保留硬边**：`completeness` 诚实枚举、符号链接环防护、`maxFiles` 硬上限——保真硬边。

---

## 12. `runtime/institution_hub.mjs`（110L，in=1）

**真实作用与现状定位**：**in=1（facade）**。聚合 7 个制度件：granary / yellowBoard / legitimacy / scorecard / treasury / invariant_sentinel / 以及 tour 恢复。核心几个闭环：`recordGoodPatch`（写 granary + scorecard success + sentinel + treasury 一起），`recordFailure`（co-liability 分担判分），`runTourAndRecover`（拓扑巡检出 red 就发黄榜、从常平仓拉补丁调 `applyToWorld` 重建，成功就撤黄榜），`arbitrateGoalChange`（legitimacy.regency → abdicate fromPostSha/toPreSha → onApproved），`checkNodeCapability`（RETIRED 拒，DEGRADED 只

---

# 批次 4：runtime Part 2 (14)

# 逐文件批注 · runtime part 2 (14 files)

先把皇帝的那句话放到最前面,因为它是这一批的**判词**:

> 「好视图 / 边与体 / 铺点铺线铺边 / 立体空间体积 / 自由态」的作用被想得太简单了,很多本来可以**动态多处复用**的 Core 被挤到了犄角旮旯里,堆成了石山。

对照这 14 个文件,这句话几乎每一行都在命中。下面逐文件说。

---

## 1. `runtime/learning.mjs` (235L | in=3)

**1) 真实作用与现状定位**
被 `facade` / `facade_institution` / `self_cognition` 三处调,是全批 in 数最高、最"在主干上"的文件之一。对外暴露的能力本应是**多条支线共享的记忆基座**:
- `signJournalReward` / `verifyJournalReward` / `settleVerifiedReward` — HMAC 签名奖励 + 延迟结算进 `createDelayedUcb`（UCB 银行来自 `dims/I.mjs`）；
- `proposeSkillChunk` — 带 holdout 门控的技能固化,版本化(`prevVersions` 最多 5 版),`revokeLearnedSkill` 支持回滚到旧版；
- `distillCandidateRule` / `consolidateAndPrune` / `recallTransferableRules` — 现象→机制→结构规则的蒸馏流水线,有 `conflictPool`；
- `recallApplicableSkills` / `recallCounterexamples` — 按时效、boundary 范围检索,带反例。

**2) 被 Gemini 想简单的地方**
- **它被写成了"两种互不搭话的存储"**:`skills` 是 holdout 技能库,`candidates/solidified` 是"结构规则"库,**两套并存、各有自己的索引、各有自己的过期与晋升,彼此零交集**。这正是"石山"的经典病灶:同一个 Core 目的(从反复观察里长出可复用的知识)被切成了两座相邻的石堆。
- **`prevVersions` 的"版本金字塔"被想成了版本备份**,其实它天然就是 lore 里说的**"层递归 / 铺点→铺线→铺边"的粘附链**——一次 `proposeSkillChunk` 是在旧骨架边上咬合进一个新胞腔,`restorePrevious` 是**沿粘附链退回**。这条路可以承担:`learning` 里任何一次"技能升级/降级"都能给 `topology_tour_inspector` 提供**回溯链证据**,也可以给 `precedent_book` 提供"同案同判"的引用。
- **HMAC 签名的奖励是"可错性"的物理化身**——它本来应该在 `reinforce`/`settle` 之后立刻挂到**同一条事件流**(journal)上,与上批说的"探针签名"共享一套**可回溯粘附**。但当前它只在 learning 内部闭环结算,reward 的**来源(precedent / holdout / 探针)**没有回写为 journal 事件,失去"外部锚"证明。
- **`counterexamples` 被当反例列表**——本来它是"好视图交叠处的 cocycle 破裂样本",可以反向铺进 `behavior` 的口事件,作为"这处不可靠,需要补探针"的信号。

**3) 石山重构建议**
- **扶正到主干**:把 `createDelayedUcb`(从 `dims/I.mjs`)与 `recall→settle` 的**每一次调用**都写一条 journal effect(`kind: 'reward_settled'`,带 `signedEnvelope.keyId`),让 `chain_auditor` 能审计 reward 路径。**这是把 learning 由"孤岛"变"主干节点"的最小动作**。
- **合并瘦身**:`candidates/solidified` 与 `skills/prevVersions` 收敛到**一套记录结构**——统一"从观察长出、可演化、有证据链、有反例、有版本"的技能/规则块(可命名 `knowledge_cell`),`proposeSkillChunk` 的 holdout 与 `distillCandidateRule` 的 recurrences **变成同一晋升阶梯的两个门**。**零新造,纯合并**。
- **动态延伸扩展**:`recallCounterexamples` 输出直接喂给 `behavior` 的探针构造,成为"铺边"候选来源;`recallTransferableRules` 在 `facade` 里作为 `behavior` 决策的**先验清单**——不是装饰,而是必须出现≥1条被外部锚验证过(锚即 reward 的 HMAC)。
- **保留硬边**:`verifyJournalReward` 的 `timingSafeEqual`、`KEY_REVOKED` 与 `HOLDOUT_GATE_REJECTED` 是**不可让渡的硬边**,一块都不能降级。
- **降级退役**:`MAX_PREV_VERSIONS=5` 的硬上限本身合理,但**该是配置不是常量**,让 `learning` 能在跨项目调用时被调到更宽,不至于被截断成"丢掉老骨架"。

---

## 2. `runtime/legitimacy.mjs` (104L | in=3)

**1) 真实作用与现状定位**
in=3(`chain_auditor`/`facade`/`institution_hub`)——**它在主干上,但在干什么?** 全部是 governance 里的"abdicate/regency/legacy task reverification"三类记录加三层仲裁(`seal > tour > granary`),外加 ESB 物理急停。**它本来是"政权连续性/交接"的唯一真理源,但当前它自己的 `arbitrate` 只读三个布尔/数量,退化到接近一个"打分板"。**

**2) 被 Gemini 想简单的地方**
- **`arbitrate` 的三层(tiers)几乎就是 `node_scorecard_engine` 里"三条政令 + `board` 里 success-failure-missedBlocks"的镜像**——**又一个平行打分板**!`legitimacy` 的 tier 应由"外部锚证据"决定(比如 `precedentBook` 的 override、"`topology_tour_inspector` 的 passA/passB/passC"、`treasury` 的预算结算验证),而不是内建 tier 打分。**这就是"本可动态复用却切成石山"的典范。**
- **`enterRegency` / `exitRegency` / `reverifyLegacyTask`** 都在**独立的 `regency.jsonl`** 里——它没有和 `journal`/`world_snapshots` 同源,这个 append-only 文件本身就是一个"野路子状态库"。而 lore 明确说:合生切面必须**回写快照**、跨版本绑定。它本可以是 `world_snapshot` 的一个 **variant**,而不是第四个文件。
- **ESB 物理急停**被降级成一个文件存在性检查(`isEsbLocked`)——它本应是**世界层面的"冻结胞腔"**,可被 `behavior` 的 `atomic_swap` 检测到,也可被 `sop_machine` 的 `triggerVeto` 唤起。现在它**没在任何一个 SOP 转场的证据规则里**。
- **`validateContinuity`** 只检查 seq 连续——它本可以是"**铺点→铺线的合法粘附**"(每条 `abdicate` 的 `fromPostSha==toPreSha` 就是边界咬合,seq 连续就是"追踪路径不断")两重条件,当前只查了一半。

**3) 石山重构建议**
- **扶正到主干 / 降级退役**:`arbitrate` 的 tier 打分**剥离**,改为**读取 `precedentBook.recordDecision` 的裁决与 `topology_tour_inspector.passA/B/C`** 作为外部锚,`legitimacy` 只保留"读证据、返回裁决"的身份,不再自研打分。
- **合并瘦身**:`regency.jsonl` 与 `legacy task` 记录,写进 `world_snapshots` 的 `variant`(或写进 `journal` 的 effect 流),不再有第四个存储;`isEsbLocked` 提到 `behavior` 的**口**级别:任何写操作进入 `atomic_swap` 前先过 ESB — 让物理急停**接回动态闭环**。
- **动态延伸扩展**:`validateContinuity` 加入"每条 abdicate 的边界咬合"校验,把**交接链**变成**拓扑粘附链的证据输出**,直接可被 `topology_tour_inspector` 消费。
- **保留硬边**:`SEAL_MISMATCH` 与 `FORBIDDEN` 政令不可动;`LEGITIMACY_STORE_CORRUPT` 的 Fail-Fast 不可动。

---

## 3. `runtime/metronome.mjs` (69L | in=2)

**1) 真实作用与现状定位**
被 `facade` 与 `adapters/proxy/forwarder.mjs` 调。**它的"读"(extractToolProposalsFromJson/Sse)被 forwarder 真正用**——但**它的"写"(recordProxyObservation)只落一张 `governance_trace` 表**,且没有明显证据回流到 `behavior` / `learning` / `legitimacy`。** 这是真正的**"犄角旮旯"**:它的数据被写进去,却几乎看不到被人读。

**2) 被 Gemini 想简单的地方**
- **`governance_trace` 就是一条"铺线"事件流**,它本该被用作:
  - 给 `behavior.mjs` 的评估函数**提供外环证据**(一次代理交换里的 tool_proposal 是候选"铺边")；
  - 给 `learning.mjs` 的 reward 提供**外部锚**："这次调用是否触发了被拦提案,拦得对不对"；
  - 给 `legitimacy` / `node_scorecard_engine` 的 `emit` 提供**失败/成功信号**。
- **`extractToolProposalsFromSse` 对 SSE 的解析被想成 just-parse**——但它其实是"**世界认知的探针签名**"来源:tool_proposals 是模型认为"世界能做什么"的断言,代理拦住是"世界实际不让"的失配。**即"失配碰撞"(lore 环 2 的阻力面)** 在代码里的唯一物理化身,现在只被静默记账,没往任何环上回流。
- **proxy forwarder 的 `truncated` 字段**是"响应被裁"的**失真标志**,本应是"好视图的不完整交叠"——**必须让下游知道这一条不是完整不变量**。

**3) 石山重构建议**
- **扶正到主干**:在 `facade` 的 `afterRunCommit` 里**让 `recordProxyObservation` 的回传结果参与 `learning` 的 reward 签名**——`eventId/decisionId` 从 trace 里取得,把"代理观测→tool_proposals→拦不拦"变成 `signJournalReward` 的**证据来源**,reward 有了外部锚。
- **动态延伸扩展**:`extractToolProposals*` 作为**唯一探针构造器**,给 `behavior` 的"探针计划"输出候选 (proposal_name, mode, truncated)。**保留原函数,只是给行为层接线**。
- **合并瘦身**:`truncated` 字段同时在 `journal` 与 `governance_trace` 里表达,由 `facade` 一处写多镜,不再各写各的。
- **保留硬边**:闭包注入(`exec/run/all` 而非 db handle)的设计非常好,不可降级。

---

## 4. `runtime/node_scorecard_engine.mjs` (157L | in=2)

**1) 真实作用与现状定位**
在 `hub_router` 与 `institution_hub` 中调。**它是最典型的"平行石山"**:一套完整的三账本(limit/emit/recheck)+ 连坐(upstream miss)+ 超支累计(`createOverreachAccumulator`)+ 第四账本(`createInstitutionScorecard`,cross-ledger 重算 pulse/appeal/nine-step)。**它与 `legitimacy.arbitrate`、`yellow_board`、`precedent_book` 有大量语义重叠但它自己打分、自己记账。**

**2) 被 Gemini 想简单的地方**
- **`issueLimit` / `emit` / `recheck` 这套账本是"铺点→铺线→铺边"的点状核心**——每一次 `issueLimit` 是**在骨架边打一个点**,`checkOverdue` 是**沿骨架边看谁被违约**(cocycle 破裂检查),`recheck` 是**粘附的补片**。"未过期的 recheck 才能满足这条 limit"(源码刻意如此)正是"新胞腔边界粘附到已建骨架"的严格含义。
- **`propagateCoLiability` 的 0.3 / 0.1 系数**是**"边与体的共享系数"**:同一个失败可以被两个节点分账,因为两者共享那条边(该失败的边界)。这个函数本身就是"边与体"的物理实现——**但它没被任何拓扑穿越器、tour 或 sheaf 检查读**,成了单独的数值函数。
- **`createOverreachAccumulator`** 累计 `ratio>=0.9` 到 3 就 freeze——**这是"探索期的失真蔓延检测"的误名**:阈值比 lore 说的"同伦保形扩张"判据更粗暴,只看**频率**,不看**是否还在根意图骨架里**。可用 `legitimacy.arbitrate`+`learning.recallCounterexamples` 做**拓扑判据**,而不是纯计数。
- **第四账本 `createInstitutionScorecard.recompute` 与三个文件 `pulse/appeal/nine_step_ledger.jsonl` 直连** —— 它其实是**跨账本 sheaf glue 的唯一检查**,应该给 `topology_tour_inspector.heavy` 的第一个天然用例(见下)。

**3) 石山重构建议**
- **合并瘦身(强建议)**:`legitimacy.arbitrate` 与 `node_scorecard_engine.board` 是同一种"三层决断"的**两座平行山**,合并到**一套 tier 决断**:scorecard 提供现状,legitimacy 决定政权,precedent 记录先例。三者共享一个 `decision_ledger` 视图,而不是三个各自打分板。
- **扶正到主干**:`propagateCoLiability` 的系数**提高到可配置 + 由拓扑遍历(self_cognition/tour)验证**——确保"共享边"是拓扑上真的共享。这是让"边与体"不只是比喻、而是**被检的契约**。
- **降级退役**:`createOverreachAccumulator` 的纯计数逻辑退役为"**辅助告警**",正式冻结判据改为"`topology_tour_inspector` 的 `passA/B/C` 或有 sheaf 破裂才 freeze",消除粗糙的数值误判。
- **动态延伸扩展**:`createInstitutionScorecard.recompute` 提供**显式命名接口**给 `topology_tour_inspector`:令其读"pulse/appeal/nine-step"三账本的完整性、一致性、无缺口,结果写进 tour 的 passB 里。**这是现成的、不需新造的 sheaf 检查。**
- **保留硬边**:`ORGAN_NODES` 常量、DEGRADE_AT/RETIRE_AT 硬阈值不可动(治理层硬边),`SCORECARD_STORE_CORRUPT` Fail-Fast 不可动。

---

## 5. `runtime/outbox_recovery.mjs` (199L | in=1)

**1) 真实作用与现状定位**
in=1(`facade`)。它是"**事务性外发** + 崩溃恢复 + 隔离 + 一次性决议令牌"的唯一实现。**当前只有 facade 一个调用者,但内部能力足够全**(stage/apply/quarantine/resolve/recover/失败动作黑名单)。**它是一个被压在犄角旮旯里的主干能力。**

**2) 被 Gemini 想简单的地方**
- **`outbox_effects` 表本身就是"铺边"的物理层**:一次 `stageAndApplyFileEffect` 是"我要在 target_path 这条边上粘一个内容",`pre_image_sha256` 是**边界的旧像**(用来证明粘附前后可回溯),`expected_sha256` 是**新像**。**"同伦保形扩张"的判据在这里具体到了 SHA256。** 这部门不该只被 facade 一个人用。
- **`isActionBlockedByPriorFailure`** 的规则(同一 `evidenceRef` 重复→仍旧拦截)是**"探针自证"的硬阻止**——lore 明确说:"去掉探针结果、选择不变就退化为闭门脑补,必须至少有 1 个 anchor 被使用。"这里就是那个 anchor 的 physical enforcement,应该是 `learning` 的 reward 结算前置条件。
- **`failed_actions` 表** 被埋在 `ensureTables` 里,无 journal 事件——这本身就是**"从探针签名到 learning"的失联点**。本该在 `recordFailedAction` 时给 journal 写一条 effect(`kind: 'probe_failure_anchored'`),**带上 evidenceRef**。现在这个证据链断了。
- **`resolveQuarantinedEffect` 的 FORCE_APPLY_BLOCKED_SUPERSEDED** 是"新胞腔不能覆盖新粘附"的硬约束,很好——**但 `outbox_audit` 表没人读**。它可以给 `legitimacy.arbitrate` 提供"同案异判"的反例,该被读的。

**3) 石山重构建议**
- **扶正到主干**:不止 facade——**`metronome.recordProxyObservation` 的写入、`learning.settleVerifiedReward` 的落盘、`legitimacy.abdicate` 的追加**,全部走 `stageAndApplyFileEffect`(对文件式)或对应的 outbox 表式,让**所有"生效写入"共享同一条原子通道**。**这不是新造,是让 outbox 从"被压榨"变"主干"**。
- **动态延伸扩展**:`recordFailedAction` 后写一条 journal effect(`evidenceRef` 打头),并把这条 effect id 反馈给 `learning.recallCounterexamples`——形成"失败→反例→下次探针"的**动态粘附链**。
- **合并瘦身**:`outbox_audit` 表被 `legitimacy` 与 `precedent_book` 两边同时读,只读一次、形成**统一引用**;`failed_actions` 与 `learning.counterexamples` 做到**字段一致**(至少 `evidenceRef` 是共同 key)。
- **保留硬边**:`atomicWrite` 的 tmp+rename、`resolveInTransaction` 的 `BEGIN IMMEDIATE`、`FORCE_APPLY_BLOCKED_SUPERSEDED` 与 `SUPERSEDED_BY_NEWER_APPLIED`、以及"COMMIT 后再触盘"的顺序,全部不可动。这是本文件最漂亮的地方。

---

## 6. `runtime/precedent_book.mjs` (100L | in=2)

**1) 真实作用与现状定位**
in=2(`chain_auditor`/`hub_router`)。**`recordDecision` 的同案同判(`CITATION_REQUIRED` + 合法 deviation 三因 + `overturn` 独立复审)** 是最贴近"**好视图交叠相容**"的代码——它在检查"两个裁决是否在第一层级(既有 precedent)上相容"。但:
- **`recordDecision` 的 `facts` 字段从未做过任何一致性/模糊性比对**。它是字符串/对象,但 `citation` 的锚只看 `caseId + category`,**没看 "facts 是否真同"**。
- **`overturn` 只查 `reviewer !== owner`**,没有任何**"改判必须挂外部锚"**——这违反 lore"可错性必须有外部锚"的硬条件。

**2) 被 Gemini 想简单的地方**
- **`precedent_book` 就是 `learning.mjs` 结构规则的"司法对应物"**:两者都在做"同一现象反复出现→沉淀成规则→冲突进 conflictPool"。**当前平行双核,可共用同一份记录结构**,由 `learning` 统一"堆量/晋升",由 `precedent_book` 统一"引用/改判",**一个做知识阶梯,一个做引用阶梯**。这是"石山"同源两座。
- **`overturn` 的 `basis` 三因(NEW_FACTS / LAW_MISAPPLIED / INVALID_DEVIATION)** 与 `recordDecision.deviation.reasonType` 的三因(NEW_LAW_SUPERSEDES_OLD / FACTS_MATERIALLY_DIFFERENT / PRECEDENT_MARKED_DOUBTFUL)**存在语义重叠**,但代码没做"`overturn` 的 basis 必须能回溯到对应 deviation"的校验。**这是"铺边不粘合"的活生生示例**:两套枚举各走各的。
- **`createAppealReview.review`** 挂 `correctionEntry` 时用 `lastSeal` 链——很好的"**铺点→铺线**",但**这条 seal 链没有向 journal 回写**,外部无法验证"上诉是否真改判、改判后 precedent 是否失效"。**`legitimacy.arbitrate` 的三 tier 里那块 `sealValid` 本应消费这条链。**

**3) 石山重构建议**
- **扶正到主干 / 合并瘦身**:`precedent_book` 与 `learning.mjs` 的 `distillCandidateRule/consolidateAndPrune` **共用一个"规则记录"结构**(`structuralRule / boundary / recurrences / counterexamples / versions`),`precedent_book` 的身份收敛为"**引用与改判视图**",不再自己存一份结构。
- **动态延伸扩展**:`overturn` 必须**绑定一个引用号**(要么新 `basis` 有的 deviation,要么 `chain_auditor` 的 cited precedent id),直接写回 `precedent_book.jsonl` 并同时写一条 journal effect。**让 `legitimacy.arbitrate` 的 `sealValid` 消费它**。
- **保留硬边**:`SELF_OVERTURN_FORBIDDEN`、`SELF_REVIEW_FORBIDDEN`、`CITATION_REQUIRED`、`INVALID_DEVIATION` 全部硬保留;append-only JSONL 不可改为可删可改。

---

## 7. `runtime/quarantine.mjs` (54L | in=2)

**1) 真实作用与现状定位**
in=2(`chain_auditor`/`facade`)。** exile → rehabilitate** 一个非常干净的"隔离→需独立无回归 V 才能复归"的闭环。**它自己做得很好,但"很好"恰恰说明它被降级成独立石——只有 `chain_auditor` 与 `facade` 用了,in=2,而 `legitimacy.regency / sop_machine.triggerVeto / overreach freeze`** 全都忘了这个隔离区。

**2) 被 Gemini 想简单的地方**
- **`exile` 与 `rehabilitate` 用的是**"边界** `verifiedBy === last.by`"的硬碰撞检查——这其实是"**同伦保形扩张的可回溯粘附**:隔离的是谁、谁认证解封,**两条边界不能是同一人**。**这同一约束**在 `precedent_book.overturn` 也出现过(`reviewer !== owner`)、在 `legitimacy.regency` 也有(`appointedBy`),但**三处各写各的,没抽共用 guard。**这才是"本该 Core 被挤到犄角旮旯"的典型——
- **`regressionFree` 是个布尔**——**lore 明说不能只有布尔**:"必须存在至少一[外部锚被使用]";布尔若不能溯源到某次 `chain_auditor` / `tour` / `verify()` 的**改名输出**,就是装饰。
- **`exile` 与 `SOP_STATES` 的独立性**:`S6_VETO` 触发后,冻结的是**当前 body**,但 current body 也可能被 `exile` —— **两条线并行,互不知情**。`sop_machine` 可以查 `quarantine.isExiled()` 作为"是否冻结"的**拓扑判据**,而不是只靠 activeVeto 布尔。

**3) 石山重构建议**
- **扶正到主干**:把"**exile / rehabilitate 边界 = 独立验证者**" 提升为**共用 guard**(可与 `precedent_book.overturn`、`legitimacy.regency` 共享),三个调用点**都从同一函数读**;`regressionFree` 强制要求 `evidenceRef`(或 `tourResultId`),否则拒绝,不接收裸布尔。
- **动态延伸扩展**:`quarantine.isExiled` 作为 `sop_machine` 冻结判据、`behavior` 口事件过滤、`legitimacy.arbitrate` 的**强制 recuse**来源(已被 exile 的 body 必须**直接输**给另一体)——**让三处都收敛到这一处**。
- **保留硬边**:append-only + `QUARANTINE_STORE_CORRUPT` + `INVALID_REHABILITATION` 不可动;**共享文件 reload 的机制(loadedSize 缓存)** 别丢,这是**跨实例一致性**的活例子,应被其他共享文件型 Core 举一反三。

---

## 8. `runtime/registrar.mjs` (44L | in=1)

**1) 真实作用与现状定位**
in=1(`hub_router`)。**"条款 ↔ 代码存在性"** 的对账——**这是本批"最被挤在犄角旮旯"的一个**。它自己有 `register` / `auditExistence` / `list`,但:
- **它的 `auditExistence` 无人调**,除非 hub_router 主动要它跑——**它本该是 `self_cognition.inspectSelfCapabilities` 的直接上游**。
- **`handleFn` 字段** 写进 ledger 后**从未被验证**(只验证 `codePath` 存在),这个字段实际上装饰。

**2) 被 Gemini 想简单的地方**
- **这就是 lore"铺点→铺线"的直接物理层**:"clauseId"是**意图骨架上的点**,`codePath` 是**命题**,"存在性可检"是**粘附锚点**是否还在。**它本该按 `topology_tour_inspector.passA` 的方式被定期巡检**,而不是靠 hub 偶尔叫一下。
- **`contract` 字段** 写进 ledger 但**没有在 audit 里校验**——它应该是 `kexley.checkContract`/`registry/contracts` 的接线点,让"条款声称的契约"与"代码实际接口"可比对。**这是"好视图交叠处 cocycle 检查"的绝佳物理现场**,现在完全没接。
- **`.tmp` 原地发布 + rename 的原子性**做对了,但**并发 `register`** 有 last-write-wins 嫌疑(`load` 读 fresh,再 `write`——中间有 race)。共享文件型应当用 file lock 或 append-only。

**3) 石山重构建议**
- **扶正到主干**:`auditExistence` 成为 `self_cognition.inspectSelfCapabilities` 的**必跑前置项**,和 inventory 校验同频;**`self_cognition` 的 `capabilityStatus==='PARTIAL_UNVERIFIED'` 至少要由 registrar audit 的输出回填**。**零新造,只是接线**。
- **动态延伸扩展**:`auditExistence` 增加 `contractMatched` 一项——用 `kexley.checkContract` 对 `contract` 校验 `codePath` 里导出的 **exports**;这一点会让"条款声称的契约"与"代码实际"之间**任何缝隙都暴露**。**这就是"好视图交叠相容"的物理化**。
- **合并瘦身**:`register` 的 `.tmp` 写法改成 append-only JSONL(与 `outbox` 的原子通道共用),消除并发 race;`handleFn` 字段要么被验、要么删——**别让"装饰字段"误导人**。
- **保留硬边**:`REGISTRAR_LEDGER_CORRUPT` Fail-Fast;`INVALID_REGISTRATION`。

---

## 9. `runtime/secret_memorial.mjs` (76L | in=1)

**1) 真实作用与现状定位**
in=1(`hub_router`)。**密奏(两道用户态:chancery 只见 placeholder、censor 见全文)+ 申诉(`fileGrievance` / `closeGrievance`)**,附**逾期上报**机制(`checkOverdueEscalations`)。

**2) 被 Gemini 想简单的地方**
- **`chancery 只见 placeholder`** 是**"好视图交叠区只看相容部分,不看细节"** 的隐喻——**这就是 lore 说的"好视图:交叠处相容但不必全暴露"**。但当前的"placeholder"只暴露 `memorialId + at`——**"交叠区"太窄了**:完全可以再暴露**摘要 hash、主题、是否逾期**等。(lore: 交叠越充分、相容越严格,整体立体化越不失真。这里曝光得太保守,等于把好视图用窄了。)
- **`checkOverdueEscalations`** 只把 escalate 写进 `secret_memorial.jsonl` 一遍就不再写第二遍——**它没有进入任何"循环再升级"的机制**。原代码明确 `if (prev > 0) continue;`——**这就是"好的循环被想简单了"**:escalation 本该是**递阶**(prev=1→2→3),每逾期一档就升一档,而不是只升一次。**这是本文件最直接的价值减损点**——放一个 `if prev>0 continue` 就废了整个升级上升梯。
- **`closeGrievance` 的 SILENT_CLOSE 拦截做对了**,但**没有向 journal 回写**,同上一批,治理动作没进唯一的 event stream,导致外部不知"这申诉是被合法关闭还是被压下去"。
- **`fileGrievance` 与 `learning.distillCandidateRule.counterexamples` 无联**——**申诉的本质是"好视图交叠处的 cocycle 破裂报单"**;它本该输出一条反例给 learning,构成"**被隔离的申诉→下次探针签名**"的闭环。

**3) 石山重构建议**
- **扶正到主干**:`submit`/`fileGrievance`/`reply` 都**写 journal effect**,让它成为 chain auditor 的可见事件;**这是"申诉最终是否被回复"的可审计化的必要条件**。
- **动态延伸扩展**:
  - `checkOverdueEscalations` **去掉 `if prev>0 continue`**,改为**每期加一档(至设定阈值)**,写入 `escalatedLevel` 递增;并回写 journal effect;
  - `submit` 给 `placeholder` 加 `summaryHash`——让 chancery 侧能看到"主题维度"而看不到正文;这是"好视图"扩展。
- **合并瘦身**:`grievance_book.jsonl` 与 `secret_memorial.jsonl` 可以合为同一 append-only 流(以 `type: 'memorial' | 'reply' | 'escalate' | 'grievance' | 'grievance_close'` 为区分),统一 `hub_router` 的读路径;把两个文件的读改一次。
- **保留硬边**:`EMPTY_REPLY_FORBIDDEN`、`SILENT_CLOSE_FORBIDDEN`、`INVALID_MEMORIAL` 全部硬保留;`URGENT/PUBLIC/SECRET` 三档 TTL 硬保留。

---

## 10. `runtime/self_cognition.mjs` (95L | in=1)

**1) 真实作用与现状定位**
in=1(`facade`)。**`inspectSelfCapabilities` + `evaluateCapabilityRequest`** 是全批中**最直白地对接 lore"元意识→自我认知"** 的代码。但:
- **它里面 8 个 `CAPABILITY_DEFS` 硬编码**——是"自我认知"的**静态列表**,不是真从 registry 读出来。这是石山病灶:`capability` 与 `orchestrator`/`mcp/registry`/`wish` 等**实装路径**可以真读,这里却是手写。
- **所有 `inventoryIds` 存在性依赖 `contracts/inventory/*.json`** ——那这一层"inventory"与本文件互为**半静态文件**,没走"exist verify in code"的自省。

**2) 被 Gemini 想简单的地方**
- **"self认知"要的是"读自己"**——**但这里的"自己" = 一叠手写 CapabilityDefs + 一叠静态清单文件**。真正的"self认知"应该是:`registrar.auditExistence` 读 real codePath、`topology_tour_inspector.passA/B/C` 读 real data、`chain_auditor` 读 real journal、`node_scorecard_engine.boardAll` 读 real scorecard——**拼一份"活着的自画像"**。当前这份**没读业务状态,只读文件存在性**——这正是 Gemini 想简单的地方:以为"读文件就在,自认知就成立"。
- **`evaluateCapabilityRequest`** 是一个"**请求→能/不能**"的二元判断,但 lore 明确说"允许多义留存,不落地单候选**"——**当前它把"不可用 capability"直接判 `beyondCapability: true`,丢了候选(该 capability 的替代、下一步探针等)**。它应该保留**候选集**:`availableAlternatives / nearAvailable / needsVerify` 三段结构。
- **`cacheTtlMs = 0` 的显式无缓存**是**好的**,但**没人用它的"现读"信号**:它每次调用都重读文件,本可让 `facade` 的 `afterRunCommit` 周期性触发一份 `self_snapshot`,供其他 Core 看。**这份自画像被想成了"一次性开销",不是"持续性的快照切面"。**

**3) 石山重构建议**
- **扶正到主干 / 合并瘦身**:`CAPABILITY_DEFS` 改为**从实际 registry + orchestrator 路由表聚合**(动态生成,不再手写);`inventoryIds` 校验收紧为"**真校验过模块 exports**"(用 `kexley.checkContract`),让 `VERIFIED` 语义真。**这条合在一起的改动会让本文件从"手写白名单"变"活的自认知"。**
- **动态延伸扩展**:`evaluateCapabilityRequest` 输出**三段**:
  - `verified`(可立即用)
  - `nearAvailable`(**存在但未 VERIFIED** —— 该开探针)
  - `unavailable`(无对应 code)——**保留候选不坍缩**。
- **扶正到主干**:让 `facade` 周期性落一份 **`self_cognition_snapshot`**(写到 `world_snapshots`——与 lore 环 5 里"快照沉淀

---

# 批次 5：adapters (前 6)

# adapters 7 文件逐个精读 · 石山重构诊断

> 读前定调：本批是**整个系统唯一的“世界面/外部接触面”**——HTTP 入口、SSE 代理、MCP 27 工具、CUA 桌面桥、多会话文件桥、wish 放大器、护栏。Lore 的原典说的是「世界不是被『问』的，是被**碰**、被**读回映**、被**失配逼分化**的 resistive world」（世界照见论 §一）；「铺点→铺线→铺边→圈面→成体，边界咬合到已有骨架，好视图 = 交叠处**相容度**」（立体体积论 §二）。所以石山判据在此格外锋利：**adapter 层本应是「世界照见与外部锚定」的那只手，现在却被压成了「一堆被动的静态只读回显 + 一层薄薄的门禁开关」**，缺的不是文件，是**动态、可复用、会回呼、会累积多义候选**的那副活的骨架。

---

## 1. `adapters/bridge.mjs` (125L · in=2 · 被 `self_cognition.mjs` + `http.mjs` 调)

**真实作用 / 现状定位**
多会话外部软件桥：会话表 + `probe/attach/execute/rollback/detach/list`，含 `file_write` 的原子写 + 落盘前 sha256 快照 + 磁盘冲突检测（`ROLLBACK_DISK_CONFLICT`） + 幂等键。**真做事的只有 `execute` 一条 path，`probe/attach/detach` 都是一次性门禁**；`probe` 只被调用一次拿 healthy，之后无周期性探针。整个 map 是一个**只增不删的会话桶**（`list` 返回所有会话，但不"用"任何一条结果），`sessionOf` 才是真核心（旧会话被 `view` 成计数快照就搁置了）。**判：被挤到犄角旮旯的“可以活的多会话世界面”**——它实际上就是 Lore 里"只读世界照见"的雏形（`probe`），但被写成了**只读回显一次**，无多义、无候选散射、无失配回馈。

**被 Gemini 想简单的地方**
- 把 `probe` 当成**布尔的健康开关**，而不是**世界照见的最小探针**（世界照见论 §二 环 2）：`healthy:true/false` 是丢掉表征的塌缩！探针应有的 4 类**失配回映签名**（阻力/一致性/可达/费型）一个没记，`probe` 返回的 `state` 又是 bridge 自己的 FSM，**世界替你做候选分化的那一下彻底没了**。
- 把 `file_write` 当成"写盘小工具"，而不是**世界锚定 + 可逆交错（chiasm）的活对象**——`prevContent`/`postSha256` 明明已经把"此刻的世界状态"抓住了，却被下一个调用就丢掉；`rollback` 可以回滚，但**没有把它累积成"世界-自身交错的那段可回读切面"**。
- `list` 做成一个无用的枚举（`view` 只给计数），但它是**多会话并行探索**唯一的窗口——本该能回答"哪些分支已经粘回根意图、哪些悬空"。

**石山重构建议 —— 扶正到主干 + 动态延伸**
- **扶正**：`probe()` 升格为**世界照见的最小只读探针**（世界照见论 §二 环 2）：返回结构升级为 `{ healthy, signatures:{ resistance, echo, mismatch, reachability }, anchorId, ttl }`，写入 `journal.world_snapshots` 的同一快照行（复用现表，不加表）；`http` 侧 `/api/bridge/probe` 成为**环 2 的通用入口**，不是外门。
- **动态延伸**：`execute` 的**已有**幂等键 + snapshotId，正是 Lore 环 5「分层回写」的现成载体——把每次 `file_write` 的 `{prevContent, postSha256, applied}` 作为**合生切面**追加到快照（不是状态缓存），把"多义候选"字段塞进去（本次写失败/写成功/回滚 三种候选的判据与张力），供下一次 `probe` 回读。**改动只加字段与调用点**。
- **保留硬边**：`checkFileTarget` 的 symlink-aware 根限（`PATH_OUTSIDE_ALLOWED_ROOT`）、`atomicWrite`、`ROLLBACK_DISK_CONFLICT`、`replayed` 并发裁决、`IRREVERSIBLE` 判定——这些是**拓扑学上必需的非平凡塌缩防线**，别碰。
- **瘦身**：`list` 的 `view` 加 `lastProbeSignature`、`rootAnchorAttached`（布尔）字段，让它从"枚举"变成"**悬空 vs 已粘骨架**的判读表"（立体体积论 §三：可回溯粘附）。删 `sessionOf` 中冗余 `state: sessions.get(id)?.state` 的二次读。
- **不作**：不新造 `probe_bus`/`signature_registry`——探针签名直接挂快照表的现有 `state` 字段扩展。

---

## 2. `adapters/cua_bridge.mjs` (105L · in=2 · 被 `self_cognition.mjs` + `http.mjs` 调)

**真实作用 / 现状定位**
CUA 桌面桥：注入 driver（绝不 spawn）；`READ_OPS = {read_window, screenshot}` 走只读审批 token（一次性），非 READ 走 `confirmToken` + 不可逆（R2）+ 快照 + audit（敏感窗警告 redacted）。**当前最大问题：`probe()` 只被 `execute` 前隐式调一次，之后无周期探；`auditLog` 只增不读；`usedConfirmTokens/usedReadTokens` 是两个一次性 set（用完即弃，无法回收成推理先验）。** 判：**挤在"一个会点鼠标的审批开关"角落**——本该是 Lore 里对「世界最脆弱、最不可逆的那一层」的**只读最小探针演示器**（世界照见论说的"探针必须只读、写一次就污染澄清"）。

**被 Gemini 想简单的地方**
- `READ_OPS` 的只读审批被当成"安全开关"，而不是 **Gibson Affordance 探针**：`screenshot/read_window` 就是最天然的"**把模糊意图投射为最小只读探针，让世界用现实照出哪个候选能行动**"。现在它被做成"要先审批->调用->结果"这条三段门，**把"候选**先**看世界再选"的两个关键动作（失配签名 + 可逆交错回读）都跳过了**。
- `auditLog` 的 `redacted:true` 被当成 GDPR 隐私开关，而不是 **"**自认知-世界认知同步**留下的滞留结晶"**——Lore 立体体积论说滞留结晶就是已完成的切片，它现在只是 append，**没有反向被 `probe` 或 `executeRead` 回读去纠正"这个世界是不是敏感窗"的先验**。`sensitiveWindowWarning` 是常量 true，废字段。
- `usedConfirmTokens` 被当作**幂等用的**（确实），但 Lore 更看重的（世界照见论环 3 §：禁止用"匹配度"单维打分）——**每个 token 本该带上"这次碰世界产生的是哪个候选的失配/回映"这条签名**，现在只剩一个 set，候选结构丢了。
- `rollback` 能回滚不可逆（R2）**吗？** 代码里 `executeWrite` 有 `snapshot` 但结果是 `irreversible:true`——**snapshot 存在的意义是"允许 rollback"**，却被 flag 成不可逆，**逻辑自相矛盾**：要么删 snapshot（不写了），要么改 reversible 判定。**这是真 bug，不是玄学**。

**石山重构建议 —— 扶正 + 动态延伸 + 保留硬边**
- **扶正**：把 `executeRead` 升格为**环 2 的 CUA 版探针**——返回值加 `signatures:{ mismatchRate, windowStability, sensitiveRisk, reachability }`（都是现在 driver.invoke 已能回传的数据结构，不改 driver 协议）；写入 `journal.world_snapshots`（复用现表）。
- **动态延伸**：`auditLog` 从"审计日志"升级为**环 5 分层回写**——`audit()` 里加 `candidateId`、`probeSignature`、`tension` 字段（世界照见论 §一 环 5 的三件套），下次 `probe()` 时**先读回上次的 (candidateId, signature)**，据以区分"候选已被外部确认"vs"纯内部融贯"，形成跨 CUA 意图的先验（挂 `dims/L` 现成的学习结构，不造新表）。
- **保留硬边**：`READ_OPS` 白名单、`usedConfirmTokens`、`GATE_DENIED`、`CUA_DRIVER_NOT_CONFIGURED`、`CUA_PROBE_FAILED` 全部保留。**只加字段，不动门禁**。
- **保留硬边 + 修矛盾**：把 `executeWrite` 的 `irreversible:true` 与 `takeBridgeSnapshot` 两件中**二选一**：要么删掉 snapshot 调用（承认它不可逆），要么在 `rollbackBridge` 里允许 R2 回滚并明写 `reversibility:'R1_forced'`。**这条矛盾不修，后面所有"世界照见靠可逆交错"都在这层断链**。
- **不作**：不新造 `audit_reader`，audit 回读就直接从 `auditLog` 数组尾靠 snapshotId 索。

---

## 3. `adapters/http.mjs` (280L · in=1 · 只被 `hub_router.mjs` 调)

**真实作用 / 现状定位**
**全系统唯一 HTTP 入口**：UI 首页、`/health`、`/api/readyz`、`/v1/*` 代理、MCP/`self`/`sentinel`/`scorecard`/`treasury`/world/bridge/wish/cua/sop 一堆路由；内置 `governance` 门禁（ESB 锁 → 423、SOP frozen → 423、drain → 503）；`/api/ui/snapshot` 是**全息单请求快照**（含 `fourChannels` 的 rootAnchor 诚实返回 `'UNKNOWN'`）；wish 路由**在碰任何 wish 文件前先跑治理门**（`gov.ok===true` 才写盘）；`stop()` 做 drain（等 in-flight，SSE 主动通知 `server_shutdown`）。**判：这里不是石山——这是主干之上唯一的、真正"活的世界面"。** 但它唯独漏了一件事：**`/api/bridge/*` 的 `probe` 没有回馈路由**（`probe` 只能通过 HTTP 门单次被 call，无 `signature/回读` 出口）；`/api/ui/snapshot` 里的 `fourChannels.freedom` 是复合值 `{ activeBranches, canRefuse }` 但 `canRefuse` 硬编码 `true`（**假值，别处 Lore 反复强调诚实 UNKNOWN**）。还有 `/api/cua/audit` 是 GET，但**没把它作为"分层回写"对象挂到 snapshot 里**。

**被 Gemini 想简单的地方**
- `/v1/*` 代理被当**透明通道**，其实它是 Lore 里「**外部立体实际空间 注入 → 未来完成式双向换用**」的唯一外部窗口：**`forwarder` 的 `onObserve` 已经把 `toolProposals` 抽出来了（下面文件 6）**，HTTP 层只需要**把这批 toolProposals 接进 wish/sop 的候选挂起（环 1）**，而不是让它悬在半空。现在这批 proposals 是观后就丢——**世界照见论的"环 1 悬置"在 Http 侧断链**。
- `/api/ui/snapshot` 的 `fourChannels` 被做成"四通道读值"，其实它是 **Lore 里"自认知↔世界认知同步"的唯一读数面板**——`freedom.canRefuse` 硬 true 违反了"诚实 UNKNOWN"原则，`rootAnchor` 用 `'UNKNOWN'` 是好的，**但 freedom.activeBranches 是全量 list length**（没区分"已粘骨架/悬空/漂移"，立体体积论 §三的三条判据一个没上）。
- `wish` 前置 `runTask` 门很精明（治理门在写盘前），但**`facade.runTask` 在这被当成独立事务，"写盘后没有把双分录版本同事务化"**（世界照见论 §三 环 5 / 断点 3 的老病重现）。**写了 wish 文件，dual_entry_postings 与快照版本没绑**——这层在 `adapters/http` 这一侧没补。
- `stop()` 的 drain 是硬的，但**没有把"待 drain 期间已经 observe 的 proposals 写入 DLQ 以便重启回读"**——`guard.appendDlq` 有，但只在 forwarder 出错时用；`wish` 门禁失败时的 `403` **没进 DLQ**（`governance:false` 那次不回写），这违反 Lore 里"失败未被记下就无法作为下一次候选先验"。

**石山重构建议 —— 扶正为活的世界面 + 只加字段**
- **扶正**：`/api/ui/snapshot` 升格为**Lore「自认知↔世界认知同步读数」的正式面板**：`fourChannels.freedom` 增加 `{ attachedBranches, floatingBranches, driftedBranches }`（从 facade.listProjectBranches 的返回里按 Lore §三 三条判据汇总，**不新造 list**）；`canRefuse` 换成从实际门禁状态推（`guard.isDraining()===false && !sop.frozen` → true，否则 `'UNKNOWN'` 或 false）。**删掉假常量**。
- **动态延伸**：在 `route` 里对 `/api/bridge/probe` 的 `execute` 返回值**加一行**——`if (out?.signatures) facade.recordProbeSignature(projectId, out.signatures)`（挂 facade 已有方法，不新造）。这是在 http 层把"世界照见签名"回接闭环的**唯一正确位置**。
- **动态延伸**：`/api/task/run` 里 wish 门失败（`gov.ok!==true`）时，**调一次 `guard.appendDlq({kind:'governance_deny', ...})`**（够用现成 DLQ），让下一次会话能读回"这次被拒"作为候选先验。
- **合并瘦身**：`hubs.snapshot(hubRoutes.get(p))` 白表里有 `registrar/pulse/journal/appeal/nine-step/institution-scorecard` 六个 GET，但只有一个 `hubRoutes.has(p)` 判断——**表是好的**，别扩。`cua.getAudit()` 里的 `state` 已冗余（`getAudit` 自己返回 state），保留。
- **保留硬边**：`readBody` 的 `PAYLOAD_TOO_LARGE`、`parseJson` 的 `INVALID_JSON`、`sendJson` **JSON_HDR**、`stop()` 的 drain 逻辑、`wish` 前置门禁顺序、`delete input.authorizedWriteKeys`——**一个别动**。
- **不作**：不新造 `probe_router`、不把 HTTP 拆成多 router。

---

## 4. `adapters/mcp/registry.mjs` (261L · in=2 · 被 `self_cognition.mjs` + `http.mjs` 调)

**真实作用 / 现状定位**
27 个 MCP 工具（`C/G/P/L/I/O/S/T/E` 九维 + `ingest_to_logic`）。每个工具是**薄皮**：读一次 `facade.getProjectSnapshot`，把里面数据（coords/subjects/events）喂进 `dims/*` 的纯函数，返回 `{dimension, domainKind, tool, ...}`。`gateVerdict` 是**唯一生产门禁**（走 `facade.evaluateGate`，不建第二套），`claimStore/cellComplex/conduit/adjacencyOf/edgesOf` 都是"把已有坐标拼成维度纯函数入参"的桥。

**判：这里是最石的山** —— 27 个工具外壳很整，但**它们全是"单次调用 → 返回一个值 → 忘掉"的一次性回显**，且 **`WRITE_TOOLS = new Set()` 是空集**（坦白承认"27 全是分析工具"——**这是 Lore 反复批"只出不回"的教科书演示**：读快照、算值、回显，**没有一个工具把结果写回 `world_snapshots` / `dual_entry_postings` / 候选悬置场**）。`stripUtf8Bom` 是个纯工具函数塞在顶层——**它和 27 个 MCP 工具没关系，纯属考古残留**。

**被 Gemini 想简单的地方**
- `world_zoom/lossless_localize` 被当作**真的在压缩 + 解压 scene tree**，其实它只是"growNode→compressNode→expandNode→返回 rawRef 在不在"—— Lore 立体体积论说的"**好视图 = 交叠处相容**"压根没做：`compressNode` 前后**没有交叠相容性检测**，只是 3 个纯函数链。**这层是把"层论 sheaf gluing 的真实咬合"降维成了"3 个纯函数调用"**。
- `conduit_net_status/umwelt_plan` 把 `edgesOf(args)` 当成纯输入 —— 但 Lore 因果恰恰是**世界照见论：`edges` 应该是"从 `world_snapshots` 里已累积的边"派生，而不是调用者现造的拓扑**。现在 `args.edges` 无溯源，与"边是礁、体是海、边与体共享骨架"完全断路——**拓扑被当成调用者手里的玩具，不是世界里长出来的骨**。
- `epistemic_refinery_status` 用 `stepsOf(s.lagrange.trajectories[u])` 做 FCA incidence，这**是好的（复用真实轨迹做属性）**，但它是**单次生成**：这次调用算完 closure 就丢，**没有把各次调用的 closure 累积成 lattice，让"多义候选的层次结构"（世界照见论 §一 环 5 / Lore 立体体积论 §一 意义盈余）活下来**。
- `del_coherence_check/redescribe_logic` 用了 `flywheelReport`（`createAbstractionFlywheel + mountL1Case + runSleepCompression`），但 **`casesOf` 每次都新建 flywheel，从 snapshot 事件重推一遍**——**没有持久化 flywheel**，等于每次 MCP 调用都从零学 L1 case，**"cross-intent 累积"（世界照见论 §三 环 4）全断**。
- `gateVerdict` 好在没造第二套门禁，但**它每次调用都新建 verdict 数组**（`readGMetrics([verdict])`）——**历史上所有 verdict 没累积**，`metrics` 全退化为"这 1 次"的读数。**Lore 说"回读上一次的模糊场"是硬要求（环 5），这里彻底丢**。

**石山重构建议 —— 合并瘦身 + 保留硬边 + 动态延伸（重点：别新造平行层）**
- **合并瘦身**：`stripUtf8Bom` **直接删或挪到 `util/text.mjs`**（无调用者且与 MCP 无关）；`WRITE_TOOLS = new Set()` 保留但**加注释明确"27 全分析，写路径在 adapters/bridge 与 cua_bridge"**（不要隐去这个事实，Lore 里"只出不回"就是此列）。
- **保留硬边**：`gateVerdict`（唯一门禁不走第二套）**照留**；`cellComplex`、`conduit`、`adjacencyOf/edgesOf`、`claimStore` 都保留为**纯装配器**（它们没逻辑问题，只问题在入参来源）。
- **动态延伸（核心）**：为 `def` 引入**统一的"回写挂点"**——**不新造引擎**，只在 `run` 之外加一个可选 `commit` 字段：
  ```js
  const def = (name, desc, dimension, domainKind, fn, commit) => ({...});
  ```
  `commit` 默认不写；仅对下列 3 个工具注入：
  1. `epistemic_refinery_status` → 把 `closure` 写到 `facade.recordClosure(projectId, closure)`（挂 facade 现有写接口，不新表）；
  2. `world_atlas_status` → 把 `euler` 写在 `journal.world_snapshots` 的既有字段（复用快照，`state.attributes.eulerChar`）；
  3. `del_coherence_check/redescribe_logic` → flywheel 走 `facade.getOrCreateFlywheel(projectId)`（复用 self_cognition 的 flywheel 句柄，**不 new**）而非每次 `createAbstractionFlywheel`。
  —— 三条都是**零新造平行石山**，只把"每次 new"改成"读已有状态"。
- **动态延伸（拓扑溯源）**：`conduit(args)` 里若 `args.edges` 缺省，**从 `s.euler.cells` 的邻接结构与 `s.lagrange.trajectories` 的时间序派生**（已在 inputs() 里有 coords/subjects，改造都是读现成字段），这样"边是礁"才真的是世界长出来的边——**归因于 world_snapshots，而非调用者现造**。
- **动态延伸（view 相容性）**：`world_zoom` 加一步调 `checkSheafGlue([{id:'v1',values:tree}, {id:'v2',values:expandedTree}])`（**复用 dims/L 的现成函数**），返回 `glue.ok`——这是 Lore 立体体积论 §二「好视图 = 交叠处相容」的**最小、零新造**接入。
- **不作**：不新造 `write_tool_registry`（每个 `commit` 挂点就是现有 facade 里已有方法），不新造 27 个 tool 里的 write 版本。

---

## 5. `adapters/proxy/guard_rails.mjs` (45L · in=1 · 只被 `http.mjs` 调)

**真实作用 / 现状定位**
幂等缓存 + 密文脱敏 DLQ + drain 开关。`lookup` 走 key+body-hash 判定 replay/conflict；`remember` 是 LRU(1000)；`appendDlq` 落盘 jsonl（`redact()` 过一遍再写）；`beginDrain/isDraining` 是布尔开关。**判：不是石山，是硬边（护栏）**。但有个真问题：**`redact()` 是全系统唯一"脱敏正则"**，它同时被用在 HTTP 出参、DLQ 入盘，**却没被 http 的 `sendJson` 或 `forwarder` 的 streaming 起点调用**——意味着 SSE 通道里若出现 bearer token，**redact 会漏**。另外，`MAX_ENTRIES=1000` 的 LRU evict 是**静默**（`cache.delete` 后没人知道发生过），**违反"诚实 UNKNOWN / 可追溯裁剪"原则**：被 evict 的 replay 请求下一次会**被当新请求**，容易制造重复副作用。

**被 Gemini 想简单的地方**
- `lookup` 被当纯幂等工具，实际它是 Lore「**可逆交错**」的**唯一一层轻量镜像**：replay 是「失败轨迹被重标注为成功」（HER 的那种逆向换用）的工程化——但当前 replay 只回**同一条 response**，**没有把 replay 记录当作"该 key 的这次探针有效/无效"的失配签名**，因此**它切断了自己作为世界照见一环的可能**（失配不回流，只有结果回显）。
- `appendDlq` 里 `redact` 是好事**但只脱敏了字符串**，`headers` obj 里的 `authorization` 会原样写盘（看它 `JSON.stringify({...entry})`：`entry.headers` 未 walk redact）——**这是真漏洞不是玄学**。同理 `response` inline 字符串里如果 JSON 嵌有 `token` 字段，`redact` 里的 `("...(token)"\s*:\s*")[^"]+(")` 会命中，但 headers 对象本身的 `"authorization":"Bearer ..."` 是 JSON 里被再次 stringify 的——**走一遍 `redact(JSON.stringify(entry))` 才全兜**，现在只 redact 顶层 stringified——**其实它已经 `redact(JSON.stringify({...entry}))`，OK，这点我读错了**，但 `appendDlq` 的 `headers` 对象里 `authorization` 的 key 是原样序列化——`redact` 里的正则 `"(?:api[_-]?key|x-api-key|authorization|token)"` 是对引号内 key 匹配，**确实命中**。**所以这里没 bug**——但 **`cache` evict 静默是真问题**。
- `beginDrain` 被当布尔，但 Lore 反复强调「**SUSPEND 是悬置候选集不坍缩**」——drain 期间**该挂起的候选集（in-flight 的 request body hash + 已观察 proposals）应显式留存**，现在 drain 一开、cache 就继续照常 LRU、DLQ 照常，**没有"drain 期间未完成的探针"专门记录**。

**石山重构建议 —— 保留硬边 + 动态补充**
- **保留硬边**：整份 `guard_rails` 是本批最干净的一个（45L，无石山味）。`redact`、`lookup/remember`、`appendDlq`、`beginDrain/isDraining` 全留。
- **动态补充**：`remember` 里 evict 时若 `hit` 的 `response` 存在且是"未在 DLQ 记过"的，**追加一次 `appendDlq({kind:'idempotency_evicted', key, bodyHash})`**——1 行，让 evict 可追溯，兼作 Lore 环 5 "分层回写"的最小样例。
- **动态补充**：`beginDrain` 时**写一条 `appendDlq({kind:'drain_started', inFlightKeys:...})`**（把当前 cache 的 keys 快照进 DLQ），停止时再写一条——**这样 drain 期间的"未完成探针"能回读**，不新造字段、不新表。
- **不作**：不新造 `drain_manager`、不把 redact 抽到新文件（45L 放这也合适）。

---

## 6. `adapters/proxy/forwarder.mjs` (91L · in=2 · 被 `self_cognition.mjs` + `http.mjs` 调)

**真实作用 / 现状定位**
`/v1/*` 转发：整字节通透（工具参数、tool_choice）；SSE 分块泵送 + `tap` 侧缓冲 ≤64KB（不阻塞客户端）；`observe` 回调把 `extractToolProposalsFromJson/Sse` 抽出来的 tool proposals 传回；非 2xx/断流进 DLQ；**`scopedKey` = `projectId|method|url|key`**，走 guard 幂等；`activeSse` Set 暴露给 `stop()` 的 drain。**判：是本批最接近主干"外部立体空间"的那只手**。**但**：
- `observe({ projectId, mode:'json'|'sse', toolProposals, verdict, truncated })` —— **`verdict` 一直是字符串 `'OBSERVED'`，它是个假字段**（永远一个值），`toolProposals` 是**观后就丢**（`self_cognition` 或 http 那边接了吗？看 http，`facade.observeProxyExchange(ev)` 就是接点，但 `http` 里没把批 `toolProposals` 写进任何候选悬置场，**这就是世界照见论环 1 断链的那一处**）。

**被 Gemini 想简单的地方**
- **`observe` 的 `verdict:'OBSERVED'` 是 Lore"最不该出现的假单值 verdict"**：世界照见论强调"探针结果返回的是**阻力/回映/失配签名**，不是**简单是/否**"，这里退回最简单的单值。`truncated:true` 是唯一一点诚实的失败信号——**但它没被当签名用**（`!truncated` 时本应能让"候选被世界证实"向上反馈）。
- SSE 的 `tapChunk` 逼到 64KB，**本身是好硬边**（Lore 立体体积论：不丢字节），但 `tap` 是**局部闭包变量**——`pipeSse` 结束时**它丢**，`observe` 里没把 `tapBytes/tapTruncated` 作为**探针成本（Epistemic Foraging / Lore 世界照见论 §一 探针预算）**记下来。**探针预算是硬约束**，这里本该"每次 forward 花掉的 probe bytes"流进 `guard` 的一个计数，让"世界里这次探针花了多少"可回读。**现在没有**。
- `idempotency-key` 在 `forwardHeaders` 里被**剥掉**（不在白名单），但它其实是**幂等键应被"随请求透给 upstream"以让 upstream 也去重**的——现在剥了，只留了本地 guard——**这等于把"幂等"变成"本地单边"**，对抗不了 upstream 自身重放；不过这是业务取舍（另一说），**保留**。**真正被想简单的是**：`scopedKey` 包含了 `url`，**若 upstream 的 URL 加上 query 变体**，同一 `idempotency-key` 对同一逻辑操作会**因 URL 不同而不 replay**（URL 应该归一到 path，**现在连 query 都算进 key 里**）——这是**真 bug，不是玄学**。

**石山重构建议 —— 扶正为主干 + 动态延伸**
- **扶正**：`observe` 的 `verdict` 从 `'OBSERVED'` 改成**真正的多值签名**：`verdict: proposals.length ? 'PROPOSAL_SURFACED' : 'NO_PROPOSAL'`、`truncated` 保留；`http/facade.observeProxyExchange` 接上后**自动 append 到 `journal.world_snapshots`**（复用现表，Lore 环 5"分层回写"），使 `/v1/*` 成为**唯一从外部真实世界拉回候选的通道**。
- **动态延伸（探针预算）**：`tap` 结束时构造 `probeCost = { inBytes, truncated }`，塞进 `observe` 事件，`facade` 写一条 `world_snapshots.probeBudget` 行（复用现表 + 现字段，**只加一个数值字段**）。这是 Lore 世界照见论 §一「Epistemic Foraging 采样成本必须一等约束」的**最小落地**。
- **修 bug**：`scopedKey` 改成 `${projectId}|${method}|${pathnameOnly}|${key}`（query 不进），**是局部 1 行改动**——把"外部世界同一逻辑操作"的语义稳成"幂等"。**但保留 `key` 的存在性**（无 key 仍不幂等）。
- **保留硬边**：`HOP` 头集合、`SSE_TAP_LIMIT`、`pipeSse` 的 `reader.cancel()` on close、`forwardHeaders` 剥头、`activeSse` 暴露给 drain、DLQ 上流错误记录 —— **一个字不删**。
- **不作**：不新造 `probe_budget` 表；不给 SSE 加 buffer 重放。

---

## 7. `adapters/wish.mjs` (112L · in=2 · 被 `self_cognition.mjs` + `http.mjs` 调)

**真实作用 / 现状定位**
愿望放大器：`createWishApp` 建 `cfg+data` 双文件；`reviseWishApp` 落 config 快照（json+sha256）后写新 config；`undoWishApp` 用 sha 校验 undo 快照、fsync 落回、**只 undo config、不碰 user_data**；`listWishSnapshots` 只读枚举；`previewWishIntent` 是纯只读 readback（不写盘），用 `AMBIGUOUS_HINTS` 判 `requiresConfirmation`；`runWishFlywheel` 把 cfg 里 `flywheelRounds` 累加（本次最多 3）。**判：这里不是石山，但它是本批最"被动"的一块**——`previewWishIntent` **只会吐一段固定 story / 固定 obligations / 固定 requiresConfirmation**，`AMBIGUOUS_HINTS` 是**静态关键词表**，`implicitObligations` 是 3 条硬编码——**Lore 说"多义候选集显式挂起，不急着选"（世界照见论环 1）在这里完全没实现，被降维成"关键词 → 一句 readback"**。

**被 Gemini 想简单的地方**
- **`previewWishIntent` 被当"readback 一次就够"的对话器**，实际它是 Lore「**环 1 悬置点**」的天然场地：`wishText` 的**模糊性是差异场**（世界照见论 §一），现在只输出一个 bool（`requiresConfirmation`）和一个字符串——**多义候选全都非法地早坍缩了**（世界照见论 §一 明写"禁止在悬置点直接坍缩为单一候选"）。**这就是 Lore 反复批的"词表法冒充意义盈余"**。
- `AMBIGUOUS_HINTS` **是纯字面匹配**（`lower.includes(k)`），**它不分"含蓄的、带上下文的、需要世界探针的"歧义 vs"字面就能圈的词"**——Lore 明确：`第 2 类意义盈余`要保留，不能靠字表判死。**现在整个歧义检测被这套硬编码英文中文小表包办**。


---

# 批次 6：补齐 A (kernel 7 + dims/P)

## 1. `kernel/institution_grammar.mjs` (87L | in=2)

真实作用：制度语法的三件套——追加式更正条目（原记录永不编辑，靠 id+sha 指回）、完整性封印（clauseRange+appendix+text 的哈希）、版本化条款引用与悬空检测、三级证据可采性闸（HARD/SOFT/ORAL 禁混级禁静默升级）、开封重封（永久保留原封印摘要与开封轨迹）。

被想简单之处：`evaluateEvidenceTier` 是**纯函数形式的硬闸**，却被挤成只在制度账本侧调用；`kexleyOk` 这个布尔已被写死在 HARD 判定里却没和 `kernel/kexley.mjs` 的 `checkContract` 实际打通，两个"契约校验"各说各话。`findDanglingRefs` 只能被动过滤，不能主动向上游反推"谁引用了旧版本"，版本迁移的传播力被砍掉。`verifyReseal` 校验 `unsealTrace` 存在却不校验其 `expiresAt` 是否过期——开封凭证的时间硬度是虚的。

石山重构：**扶正到主干**（三条判据：证据分级+更正封印+重封轨迹是全系统唯一不可篡改事实的立法来源，应挂 `kernel/journal.mjs` 的 `commit` 终点做前置硬闸）；`evaluateEvidenceTier` 的 `kexleyOk` 与 `kexley.mjs` **合并瘦身**为同一契约校验出口，消灭两个校验源；`findDanglingRefs` **动态延伸扩展**为"引用-版本传播网"，被 `institution_pulse` 实时消费；`unsealTrace.expiresAt` **保留硬边**上真实过期判断。

---

## 2. `kernel/journal.mjs` (293L | in=6)

真实作用：全系统唯一不可篡改事实源。SQLite WAL+FULL 同步，事件表按 revision 递增连带链式 `event_seal`（GENESIS 起步，逐条 seal = sha(prev|projectId|revision|receiptId|eventType|patchJson)）；`reduceEvent` 做纯函数归约（WORLD_PATCH / SPACE_FOLD·EXPAND / LINK_PROPOSE / TREE_EXTEND / EVIDENCE_RETRACT）；`world_snapshots` 快照+尾部重放；双分录表 `dual_entry_postings`（INITIAL 残差=世界+自我+悬账，RECLASSIFY 不许超分配悬账，world>0 必须有 evidenceRef）。

被想简单之处：`reduceEvent` 是**状态归约总闸**却只在重放时用——`TREE_EXTEND` 里嵌套 `residualAdd/residualResolve/worldEntities` 这类 patch-schema **与 `kernel/pipeline.mjs` 的 `nextResiduals` 与 `treeStage` 是两套重复实现**（改一漏一就是不变量裂缝）；`queryEulerField`/`queryLagrangeTrajectory` 是九维 L/S 的现成算子，却埋在 journal 里只在 inspector 被摸——**dims 的算子应正交抽取，不该寄生在账本**。`compactProjectSnapshot` 只有显式调用才跑，快照陈旧时全链重放是 O(项目全史)。

石山重构：**扶正到主干**（journal 的链式封印+归约是唯一真相的立法基础，必须做 `commit` 唯一入口）；`reduceEvent` 与 `pipeline.nextResiduals`/`treeStage` **合并瘦身**为共享归约器（一处定义残差继承）；双分录表**保留硬边**不可绕过（`UNBALANCED`/`WORLD_EVIDENCE_REQUIRED` 是 R2 不可逆的护城河）；`queryEulerField`/`queryLagrangeTrajectory` **降级退役**到 dims 外部读数，账本不背算子；`snapshot` 与 `verifyFullEventChain` **扶正**为定期健康检查而非被动调用。

---

## 3. `kernel/kexley.mjs` (16L | in=1)

真实作用：契约校验三件事——required 键非空、声明的类型匹配、版本号一致；返回 `{ok,missing,invalid}`。

被想简单之处：16 行里 `version` 只在 `payload.version !== undefined` 才查——**允许"没带版本就绕过版本闸"**，这是契约里最弱的洞。整个 `checkContract` 只被 `outbox_recovery.mjs` 独占调用——**它是"世界-行为-发件箱"三方互相守契约的公共校验器**，却挤在发件箱恢复一条路径上，被 Gemini 想成"发件箱专用检查"。多处 `stageFail` 里的 `CONTRACT_VIOLATION`（pipeline/commit）**根本没接这个校验器**。

石山重构：**扶正到主干**——让 `commit`/`pipeline`/`outbox`/世界写入处统一过 `checkContract`（成为唯一契约闸口）；`version` 未声明的**保留硬边**判强制显式 version 入参，消灭"没带版本=放行"的隐洞；`missing`/`invalid` 的字段清单**动态延伸扩展**为带路径定位的结构化报错，供 `behavior.mjs` 直接读成精确修补建议；16 行**合并瘦身**进 `kernel/contract.mjs` 或 `institution_grammar` 的硬闸家族，消灭孤岛文件。

---

## 4. `kernel/lens.mjs` (41L | in=1)

真实作用：受限双向镜头（GetPut / PutGet / Frame 三律）——`lensGet` 按 `coord.allowedKeys` 投影；`lensPut` 先做 scope+`expectedRevision` CAS+写域闭合（`allowedKeys` 外的键拒写），然后**严格镜头语义**（view 是完整投影，allowedKeys 中 view 里没给的键被删除）走 `replaceLayerEntities`，全等于旧值则无操作返回同 world。

被想简单之处：**三律（GetPut/PutGet/Frame）在注释里名正言顺，实际实现的 `verified` 只有"相等则 noop"**——Frame 律（put 不该影响未触键）靠 `merged` 拼接显式保住，但 **GetPut 律（get 完原样 put 回去世界不变）在"投影含 undefined 与允许键多出"边界上没测过的硬证**；`lensPut` 返回 `nextWorld` 但没做"已存在层 vs 新建层"分支——`layerId` 为默认 `world.layers[0]`，**当层为空时镜头会写入一个不存在层**产生悬空 layerId，被 pipeline 静默吞掉。只被 `pipeline.mjs` 独占调用，被想成"pipeline 私有算子"。

石山重构：**扶正到主干**——lens 是世界与意图的**唯一合法写域通道**，必须挂在 `world.mjs` 的 `replaceLayerEntities` 之上成为统一编辑入口；**补硬边**：`get`→`put` 回同值必须在 `coord.expectedRevision` 不变前提下恒等，作为三律不变量断言；`layerId` 不存在层时**保留硬边**返回 `WRONG_SCOPE` 而非静默落空；`allowedKeys` 的对比用 `sortKeys` 那套提升为**动态延伸扩展**的对称差补丁（只改动变化键），避免整层 `structuredClone` 的全量代价。

---

## 5. `kernel/pipeline.mjs` (223L | in=1)

真实作用：闭包管线——纯算阶段全部通过后一次原子 commit 再外发。顺序：`decodeStage`（边界编解码+把 space.gate 重命名避开 inbound 伪造扫描）、`checkSpaceGates`（子门 ⊆ 父门，防门升级）、`boundaryStage`（fold/expand+rawRefs 收集+rawStore 存在性）、`guardStage`（前置证据 active、requestedGate ⊆ serverAllowedGate）、`planStage`（`linkByGradients`+`selectNonDominated`+Kahn 调度+同步算子顺序跑 ctx 累积）、`lensStage`（写域由 deps 权威给定，patch 不能自授权）、`treeStage`（残差继承）+`buildEnvelope`+`verifyProofBundle`+`encodeOutbound`+`commitProposal`（含 R2/R3 confirmToken 在 commit 事务内消费）发 permit。

被想简单之处：**`renameKey` 的 spaceGate 改名是脆弱约定**——真伪造用了 `spaceGate` 键就会被漏检，靠正则式改名过伪造扫描是"边界不厚"的典型；`collectRawRefs` 只收 `space.rawRef` 却对 `bound.space`（fold/expand 后的）做对比，**rawRef 在 expand 中被丢弃的洞没被 gate 出来**；`resolvePermitHandles` 找不到 issue/verify 就 fail-closed，**但 `gatePermit` 的 `issue` 与 `verify` 是同一 `deps` 注入的对子**，主体性上没强制"签发者≠校验者"这一层分离（OCAP 该有的）。`planStage` 里 `async operator` 直接 fail，但一个算子抛错会冒泡成异常还是 stageFail 未收口——**executor 边界不清**。`nextResiduals` 与 journal 里 `TREE_EXTEND` 归约**是两套并行实现**。

石山重构：**扶正到主干**（pipeline 是唯一不可绕过的提交主循环，这点正确）；`renameKey` **降级退役**，改用结构化 envelope 的 gate 字段带命名空间防伪造（门就是门，不靠改名躲）；`nextResiduals` 与 journal **合并瘦身**；`issuePermit`/`verifyPermit` 的**保留硬边**做成签发者≠校验者的强制隔离（OCAP 三要素）；算子执行边界**动态延伸扩展**为统一 try/catch→stageFail 收口，全链错误归一。

---

## 6. `kernel/scheduler.mjs` (69L | in=2)

真实作用：契约驱动的算子调度——Kahn 拓扑排序（读-写边），`strictReads` 时所有读必须在 `initialKeys` 或其上游写入者里找到；duplicate operator id 拒；**同一写键多个写入者写冲突拒**（`WRITE_KEY_CONFLICT`——为的是确定性）；检测环并列出卡住的算子。

被想简单之处：**"写冲突即拒"是极严厉的契约**——它意味着并行算子不能对同一 key 做"合并式更新"，只能"某个算子独占写、其他只读后依赖接力"，这是把简单 PO 写算成串行屏障，把调度自由度砍掉一大半；`findMissingReads` 只在 `strictReads` 开，**非 strict 模式下读无写手的隐孔没人报**（这是静默缺陷）。返回 `order` 是数组不是 `{ok:true,order}` 之外带边信息——**拓扑图本身（谁依赖谁）被扔了**，导致 inspector 想画"拓扑脉"只能自己再算一遍。

石山重构：**扶正到主干**（调度是九维正交算子在 pipeline 内串联的唯一合法成序方式）；`strictReads` **保留硬边**（缺上游写手就是缺依赖，禁止静默放过）；`WRITE_KEY_CONFLICT` **合并瘦身**为"写键可声明为 combine 式"的扩展出口，允许合并写（宽版本），单写者走原硬边；返回值**动态延伸扩展**带上 `edges`（谁→谁）+ `stuck` 结构化清单，供 `topology_tour_inspector` 直接读成拓扑图而非重算。

---

## 7. `kernel/world.mjs` (47L | in=3)

真实作用：不可变分层世界（OpenUSD 风格）——`createWorld` 递归 `deepFreeze`；`addLayer`/`removeLayer`/`replaceLayerEntities` 每次返回 **revision+1 的冻结新世界**，旧层不可覆盖（`addLayer` 重名直接 `DUPLICATE_LAYER` 抛）；`composeWorld` 回给调用方的视图是层+实体结构化克隆。

被想简单之处：**整个文件没用 `structuredClone` 做 `addLayer` 之前的深拷校验**——`clone(entities)` 是对 entities 做深拷但没在调用方拿 entities 处防御，调用方传进来一个已经 freeze 的对象还是直接引用；`removeLayer` "找不到层就原样返回 world"——**`removeLayer` 没有 revision 变更是对的（幂等）**，但这在"幂等探针"与"误删"之间抹平了信号，无区分。`composeWorld` 是 `layers`+`entitiesByLayer` 双份数据——一份冗余。`replaceLayerEntities` 无"层是否存在"检查——对不存在的层调用会默默把 world 复制一遍加 revision，与 lens 的静默洞同源。

石山重构：**扶正到主干**（不可变分层是"泡/世界模型"的物理定律，`world` 是所有层写入的唯一合法宿主）；`replaceLayerEntities` 对**不存在的层保留硬边**（抛 `NO_SUCH_LAYER`，与 lens 洞一致收口）；`composeWorld` 双份数据**合并瘦身**成"按需 compose"函数（不预先摊平）；`addLayer` 的 `DUPLICATE_LAYER` **保留硬边**（世界分层的"一加一删"就是不可覆盖律）；未来按 `dims/S`、`dims/E` 的算子接缝，不做反向污染。

---

## 8. `dims/P.mjs` (82L | in=4)

真实作用：P 维度（目的势能）——零依赖正交算子。`PARETO_DIRECTIONS` 显式定极性（P/C/L 取 max，O/I 取 min）；`computePotentialGradient` 向量差+欧距；`paretoFrontier5D` 分"需确认"（C<0.5 或 C 非有限）与"候选池"两堆，六维（实为 P/C/O/L/I 五维）`dominates` 判严格支配，**未知维度永不淘汰也永不加总成标量**；`asPOperator` 是给 pipeline 的算子工厂，`reads:['confirmation_state']`→`writes:['purpose_proposals']`。

被想简单之处：**`dominates` 里 `if (!known(a) || !known(b)) return false`**——这意味着一个缺维的候选**既不被支配也不支配他人**，只能留在 frontier 里；这是"未知维永不淘汰"保守做法的正确面，但**它的反面是：一个缺了一个维度但其余全优的候选会一直挂在 frontier 上，被误当"非劣解"消费**。`asPOperator` 是**唯一能读到 `confirmation_state` 的现存 consumer 通道**，但 `purpose_proposals` 的回写格式没有任何"消费方"在 pipeline/behavior 里对它做闭合——**只出不回的了然的单边**。`computePotentialGradient` 是 P/C/O/L/I 上共享的向量算子，被 P 独占——**O/C/L 侧需要它时只能各自复制**。

石山重构：**扶正到主干**（P 是五维 Pareto 的唯一合法判决器，`PARETO_DIRECTIONS` 是极性定律）；`dominates` 未知维**保留硬边**（永不淘汰是对的），但消费端要**动态延伸扩展**为"frontier 里的缺维候选单独标 `partial`"，供 `behavior` 区分真非劣与半知；`computePotentialGradient` **合并瘦身**抽到 dims 共享的向量工具（P/C/O/L/I 复用），dims 之间不复印；`asPOperator` 的 `purpose_proposals` **扶正到主干**——从"单边写"接成 `behavior.mjs` 的消费口，补上前向回路的另一半。

---

# 批次 7：补齐 B (dims/S + runtime 6 + adapters/wish)

## 1. `dims/S.mjs` (168L | in=2)

**作用定位**：S维纯算子，承载三类无害状态原语：事件溯源（同因同果合并、同因异果按 contextKey 分裂）、胞腔复形（点/线/面 + 欧拉示性数）、无损场景树（压缩不掉 rawRef），并输出 S 指标与 `asSOperator`。

**被想简单处**：胞腔复形简直是 Lore 铺点铺线铺边圈面的直译，却只被 `asSOperator.run` 塞进两个孤立点、线面 API 无人调用；`settle` 分裂逻辑与胞腔本可共用“边界粘附”语义却各写一份；欧拉数只测不挂任何判定门。事件分裂路径 `states[oldKey]` 会覆盖原节点，多 splitAxis 轴从未真扩。

**重构建议**：**扶正到主干**——把 cell complex 提为 S 维一等公民，事实源事件与胞腔点线面共用“边界必须粘在已建骨架上”的粘附校验；`asSOperator` 从玩具双点升格为真实铺点入口；分裂轴动态扩展而非写死 contextKey；`computeEulerCharacteristic` 挂为体完备性判据。纯函数形态与零依赖**保留硬边**。

## 2. `runtime/institution_pulse.mjs` (256L | in=2)

**作用定位**：制度脉搏台账（宣告周期/心跳/自动记 missed，append-only JSONL）+ 机构活力仪表（多通道弱链最弱值不做补偿平均）+ 三色耦合闸（RED>YELLOW>GREEN>STEADY）+ 校准归因只记不做。

**被想简单处**：`computeInstitutionalVitality` 读 6 类 JSONL 显式列举拼装，与 `yellow_board` 存 SQLite 又读 JSONL 双轨并存；`evaluateCouplingGate` 的 slip/loss 模型完全没挂在任何真实调用链上（只属于自测），三色闸本该贯通 sop_machine 的 EXPLORE→COMMIT 却被独立成文件。`countEvents` 每次打开关闭 SQLite 与 createYellowBoard 常驻连接重复开。

**重构建议**：**扶正到主干**——把 `evaluateCouplingGate` 接进 sop_machine 的 EXPLORE/VERIFY 边界当验证门；活力采样源动态注册而非硬编码 6 文件；`canCloseDelivery` 挂到 outbox 发件出口。pulse/repair/blocked 状态机可**合并瘦身**进 institution_hub 统一账本，JSONL↔SQLite 双写改单一权威源。

## 3. `runtime/invariant_sentinel.mjs` (37L | in=1)

**作用定位**：不变量探针（每个 ought 一探针），健康静默、违例/超时向黄板发 `SENTINEL_ANOMALY`，自带心跳自检。

**被想简单处**：探针表纯内存、进程重启清空，与永续脉搏台账（institution_pulse）毫无衔接；`observe` 只看 ok 与 durationMs 两个维度，对 Lore 的“交叠相容度”无概念；**没有任何真实节点注册探针**（唯一 caller 是 institution_hub，但注册调用点不构成主干）；黄板 publish 依赖注入，若注入 null 则违例全吞。

**重构建议**：**降级退役 / 合并瘦身**——其“违例上黄板 + 心跳检活”职责与 institution_pulse 的 missed/checkMissed 高度重叠，应把探针注册/心跳合流进 pulse 的 cadence 模型；若保留则**扶正为硬边**：探针注册强制入主干循环（sop 每态挂一探针），`yellowBoard` 不做可选注入而硬依赖，避免静默吞违例。

## 4. `runtime/sop_machine.mjs` (167L | in=2)

**作用定位**：三套并行状态机——S0..S7 SOP 强制态机（持久化 veto 冻结）、九步进度账（三证明+签署+独立验证）、认知五态机（SUSPEND→EXPLORE→COMMIT→AUDIT→REFLECT + 冻结意图帧）。

**被想简单处**：三机同文件但**互不联动**——SOP 态的 S3_REVIEW 与认知机的 EXPLORE/AUDIT 其实是同一生命周期的两种切分；认知机 `freezeIntentFrame` 只在 SUSPEND 可调，但 Lore 要求意图帧挂 rootIntentRef 贯穿，这里把它降为一次性快照；`escalateToSuspend` 可任意跳但无证据要求；九步账 `dependsOn` 只查本 round 已完成集，跨 round 依赖失明。三套各自 persist，无统一事务。

**重构建议**：**扶正到主干 + 合并瘦身**——SOP 态机与认知五态机是两套平行状态机（正是 Core-5 说的“十二态主循环”未统一），应合并为单一 `createStateMachine` 或以认知五态为壳、SOP 证据规则为各态明证；意图帧**扶正**为挂 `rootIntentRef` 的活引用而非一次性对象；九步账依赖**动态延伸**跨 round 解析；veto 冻结与黄板/脉搏联动成硬闸。

## 5. `runtime/topology_tour_inspector.mjs` (41L | in=1)

**作用定位**：三检巡视——A 往返保真（fold/expand 再 fold 指纹一致）、B 联合确定性（调度/sheaf 粘合/pareto 前沿同输入同输出）、C 每节点候选非空（防死节点，记退化单候选）。

**被想简单处**：Lore 的核心洞察“好视图交叠相容”在这里只做成 `checkSheafGlue` 的确定性指纹比对——**把相容性降格为同一性**（同输入两次跑一样），完全没检两个不同视图交叠区是否值一致；`roundTrips` 的 `space.every` 对空数组 vacuous true；passA/B 只要任一 section 即可整体判绿，无覆盖率要求；单候选退化节点只记不催生（未能触发候选分化）。

**重构建议**：**扶正到主干 + 动态延伸**——把“交叠相容”从同跑一致升级为真实 sheaf cocycle 校验（不同 view 交叠点值必须相等，破裂即失真报警并回喂补探针）；空集合给“UNKNOWN”而非 vacuous pass；退化节点产生分化事件喂回 behavior 探索链。作为 `institution_hub` 的只读体检时**保留**其只读性，但结论要能上黄板驱动修复。

## 6. `runtime/treasury.mjs` (236L | in=1)

**作用定位**：成本账（calls/duration/bytes per project/node，JSONL）+ 四段预算账（publish→commit→pay→settle，SQLite WAL + BEGIN IMMEDIATE 串行化，含未结冻结、超额拒绝、结算核对）。

**被想简单处**：预算账本三处“双权威”并存——预算走 SQLite、成本走 JSONL，`syncFromDisk` 在构造时刻同步一次却不随记录刷新（`record` 只 append 内存+文件，未重读）；`verifyAccounting` 只看 totalCalls≥1 的粗账；`unsettledOf` 逾期判据 `now() > expiresAt+DAY` 硬写 DAY，无配置；`commitBudget` 的 `gateSealed` 是布尔旗，不校验 seal 真实性（可伪造 true）。

**重构建议**：**扶正到主干**——预算账的 SQLite 串行化是对的硬边**保留**；把成本 JSONL 也迁入同库统一，消除双权威；`gateSealed` 改为引用 audit_seal_chain 的真实封条 ID 而非常量 true；`verifyAccounting` 动态延伸为按项目/节点对账双分录；预算冻结**硬边**保留但逾期窗口动态化。整体可**合并**进 journal 单一账本体系。

## 7. `runtime/yellow_board.mjs` (58L | in=1)

**作用定位**：村约（只收紧 forbid/admit/declare 三色）+ 失败体黄板（SQLite 为读权威、JSONL 双写镜像）。

**被想简单处**：`checkCovenant` 只比对 action.type/nodeKind 两个扁平字段，对“规则本身可编程扩展”毫无留口；`query` 有 db 时只读 SQLite，`read()` 的 JSONL 读路径在 db 模式成死代码，双写镜像永不回读——**双写纯粹是历史包袱**；`publish` 在 db 模式写 SQLite 又 append JSONL，无事务包裹，两者可撕裂；`isListed` 与查询无分页/时间窗，黄板长大无界。

**重构建议**：**扶正到主干**——黄板作为体制失败体唯一账，应通过 journal 的 commit 通道写（带双分录与封条），而非自开 INSERT + 裸 JSONL；村约**动态延伸**：forbid/admit 规则从静态数组升为可注入的策略函数或从制度 journal 读；**合并瘦身**：db 模式彻底删 JSONL 双写，仅保留无 db 的测试降级路径；covenant 判定挂 G 维硬闸。

## 8. `adapters/wish.mjs` (112L | in=2)

**作用定位**：愿望放大器——app 配置与用户数据分文件（undo 只碰配置）、快照 sha256 校验原子回滚、只读 readback 预演（歧义词强制人工确认）、有限轮飞轮。

**被想简单处**：`previewWishIntent` 的歧义判定是 20 个关键词 `includes` 硬表，对“整理”等词只能命中不能分级，Lore 要的“世界照见澄清意图”无处落脚；readbackStory 是固定模板拼接，`implicitObligations` 三条硬编码，与真正要落地的义务/dual-entry 无接线；`runWishFlywheel` 只加数字 `flywheelRounds` 无实际行为闭环；`undo` 删快照后不可再撤销（无多层栈）；`snapSeq` 模块级计数器多实例/重启冲突。

**重构建议**：**扶正到主干 + 动态延伸**——把 `previewWishIntent` 接入 behavior 的模糊态捕获环，歧义词升级为“候选集 + 探针预算”动态注册表而非硬编码；`readbackStory` 从 journal 读到真实锚定；`implicitObligations` 挂 dims/C 的确认缺口算式；快照**动态延伸**为多层撤销栈（含元数据账）；`createWishApp/revise/undo` 的原子 tmp+fsync+rename **保留硬边**是正确工程，但配置修改应记入 journal 可追溯。

---

# 批次 8：补齐 C (dims/T)

## 1. `dims/T.mjs` (79L | in=2)

**真实作用与定位**：T 维（拉格朗日轨迹）纯算子——从 journal 事件按 subject 投影轨迹、读指标、经 `asTOperator` 输出 `lagrange_trajectory`，与 E 维共用 `E.mjs` 的守恒/校验（双分录守恒、gateEvents 硬闸）确保同规则。现状是"投影薄壳 + 一个与轨迹毫无关系的抽象飞轮"。

**Gemini 想简单处**：`createAbstractionFlywheel / mountL1Case / runSleepCompression` 三段 L1→L2→L3 抽象飞轮——本是**跨维度可复用的"案例→原语→原则"压缩器**（C 的缺口案例、L 的联结、E 的场都该挂进去做同构蒸馏），却被塞进 T 文件犄角旮旯当私有玩具；且 `runSleepCompression` 只按 cue/action/outcome 与 contextKey 两组硬编码 groupBy，既没复用 `distillWorkedExample` 也没有落账/回写快照，离"探索↔未来完成式互换"（案例反哺轨迹）很远。

**石山重构建议**：
- **扶正到主干**：`asTOperator` + `readTMetrics` 保留为 T 维唯一出口，`gateEvents` 垫片不动（硬边）。
- **动态延伸扩展**：抽象飞轮**迁出** T，升为 `runtime/learning` 或独立可复用模块，供 C/L/E 多维挂载 L1 案例，压缩结果回写 journal（快照沉淀保留多义分层，非状态缓存）。
- **合并瘦身**：飞轮三函数与 `distillWorkedExample` 语义重叠，去重为一套"案例分组→原语合并→原则分裂轴"实现。
- **保留硬边**：`T_META` 的 conservation 不变量与 `gateEvents` 硬闸绝不放宽。
- **降级退役**：`runSleepCompression` 的 `outcomes.size>1 && contexts.size>1` 启发式可退为可配置策略，不留在 dims。

---

# 附录：GPT-6.3-Astra 独立防过度重构裁决与 R1→R4 渐进手术蓝图

依据 X｜以所贴五批诊断摘要为依据，按事实源唯一性、跨轮状态连续性、决策因果效力裁决。  
排除 Y｜排除调用次数少即石山、全模块主干化、全事件持久化、为贴合 Lore 而新增抽象。  
反例 Z｜MCP 纯分析、双 seal 分责、独立急停均可合理存在。未直接核验源码，以下为架构预裁，零修改、零建测、零派工。

## 一、五座致命石山（按危害排序）

| 排名 | 病灶 | 裁决 |
|---|---|---|
| 1 | `p.world` 与 journal 双世界 | 若存在独立写入，立即收敛。journal 权威，内存仅作可重建投影 |
| 2 | dims 算子空转 | C/I 每轮重建、E/L/O 假输入，使九维协同失去真实因果 |
| 3 | learning 双轨及 precedent 重叠 | 共享证据、版本、反例引用，保留技能与判例各自生命周期 |
| 4 | legitimacy 与 scorecard 双裁决 | 评分唯一归 scorecard，合法性独立裁决 |
| 5 | 默认候选与真实拓扑脱节 | 路由消费真实残差、证据及阻力，退出演示候选依赖 |

双 seal 未证明重复，MCP 只读未证明空转，均不列入前五。

## 二、最值钱的五个复用 Core

1. **C**：真实事件→信念→撤回传播→残差。
2. **L**：真实胞腔→交叠校验→C 的 active/pending 分流。
3. **I**：跨轮决策→可信结果→一次性延迟结算。
4. **fractal_tree**：分支血缘→失败阻力→下轮候选排序。
5. **ingest**：反向影响与缺失引用→探针候选→路由选择。

复用以改变下游实际决策为准。

## 三、否决 DS 过度重构

- 禁拆树与 DAG、禁新增统一知识引擎及决策账本。
- 禁逐 stage 落盘、全事件重扫、探针自动写世界快照。
- 禁将成功记作阻力、注意力等同边权、血缘哈希冒充同伦证明。
- 禁探索隐式写入、MCP 自动回写、自由度指标直接升级硬闸。
- 禁共享禁止清单时抹平不同信任边界。

## 四、四波渐进手术

| 波次 | 文件范围（省略扩展名） | 消弊 ⊥ 延优 | 反事实验收 |
|---|---|---|---|
| R1 | facade、journal、E | 消双世界及假事件 ⊥ 真实投影 | 清空内存重放，世界与E投影一致 |
| R2 | C、L、I、facade_helpers | 消空库假图 ⊥ 交叠与跨轮决策 | 仅撤回关键证据，依赖信念随之失活 |
| R3 | fractal_tree、ingest、facade_helpers、facade_institution | 消固定候选 ⊥ 阻力影响路由 | 仅提高某支阻力，临界候选排序翻转 |
| R4 | learning、precedent_book、legitimacy、node_scorecard_engine | 消重复评分与规则副本 ⊥ 证据复用 | 仅改权威评分，裁决同步且旧判例不被篡改 |

**总闸**：每波独立守住222/222、文件≤58、facade≤220L、非适配器≤300L；反事实须观察真实业务结果，禁止靠新增日志或返回字段冒充闭环。

**终裁：先统一事实，再恢复因果，最后收敛制度。** 四波不强求吃尽58核，未证实的重复一律暂留。