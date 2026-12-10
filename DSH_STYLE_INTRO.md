# newtype — Local Agent Harness & AI Control Plane

Zero-dependency Node.js (`>= 23.4.0`) proxy gateway, governance control planes, and transparent web workbench (`dependencies: {}`, native `node:http` + `node:sqlite`, MIT).

## Taxonomy & Objective Positioning

In 2025–2026 industry terminology, this project sits at the intersection of two established categories:

- **Agent Harness** (execution loop, verification gates, tool probing, and experience memory wrapped around an LLM);
- **AI Gateway / Control Plane** (streaming proxy, concurrency bulkhead, idempotency, DLQ, policy PDP, observability, and canary rollback).

### Objective comparison against mature peers

| Dimension | Mature peers | NewType current status |
|---|---|---|
| Production gateway | LiteLLM, Bifrost, Portkey, Envoy AI Gateway | Lightweight single-node equivalent (zero deps, TTFT/P99, bulkhead 429, canary rollback, idempotency, redacted DLQ, graceful drain, Prometheus/OTLP/Sentry). Not a distributed multi-region cluster. |
| Coding agent UX | Claude Code, Codex CLI, Cursor, OpenHands | Works best *underneath* or *alongside* them (via `18900` proxy, CLI, or MCP), not as a replacement IDE. |
| Verification & transparency | Promptfoo, Langfuse, Knip | Strong local deterministic gates (`audit:arch`, call-graph audit, mutation check, 917 automated tests, 3-column `/studio` and `/workspace` L0–L3 drill-down). |
| Open-ended agency (self-positioning & escalation) | CodeAct, ToolMaker, multi-model routing | Supports host tool detection, multimodal HTTP adapters, and open self-positioning (`assessOpenSelfPosition`: compute/modality/ecosystem boundary check → escalate to frontier model / synthesize script / inspect tool `--help`). Still requires human-provided API keys and upstream endpoints. |

## Architecture Map

| Directory / Entry | Role | Contract |
|---|---|---|
| `cage-app/proxy.mjs` | Streaming OpenAI / Anthropic HTTP proxy (default `18900`), route table, auth/CSRF | Production — tested |
| `cage-app/production_governor.mjs` | TTFT/Total P50/P95/P99, bulkhead 429 + TTL, canary auto-rollback, OTLP & Sentry | Production — tested |
| `cage-app/idempotency.mjs`, `drain.mjs` | `Idempotency-Key` replay, redacted DLQ (`dlq.jsonl`), graceful SIGTERM drain | Production — tested |
| `cage-app/plane_bus.mjs`, `policy_plane.mjs`, `eval_plane.mjs`, `state_plane.mjs`, `agent_plane.mjs` | 4 decoupled control planes (5D non-compensatory PDP, redacted eval replay, read-only 3-ledger snapshot, DAG + Saga) | Production — tested |
| `cage-app/view_sense_engine.mjs`, `active_view_loop.mjs` | Multi-view nerve topology (`β1`, disparity `Δ/D`, VoI), humble hypothesis loop, 4-sense progress | Production — tested |
| `cage-app/workspace_ui.html`, `studio_ui.html`, `user_ui.html`, `metrics_ui.html` | Zero-CDN web interfaces: `/workspace` (customizable L0–L3 + Hard waterfall), `/studio` (3-column I/P/O), `/` (Spotlight + 4D search), `/metrics` (live monitor) | Production — tested |
| `tools/cli.mjs`, `tools/mcp_server.mjs`, `tools/batch.mjs` | CLI (`doctor`, `graymodel`, `guard`, `probe`, `handoff`, `dlq`, `batch`), stdio MCP server, resumable JSONL batch + HMAC webhook | Production — tested |
| `core/` (76 modules) | Pure, zero-relative-import deterministic kernels (see `CORE_MODULES_MAP.md`) | Library — tested |

## Explicit Non-Goals & Boundaries

- Does not replace upstream LLM reasoning weights; upstream closed models remain black boxes.
- Single-process local runtime by default; multi-node distributed consensus is out of scope.
- `npm run bench:ab` defaults to `--mock` (loop mechanics only, not real model accuracy).
- Autonomous tool inspection, script synthesis, and frontier-model escalation are bounded by configured upstream keys and host OS permissions.
