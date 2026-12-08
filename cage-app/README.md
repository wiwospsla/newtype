# Cage-App 外置大笼子小项目 · 快速上手

1. **一键启动（不改任何宿主软件代码）**：双击根目录 `启动笼子面板.cmd`，或运行：
   ```powershell
   node D:\newtype\cage-app\proxy.mjs --upstream http://127.0.0.1:18801/v1 --port 18900 --data-dir D:\newtype\data
   ```
   可选参数：`--allowed-root <目录>`（泡桥只能读这个目录内的证据文件，默认取 `--data-dir` 的上级目录即工作区目录）。
2. **两个入口**：
   - `http://127.0.0.1:18900/`：0 经验傻瓜用户端（**渐进式披露**：默认主界面只有干净聊天框、回复下方「👎 答偏了」、顶部「⚙️ 我的要求 / 📂 导入外部经验-旧聊天 / 🎓 导出专家合集」，模式下拉与口令输入全部收进右上角低调的「高级」抽屉，只有真撞上 403 才轻量提示输一次管理口令）。
   - `http://127.0.0.1:18900/warden`：监工后台（一键把双模型关进去轮流互咬、看全部踩坑/骂句/进化护栏、手动加压 ×2）。
3. **管理口令（wardenToken，堵死囚犯自己解锁）**：
   - 首次启动自动生成并写进 `data/warden_token.txt`（也可用环境变量 `CAGE_WARDEN_TOKEN` 指定，或给 `createCageApp({ wardenToken })` 显式传入）。
   - 所有治理写接口（`/api/mode`、`/api/escalate`、`/api/rules`、`/api/warden-run`、`/api/omni-run`、`/api/import-dialog`、`/api/import-external`、`/api/experience`、`/api/exp/import`、`/api/pao-bridge`、`/api/playbook/delta`、`/api/playbook/feedback`）必须带 **`x-warden-token` 请求头** 或 **有效的 `cage_warden` HttpOnly 会话 Cookie**，否则一律 403 `warden_token_required`。
  - 例外只有**一个**：`POST /api/playbook/cheatsheet` 免写口令 —— 它**只读生成**外部纯提示词活作弊单（只读账本 + 只读经验库，不写任何文件、不改任何规则），路径精确等值匹配，加尾巴绕不过去。`GET /api/playbook` 与 `/api/quotes/search` 同级的只读免口令。
   - **页面 HTML 里一个字节口令都没有**（`window.__WARDEN_TOKEN__` 已彻底删除）：`GET /`、`GET /user`、`GET /warden`、`GET /panel` 返回的是纯静态文件，带不带浏览器头（`sec-fetch-mode/dest` + `Accept: text/html` + Mozilla UA 全套伪造）字节完全一样，也**没有任何“取口令”接口**：`GET /api/warden-token` 对任何方法、任何请求头一律 404 `gone`。
   - **拿写入权限只有两条路**（都只回种 Cookie，不回口令）：
     1. 一次性授权链接：启动时若没设 `CAGE_WARDEN_TOKEN`，控制台只打印口令文件路径 + `http://127.0.0.1:18900/?auth=<口令>`（或 `/warden?auth=<口令>`）；浏览器打开它，服务端比对通过后 `Set-Cookie: cage_warden=<随机会话号>; HttpOnly; SameSite=Strict; Path=/` 并 **302** 把 `?auth=` 摘掉。会话号是内存随机值（进程重启全部失效），不是口令。
     2. 页面上的「🔐 解锁写入 / 输入管理口令解锁写入」→ `POST /api/auth`（body `{"token":"<口令>"}`）校验通过种同一个 HttpOnly Cookie；`GET /api/auth` 只回 `{authenticated:true/false}`。前端 JS 里不保存任何明文口令。
   - 想用 curl 手动操作（持口令的监工才行）：
     ```powershell
     $t = Get-Content D:\newtype\data\warden_token.txt -Raw
     curl.exe -s -X POST http://127.0.0.1:18900/api/mode -H "content-type: application/json" -H "x-warden-token: $($t.Trim())" -d '{\"mode\":\"shadow\",\"actor\":\"me\"}'
     ```
