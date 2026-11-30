# Architecture

Multi-Agent Workbench has one durable chat runtime and two pipeline layers. It deliberately keeps orchestration, provider transport, workspace authority, and command execution separate.

## Main components

- `src/providers/` normalizes Anthropic Messages, OpenAI Responses and OpenAI Chat-compatible APIs (including Meta Model API `muse-*` models and custom/local loopback endpoints via `models.registry.local.json`), and Google GenAI events into text, reasoning summaries, tool calls, usage, and terminal reasons. `ScriptedProvider` drives offline tests.
- `src/chat/` owns conversations, turns, tasks, invocations, windows, tickets, event persistence, roster permissions, per-chat frozen custom teams (`FrozenChatTeam`, with `apiRoster` and `cliRoster` kept strictly separate), workspace grants, tools, **auto scene routing** (`scene-router.ts`), **Fabel rapid workflow orchestration** (`fabel-orchestrator.ts`), **small-model dedup & trivial fast-path guard** (`small-model-guard.ts`, `small-model-config.ts`), **one-click bot deployment & direct chat** (`bots/`), and **built-in open-source skills** (`extensions/builtin-skills.ts`, `skills/`). Any verified API model or qualified local CLI seat (`claude`, `astra`, `sol`, `grok`) can be designated per chat as `rootSeat` with explicit dispatch authority (`proactive` / `explicit` / `none`) and member roles (`collaborator` / `writer` / `reviewer`), enforced fail-closed by `WorkspaceGateway` and `delegationWeight`. API and local CLI drivers remain distinct.
- `services/` hosts hardened optional local loopback services: `document-worker` (`127.0.0.1:18781`, `compose.yaml`) plus `grokbot` (`127.0.0.1:18782`) and `muse` (`127.0.0.1:18783`, `compose.bots.yaml`).
- `src/pipeline/` owns architecture clustering, gates, requirement/acceptance contracts, implementation plans, cross-review, integration, acceptance, and TRACE.
- `src/exec/` runs commands through a selected backend. Docker is the portable default; WSL bwrap and Windows MXC require local capability proof. `local-unsafe` is explicit and unsuitable for independent acceptance.
- `src/server/` exposes the local API. `web/` renders the workbench without receiving secret values.

## Architecture layer

The root lead maintains one proposal. A full cluster first asks Carbon for diverse ideas, then runs Astra and Opus concurrently. Each receives the other's paged result and acknowledges reading it before the program returns their deterministic aggregate to the lead. Sol builds the demo in the project's `demo/` directory. The program validates requirement IDs, acceptance IDs, sources, assumptions, and artifact hashes before gate A.

Model text cannot promote the pipeline. Durable program state, tool receipts, cross-window delivery acknowledgements, and schema validation do.

## Implementation layer

Sol and Opus co-sign a dependency-checked milestone DAG whose paths, owners, acceptance coverage, and commands are frozen. Sol owns the main workspace. Opus works only in an isolated candidate. The opposite provider family reviews the exact candidate hash and runs the frozen checks in a fresh sandbox.

Sol may integrate an approved candidate. The program records separate semantic checkpoints for integration and verification while preserving an existing repository's HEAD and index. Astra then runs the frozen acceptance checks against the latest product snapshot. TRACE is generated after adoption so that its own creation cannot invalidate reviewed source evidence.

This mixed-provider rule is intentional: an implementation author and reviewer cannot share a provider family. A single-provider roster remains useful for architecture work but is rejected when the full implementation contract requires independence.

## Smart routing, Fabel orchestration, small-model guard, bots, and built-in skills

1. **Auto scene routing (`src/chat/scene-router.ts`)**: Classifies Chinese and English prompts into `design` (`ppt | web | software | visual`), `academic` (`paper | literature | review | stats | latex`), or `general` (with negative disambiguation so routine software debugging/code-review prompts are not misclassified as visual design). Virtual product profiles resolve cleanly to concrete registered model specs without adding bare aliases to `config/models.registry.json`:
   - `claudedesign` → configurable Anthropic model (default `claude-opus-5-5` or user-configured `claudeDesignModel` / `claudeDesignBaseUrl`) + `src/chat/prompts/scene-design.md` + recommended design/slides skills.
   - `astra6.2max` + `claude-science` → cross-family `gpt-6.2-astra` (`effort: "max"`) paired with Anthropic `claude-opus-5-5` (or user-configured `claudeScienceModel` / `claudeScienceBaseUrl`) + `src/chat/prompts/scene-science.md` + recommended scientific skills.
   - Matched profiles persist as `ChatSceneProfile` on `ChatRecord`, materialize a valid `FrozenChatTeam`, and inject bounded scene guidance into `buildContext()` (`auxiliaryPart`) without touching local Claude CLI authentication.
