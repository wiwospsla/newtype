# NewType

**Zero-dependency transparent proxy gateway, governance planes, and glass-box workbench for LLM agents.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D23.4.0-brightgreen.svg)](./package.json)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)

NewType is a standalone Node.js runtime (`dependencies: {}`, built on native `node:sqlite` and `node:http`) that sits between your client / coding agent and upstream OpenAI- or Anthropic-compatible LLM APIs. Every rule, guardrail, input, parameter, and output is inspectable and adjustable at runtime rather than buried in opaque prompts.

---

## Quick Start (30 seconds)

### 1. Run locally (no install required)
```bash
# Requirement: Node.js >= 23.4.0
npm test                 # Full test suite (0 external dependencies)
npm run audit:arch       # Static architecture & call-graph audit
npm run bench:load       # Local gateway concurrency & SSE load test
npm run bench:ab         # Offline mock A/B harness benchmark
```

### 2. Start the transparent gateway & Glass-Box Studio
```bash
cp .env.example .env     # Set CAGE_UPSTREAM (and optional keys / OTLP / Sentry DSN)
npm run start:cage       # Starts on http://127.0.0.1:18900
```
- **Glass-Box 3-Column Studio** (inspect/edit `INPUT` | tune `PARAMS` | inspect `OUTPUT`): `http://127.0.0.1:18900/studio`
- **Spotlight Cockpit & 4D Experience Search** (`Ctrl+K`): `http://127.0.0.1:18900/`
- **Warden Admin & Live Diff Panel**: `http://127.0.0.1:18900/warden`
- **OpenAPI Spec**: `http://127.0.0.1:18900/api/openapi.json`

### 3. Docker Compose
```bash
cp .env.example .env
docker compose up -d     # Exposes 18900, persists ./data, built-in /api/healthz check
```

### 4. CLI & External Agent Integration
```bash
node tools/cli.mjs doctor             # Check Node version & host tool availability
node tools/cli.mjs graymodel .        # Generate one-page .newtype/graymodel.md
node tools/cli.mjs guard .            # Verify state & output SHA-256 receipt (PASS/FAIL/UNVERIFIED)
node tools/cli.mjs probe .            # Run active humble-probe round & 4-sense progress report
node tools/cli.mjs handoff .          # Generate strong/weak model task handoff cards
node tools/cli.mjs dlq list           # Inspect redacted dead-letter queue
node tools/cli.mjs batch --in in.jsonl --out out.jsonl --concurrency 4
```
- **Claude Code / Codex via local gateway**: run `tools\claude-local.cmd` or `tools\codex-local.cmd` (points to `http://127.0.0.1:18900`).
- **MCP Server**: `node tools/mcp_server.mjs` (exposes `graymodel`, `guard`, `handoff`, and world query tools over stdio JSON-RPC).

---

## Architecture Overview

```
Client / IDE / Agent (Claude Code, Codex, Cursor, Promptfoo, SDK)
                        │
                        ▼
┌──────────────────────────────────────────────────────────────────────┐
│  cage-app/proxy.mjs (18900) — Streaming OpenAI / Anthropic Gateway   │
├──────────────────────────────────────────────────────────────────────┤
│  Production & Dataflow Components                                    │
│  · production_governor.mjs  TTFT/Total P50/P95/P99, Bulkhead 429,    │
│                             Canary auto-rollback, OTLP & Sentry      │
│  · idempotency.mjs          Idempotency-Key replay, redacted DLQ     │
│  · drain.mjs                Graceful SIGTERM drain, 503 Retry-After  │
│  · tools/batch.mjs          Resumable JSONL batch + HMAC webhooks    │
├──────────────────────────────────────────────────────────────────────┤
│  Four Control Planes (wired via cage-app/plane_bus.mjs)              │
│  · policy_plane.mjs         Declarative policy.json, 5D non-comp PDP │
│  · eval_plane.mjs           Redacted trace capture & offline replay  │
│  · state_plane.mjs          Read-only 3-ledger snapshot & alignCheck │
│  · agent_plane.mjs          DAG runtime + Kahn cycle check + Saga    │
├──────────────────────────────────────────────────────────────────────┤
│  Multi-View Topology & Glass-Box Workbench                           │
│  · view_sense_engine.mjs    Nerve topology (β1 holes) & disparity    │
│  · active_view_loop.mjs     Humble hypothesis loop & 4-sense metrics │
│  · human_cockpit.mjs        Plain-language overview & undo window    │
│  · cockpit_search.mjs       4D classification & dedup search         │
│  · studio_ui.html           3-column transparent INPUT/PARAMS/OUTPUT │
├──────────────────────────────────────────────────────────────────────┤
│  core/ — 76 Zero-Dependency Pure Modules (see CORE_MODULES_MAP.md)   │
└──────────────────────────────────────────────────────────────────────┘
```