4. **文件说明（零外部 npm 依赖）**：
   - `proxy.mjs`：OpenAI + Anthropic 双协议零断流外置网关（SSE 原字节透传 + 旁路审计 + API 路由）。除治理 `/api/*` 外的**所有 POST 一律经过行为锁与牢房审计**（不再靠路径白名单）；非 JSON 请求体 400（推理端点收到 multipart 同样 400）；请求体超 10MB 直接 413 `payload_too_large`；`count_tokens / embeddings / models` 等非生成端点不做应答审计（避免冤枉加压）。
   - `builtin_locks.mjs`：内置行为锁（骂句落盘、工具报错自动收割、检索思维链收割、元认知脚手架、进化护栏抓包）。身份键按 `trim().toLowerCase()` 归一（`"m1 "` 这种加空格洗白无效）；`cageCorrupt` 触发的 `DEGRADED_READONLY` 永远排在业务模式之前，shadow/enforce 都得先剥写工具。
   - `cage_mode.mjs`：运行时模式状态机（`shadow / enforce / strict_readonly / audit`），落盘 `data/cage_mode.json`，history 里带 `actor` 记录是谁切的。
   - `pao_bridge.mjs`：精简泡桥（GREEN/YELLOW/RED）。路径锁**两道**：`path.resolve` 判 `..` 穿越/工作区外系统文件，再把 `allowedRoot` 与目标都换成 `fs.realpathSync` 物理路径复判（目标不存在则回退到最深的已存在父目录 realpathSync）——**Windows junction / 符号链接指向工作区外一律 RED**（读 `C:\Windows\System32\drivers\etc\hosts` 这种直接拒，一个字节都不读）；只 `openSync + readSync` 前 2MB，不整文件 `readFileSync`。
   - `exp_tree.mjs`：经验树四层结构（领域 → 情境 → 做法 → 边界/反例）+ 后台自动巡检汇报。
   - `warden_loop.mjs`：双 AI 监工/囚犯轮流互换闭环调度器（自动吐出 `evolvedGuard` 升级笼子）。
   - `exp_distiller.mjs`：去特化经验蒸馏器（一键导出《专家级项目复盘与共通经验合集.md》）。
   - `ext_importer.mjs`：**外部经验/数据库免重跑迁移导入**（零外部依赖，≤120 行）。自动识别 4 种格式 —— ① JSON 数组/对象（字段别名 `scene|situation|title|question`、`trap|pitfall|warning`、`howToSucceed|solution|answer`）② CSV（真引号状态机，引号内逗号/换行/`""` 不拆列）③ Markdown（按 `##` 标题或 `- ` 列表拆条）④ SQLite `.dump` 里的 `INSERT INTO ... VALUES (...)`（有列名按列名映射，没列名按内容启发式补位）。统一走 `createOpenExpCard` 建卡（`contentHash` 内容寻址防篡改 + 去重），写完 `data/experiences_data.json` 后 `exp_tree.mjs` 立刻检索得到 —— **不用重跑任何任务**。HTTP 入口：`POST /api/import-external`（body `{format:"auto"|"json"|"csv"|"md"|"sql", content, source}`，返回 `{ok, formatDetected, imported, skippedDuplicates, total}`）。
   - `ace_playbook.mjs`：**ACE 增量原子账本 + 外部纯提示词活作弊单**（零外部依赖，145 行）。落盘 `data/ace_playbook.json`，每条 `{id, trigger, temptingTrap, pivotPoint, action, anchor, helpfulCount, harmfulCount, archived, quoteRef, updatedAt, contentHash}`（12 位 contentHash 只锚这 5 段正文，计数/反馈不进哈希）。`upsertDeltaEntry` **严格只做增量演进**：缺 `temptingTrap`（诱人错路/失效机制）或 `action`、或整条只是「注意/小心」这类空泛口号 → `{ok:false, reason:"missing_contrastive_trap"}` 拒收；**同分叉点（pivotPoint）只合并计数 + 只补空字段，原 temptingTrap/action/anchor 原文分毫不动**。`feedbackEntry` 有用 +1 / 带偏 +1，`harmfulCount >= 3 && harmfulCount > helpfulCount` 自动 `archived: true` 降级归档（**绝不删除**，归档后也不再进活作弊单）。`buildExternalCheatsheet` 把账本与 `experiences_data.json` 里带雷区+做法的净分条目按问题检索 Top-K，拼成**脱离代理代码**的纯提示词（诱人错路 → 分叉决策点 → 正解动作 + `[暗设前提X / 证伪点 / 未查证]` 自检钩子），同一条坑两个来源只留账本版本。
     ① `GET /api/playbook`（只读看账本，免口令）② `POST /api/playbook/cheatsheet`（只读生成活作弊单，**免写口令**，body `{q, limit}`）③ `POST /api/playbook/delta`（过口令 + CSRF 增量加条，空泛口号 422）④ `POST /api/playbook/feedback`（过口令 + CSRF 记 `helpful/harmful`）。
   - `model_router.mjs`：按模型名自动改道 + OpenAI↔Anthropic 透明互转。转包时对 `claude-sonnet-5-5` **自动剥离非默认 `temperature`**（真机实测 `api.lmuai.ai` 带非默认温度直接 `400: does not support non-default temperature`；等于默认值 1 的照传，其他模型一个字节都不动）。
   - `mcp_bridge.mjs`：**标准 MCP（JSON-RPC 2.0 over stdio）双向桥**。方向A：`node cage-app/mcp_bridge.mjs --serve --data-dir <dir>` 当标准 stdio MCP Server，只暴露 `query_experience_tree`（四层经验树避坑）/ `verify_pao_bridge`（泡桥核验原文与哈希）；方向B：按 `data/mcp_servers.json` 注册的 `serverId` spawn 外部 MCP Server（`listExternalMcpTools` / `callExternalMcpTool`）。**安全边界（真实情况，别当成沙箱）**：
     ① 命令白名单（`node / nodejs / python / python3 / uvx / uv / deno / bun / npx`，可用 `CAGE_MCP_ALLOWED_COMMANDS` 追加）+ 只认 `serverId`，`/api/mcp/*` 请求体里夹带的 `command` 一律无效；
     ② 子进程环境变量**只给最小白名单**（`PATH / SystemRoot / ComSpec / PATHEXT / HOME / USERPROFILE / TEMP / TMP / APPDATA / LOCALAPPDATA / LANG / NODE_ENV`），`CAGE_WARDEN_TOKEN`、`CAGE_UPSTREAM_KEY`、`WUYING_API_KEY` 和任何 `*_KEY / *_TOKEN / *_SECRET / *_PASSWORD` 名字的变量一个字节都不透传，`{ ...process.env }` 这种写法在本项目里禁止；
     ③ **白名单只挡 HTTP 侧参数夹带，真正的边界是 `data/mcp_servers.json` 的磁盘写权限**：能在 JSON 里写 `env` 的人本来就能把任意值（含密钥）塞给该 server —— 所以 `data/` 必须放在只有你自己能写的目录，别给被关的 AI 这份 JSON 的写权限；
     ④ `spawn` + 握手在同一个 `try/finally` 里，`spawn` 出来那一刻外层就持有 child 句柄，**握手超时/抛错一律先杀子进程**（Windows `taskkill /PID <pid> /T /F` 清整棵树，POSIX 按进程组 `-pid` SIGKILL），杀完等 OS 回收，绝不留孤儿 PID；
     ⑤ Windows 上 `npx` 实为 `npx.cmd`（`spawn("npx")` 直接 ENOENT），只有「Windows + 白名单内 `npx` + ENOENT」才回退 `cmd.exe /d /s /c npx.cmd <args...>`，参数仍按数组传且含 cmd 元字符（`& | > < ^ ( ) % " !`、换行）一律拒，其它命令不许走 cmd 回退；
     ⑥ 协议层不装死：带 `id` 却缺 `jsonrpc: "2.0"` 或 `method` 非法的包回 `-32600`（`id` 原样回填），未知方法 `-32601`，`params` 非对象 `-32602`，通知与纯脏行不回。
   - `plugin_bus.mjs`：热插拔插件总线（往 `data/plugins/` 放 `.mjs` 即可扩展新功能，不改主干）。
   - `user_ui.html` / `panel.html`：前端用户端与监工控制台（**纯静态页面，不含任何口令**；写入靠浏览器自动携带的 `cage_warden` HttpOnly Cookie）。两端导入抽屉都已接 `/api/import-external`（可选 `.json/.csv/.md/.sql` 文件或直接粘贴）。用户端顶部还有 **`📋 外部活作弊单`** 抽屉：敲一句要问外部 AI 的问题 → `POST /api/playbook/cheatsheet`（免写口令）→ 挑中的每条「诱人错路 / 分叉决策点 / 正解动作」单列摊开，带 `📄 一键复制整段`（`navigator.clipboard`，失败退 `document.execCommand`）与单条 `👍 有用 / 👎 带偏`（走 `/api/playbook/feedback`，要口令，撞 403 只提示解锁一次然后自动补做）。