2. **Fabel rapid workflow orchestration (`src/chat/fabel-orchestrator.ts`)**: Invokes `claude-fable-5-2` (accepting `fabel` / `fable` aliases; default `effort: "low"` for rapid planning) with strict JSON schema validation (`fabelWorkflowPlanSchema`) and DAG topological validation, producing a `ChatTeamInput`, ordered workflow steps, and a bounded `fabelKickoffContext`. Supports deterministic offline/heuristic planning when requested (`offline: true`) and fails closed (`FabelOrchestrationError`) when live orchestration fails and `fallbackToHeuristic` is `false`.
3. **Small-model guard (`src/chat/small-model-guard.ts`, `src/chat/small-model-config.ts`)**: Runs ahead of heavy multi-agent scheduling inside `ChatRuntime.sendAsync()` and delegated tool dispatches (`worker_submit`, `agent_submit`, `grok_submit` — explicitly exempting `purpose === 'execution_review'`):
   - **Duplicate / similar auto-cancellation**: Normalizes CJK and English text, runs exact match → small-model JSON verdict (`gpt-6-luna` default, configurable) → deterministic similarity fallback within `dedupWindowMs`, cancels redundant turns (`guardOutcome: 'cancel_duplicate'`) or subtasks, and preserves an explicit per-message `bypassSmallModelGuard: true` escape hatch.
   - **Trivial / low-value direct answer**: Answers greetings, acknowledgements, filler, and simple short questions directly via the small model (`guardOutcome: 'direct_answer'`), while strict non-interception guardrails keep prompts with attachments, explicit teams/bots, design/academic signals, or coding/analysis intent on the full runtime path.
4. **One-click loopback bots (`src/chat/bots/`, `services/grokbot/`, `services/muse/`, `compose.bots.yaml`)**: `BotDeployManager` manages isolated `grokbot` (`127.0.0.1:18782`) and `muse` (`127.0.0.1:18783`) HTTP services via structured `argv` (`shell: false`), supporting Docker Compose (`compose.bots.yaml`) with automatic fallback to zero-dependency local Node loopback processes, `/health` readiness probing, bounded in-memory sessions (20 turns, 100 sessions), clean `dispose()` child termination on shutdown, and direct chat via `POST /api/bots/:botId/chat` or `@grokbot` / `@muse` message routing.
5. **Built-in open-source skills (`src/chat/extensions/builtin-skills.ts`, `src/chat/skills/`)**: Ships 14 `SKILL.md` skills (2 native + 12 curated MIT/Apache-2.0 skills cataloged in `catalog.json` with notices in `ATTRIBUTION.md`). `ExtensionHost` mounts them opt-in via `builtinSkillsDir` (preserving empty-config test invariants), enforces strict frontmatter + `realpathSync` containment, strips host root paths from `/api/skills/catalog`, and lets user-configured skills override built-in IDs.

## Context and recovery

Each invocation is a fresh model window. The runtime estimates request size before sending, records actual usage, emits one soft-threshold notice, and switches windows before the configured hard threshold. A handoff packet is assembled mechanically from persisted source references, plans, dispositions, files, and receipts. Unknown or incomplete delivery stops recovery rather than guessing.

Events are append-oriented and materialized into chat state. Recovery resumes only safe windows; failures, cancellations, and unknown exits are not silently replayed.

## Trust boundaries

1. API keys are read from named environment variables by provider adapters. Values do not enter configuration, events, prompts, the browser API, CLI child processes, or execution containers. Local-subscription CLI adapters also explicitly scrub `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `CURSOR_API_KEY`, and all `*_API_KEY` variables before spawning child processes so subscription invocations cannot accidentally trigger paid API billing.
2. A workspace must be granted from a local native directory selection request. Paths are normalized and constrained to that grant.
3. Model-generated commands are structured argument arrays. The default Docker backend mounts only the work copy, runs as a non-root user, limits resources, and disables network for normal commands. Installation network access is a separate configured capability.
4. The execution image is configured by immutable local digest. The runtime does not pull, retag, or substitute an image.
5. Evidence refers to exact snapshots, commands, output hashes, and receipts. Independent acceptance operates on a frozen derived copy.
6. Custom upstream URLs for scene routing profiles (`claudeDesignBaseUrl`, `claudeScienceBaseUrl`) and bot bridges (`grokbot`, `muse`) pass SSRF checks allowing only public `https://` endpoints (rejecting private non-loopback IP literals and embedded credentials) or explicit loopback `http://127.0.0.1|localhost|[::1]`. Bot bridges never scrape browser cookies and never execute shell strings.

## Data and outputs

Chat state defaults to `data/chat/`. Project artifacts are written beneath the granted project, including architecture documents, `CONTRACT.json`, implementation state under `.agent/`, and TRACE. Local data, work records, capability proofs, and environment files are excluded from the publishing tree.