### Observability & Operations
- **Metrics**: `GET /api/metrics` (JSON) or `GET /api/metrics?format=prometheus` (Prometheus text format).
- **Tracing**: W3C `traceparent` propagation + optional non-blocking OTLP/HTTP export via `CAGE_OTLP_URL`.
- **Error Reporting**: Zero-dependency Sentry Envelope reporting via `CAGE_SENTRY_DSN` (auto-fires on canary rollback).
- **Health Probes**: `GET /api/healthz` (liveness) and `GET /api/readyz` (flips to `503` during graceful drain).

---

## Honest Scope & Limitations

1. **Deterministic scaffolding, not a replacement for LLMs**: Modules under `core/` and `cage-app/` are deterministic heuristics, data structures, and runtime guardrails. They do not replace model reasoning; they constrain inputs/outputs, record verifiable receipts, and surface discrepancies.
2. **Scope of transparency**: Transparency and auditability apply strictly to the NewType proxy, rules, ledgers, and workbench. Upstream closed-weight model internals remain a black box (`上游闭源模型内部权重仍为黑箱`).
3. **Offline benchmark disclaimer**: `npm run bench:ab` runs in `--mock` mode by default using scripted responses to verify the harness control loop; it does not represent real-world model accuracy. To evaluate real models, pass `--base-url` and `--model`.
4. **No universal cross-model benchmark claims**: Effectiveness varies by task and upstream model; this repository does not claim universal speedup or accuracy multipliers across arbitrary workloads.
5. **Production hot-path vs. on-demand / experimental modules (honest scope boundary)**:
   - **Always-on production hot path (executed on live gateway traffic & verified by `NODE_V8_COVERAGE`)**: `cage-app/proxy.mjs`, `route_table.mjs`, `workbench_routes.mjs`, `security_control_plane.mjs`, `plane_bus.mjs`, `policy_plane.mjs`, `eval_plane.mjs`, `state_plane.mjs`, `project_workspace.mjs`, `task_runner.mjs`, and the L2 loop (`core/world_facade.mjs`, `core/scenario_splitter.mjs`, `core/ucb_ranker.mjs`, `core/ab_loop.mjs`, `core/thinking_engine.mjs`, `core/sleep_consolidation.mjs`, `core/storage_runtime.mjs`, `core/safe_io.mjs`, `core/unified_physics_world.mjs`).
   - **On-demand / workbench / experimental `core/` library**: the remaining `core/*.mjs` modules are standalone zero-dependency building blocks invoked on demand via dedicated workbench APIs (`/api/world/*`, `/api/behavior/*`, `/api/conduit/*`, `/api/exploration/*`), CLI/MCP, or `tools/self_repurpose.mjs` — they are **not** executed on every `/v1/chat/completions` request.

---

## Documentation Index

| Document | Audience |
|---|---|
| [CORE_MODULES_MAP.md](./CORE_MODULES_MAP.md) | Auto-generated map of all `core/` modules, exports, callers, and tests |
| [DESIGN.md](./DESIGN.md) | Glass-Box 3-column Studio UI design specification |
| [NEWTYPE_4ROLE_WORKFLOW.md](./NEWTYPE_4ROLE_WORKFLOW.md) | Multi-role development, adversarial math review, and CI verification SOP |
| [极简上手指南.md](./极简上手指南.md) | Plain-language quickstart guide (Chinese) |
| [详细上手指南.md](./详细上手指南.md) | Full integration & customization guide (Chinese) |
| [NewType_全量思想理论与工程架构总纲_v3.txt](./NewType_全量思想理论与工程架构总纲_v3.txt) | Theoretical foundations and engineering architecture charter (Chinese) |
| [AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt](./AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt) | Contributor & coding-agent maintenance rules |
| [项目排查与修复速查手册.txt](./项目排查与修复速查手册.txt) | Troubleshooting & incident playbook |

---

## 六、许可证（MIT License）

- Licensed under the **MIT License** (`package.json`: `"license": "MIT"`, `"private": false`). See [LICENSE](./LICENSE).
- Regenerate the module map: `node tools/generate_core_map.mjs`.
- Run the reproducible mock A/B harness: `npm run bench:ab` (or with a real upstream: `node tools/benchmark_ab_repro.mjs --mode both --base-url http://127.0.0.1:18900 --model deepseek-chat`).
