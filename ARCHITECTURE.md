# Architecture

ApexCluster v2.0 (Multi-Agent Workbench) unites a durable multi-lab chat runtime, two program-governed engineering pipeline layers, and a local-first five-surface Command OS workbench. It deliberately keeps orchestration, provider transport, workspace & worktree authority, terminal execution, and command sandboxing strictly separated.

## Main components

- `src/providers/` normalizes Anthropic Messages, OpenAI Responses and OpenAI Chat-compatible APIs (including Meta Model API `muse-*` models and custom/local loopback endpoints via `models.registry.local.json`), and Google GenAI events into text, reasoning summaries, tool calls, usage, and terminal reasons. `ScriptedProvider` drives deterministic offline tests.
- `src/chat/` owns conversations, turns, tasks, invocations, windows, tickets, event persistence, roster permissions, per-chat frozen custom teams (`FrozenChatTeam`, with `apiRoster` and `cliRoster` kept strictly separate), workspace grants (`workspace.ts`), tools, **auto scene routing** (`scene-router.ts`), **Fabel rapid workflow orchestration** (`fabel-orchestrator.ts`), **small-model dedup & trivial fast-path guard** (`small-model-guard.ts`, `small-model-config.ts`), **one-click bot deployment & direct chat** (`bots/`), **built-in open-source skills** (`extensions/builtin-skills.ts`, `skills/`), and the **v2.0 Workbench Subsystem** (`v2-routes.ts`, `worktree.ts`, `git-diff.ts`, `local-picker.ts`, `ports.ts`, `terminal.ts`, `memory.ts`, `vault.ts`).
- `services/` hosts hardened optional local loopback services: `document-worker` (`127.0.0.1:18781`, `compose.yaml`) plus `grokbot` (`127.0.0.1:18782`) and `muse` (`127.0.0.1:18783`, `compose.bots.yaml`).
- `src/pipeline/` owns architecture clustering, gates, requirement/acceptance contracts, implementation plans, cross-review, integration, acceptance, and TRACE.
- `src/exec/` runs commands through a selected backend. Docker is the portable default; WSL bwrap and Windows MXC require local capability proof. `local-unsafe` is explicit and unsuitable for independent acceptance.
- `src/server/` exposes the loopback-only (`127.0.0.1`) authenticated local API (`x-workbench-token` + Host/Origin checks).
- `web/` renders the dual-theme (**Obsidian Nocturne Dark** default + **Command Deck Porcelain Light**), bilingual (`zh`/`en`) React 19 Command OS frontend without ever receiving raw API key values.

## v2.0 Multi-Surface Workbench & Backend Subsystem

Mounted from `src/chat/http.ts` via Zod-validated `src/chat/v2-routes.ts` and consumed through the typed `web/src/lib/v2-api.ts` client:

1. **Git Worktree Manager & Declarative Config Detection (`src/chat/worktree.ts`)**:
   - Exposes `GET/POST/DELETE /api/workspaces/:id/worktrees` to list, create isolated sibling worktrees under `<repoParent>/.apex-worktrees/<repoName>/<slug>`, and safely remove non-main worktrees.
   - `GET /api/workspace-config/detect` parses `apex.yaml`, `orca.yaml`, `.cursorrules`, `AGENTS.md`, `CLAUDE.md`, and `.devcontainer/devcontainer.json` for quick-run scripts, shared directories, default tabs, and safe non-secret `include` copies during worktree creation, auto-registering created worktrees in `WorkspaceRegistry`.
2. **Git Diff, Bounded File Explorer & Review-Notes Loop (`src/chat/git-diff.ts`)**:
   - Exposes `GET /api/workspaces/:id/git/status`, `GET /api/workspaces/:id/git/diff`, `GET /api/workspaces/:id/files`, and `GET /api/workspaces/:id/files/read` (`realpathSync` containment, 128 KB cap, binary and `.env`/secret rejection).
   - `POST /api/workspaces/:id/review-notes/dispatch` compiles clickable line-range review notes into structured prompts for either direct fixes (`mode: 'active'`) or independent multi-lab reviews (`mode: 'critique'`).
3. **Browser-Native Local Folder Picker (`src/chat/local-picker.ts`, `src/chat/workspace.ts`)**:
   - Exposes `GET /api/workspaces/browse` (Windows drive roots / POSIX `/` with `.git`, `package.json`, and config badges) and `POST /api/workspaces/grant` (`grantLocalDirectory` via `canonicalRoot()`), unlocking full workspace binding in `npm start` browser mode while preserving native OS selection (`POST /api/workspaces/select`) for Desktop WebView2.
4. **Loopback Port Discovery (`src/chat/ports.ts`)**:
   - `GET /api/workspaces/ports` runs a bounded (<2 s) loopback port scan classifying web dev servers (Vite/Next/React/HTTP), GrokBot (`:18782`), Muse (`:18783`), Document Worker (`:18781`), and ApexCluster API (`:5170`) for the embedded Preview surface and StatusBar HUD.
5. **Streaming Workspace Terminal with OSC 7501 (`src/chat/terminal.ts`)**:
   - `TerminalManager` manages workspace-contained shells (`GET/POST /api/terminals`, `POST /:id/{input,stop}`, `DELETE /:id`, `GET /:id/snapshot`, `GET /:id/stream` SSE) with a 256 KB scrollback ring buffer, automatic `*_API_KEY` env scrubbing, **OSC 7501** (`working` | `needs-you` | `idle`) live status parsing, and clean process-tree `dispose()` on shutdown.
6. **Shared Cross-Lab Markdown Memory (`src/chat/memory.ts`)**:
   - `GET/PUT /api/memory` atomically persists human-editable `SOUL.md` and `MEMORY.md` under `<dataRoot>/memory/<scope>/` (global or per-workspace), with `formatSharedMemoryContext()` surfacing bounded shared guidance across all 6 labs and bots.
7. **Session Vault Search & 6-Lab Telemetry HUD (`src/chat/vault.ts`)**:
   - `GET /api/vault/search` performs local full-text search across chat titles, messages, and built-in skills; `GET /api/telemetry/summary` aggregates 6-Lab readiness (`api` / `cli` / `offline`), attention triage counters (`needsYou`, `working`, `unread`, `completed`), and token/USD totals.
8. **Frontend Command OS (`web/src/`)**:
   - **Design System & Shell (`web/src/styles/`, `web/src/lib/{theme,i18n}.ts`, `web/src/components/{shell,palette,onboarding}/`)**: Obsidian Nocturne dark / Porcelain light tokens verified at WCAG ≥ 4.5:1 contrast, worktree-first attention triage Sidebar, 28px Telemetry StatusBar, `Ctrl/⌘+K` CommandPalette, 10s QuickSetupModal, and 7-tab Environment Settings (`web/src/pages/environment/`).
   - **Five-Surface Right Workbench & Rich Markdown (`web/src/pages/chat/surfaces/`, `web/src/components/markdown/MarkdownRich.tsx`)**: Borderless `WorkspaceSurfaceBar` + 6 layout presets switching seamlessly between `Observatory`, `DiffReviewPane` (Unified/Split + inline `DiffCommentCard`), `TerminalPane` (safe pure-React ANSI + OSC 7501), `PreviewPane` (loopback iframe + responsive viewports + Design Note capture), and `ArenaMemoryPane` (6-Lab Matrix, `SOUL.md`/`MEMORY.md` editor, Session Vault), coordinated across shell components via `apex:switch-surface`, `apex:apply-layout`, `apex:open-folder-picker`, `apex:inject-prompt`, and `apex:open-quick-setup` CustomEvents. Assistant answers render via zero-`dangerouslySetInnerHTML` GFM + DOMParser-sanitized lazy Mermaid SVGs.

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
2. **Fabel rapid workflow orchestration (`src/chat/fabel-orchestrator.ts`)**: Invokes `claude-fable-5-2` (accepting `fabel` alias; default `effort: "low"` for rapid planning) with strict JSON schema validation (`fabelWorkflowPlanSchema`) and DAG topological validation, producing a `ChatTeamInput`, ordered workflow steps, and a bounded `fabelKickoffContext`. Supports deterministic offline/heuristic planning when requested (`offline: true`) and fails closed (`FabelOrchestrationError`) when live orchestration fails and `fallbackToHeuristic` is `false`.
3. **Small-model guard (`src/chat/small-model-guard.ts`, `src/chat/small-model-config.ts`)**: Runs ahead of heavy multi-agent scheduling inside `ChatRuntime.sendAsync()` and delegated tool dispatches (`worker_submit`, `agent_submit`, `grok_submit` — explicitly exempting `purpose === 'execution_review'`):
   - **Duplicate / similar auto-cancellation**: Normalizes CJK and English text, runs exact match → small-model JSON verdict (`gpt-6-luna` default, configurable) → deterministic similarity fallback within `dedupWindowMs`, cancels redundant turns (`guardOutcome: 'cancel_duplicate'`) or subtasks, and preserves an explicit per-message `bypassSmallModelGuard: true` escape hatch.
   - **Trivial / low-value direct answer**: Answers greetings, acknowledgements, filler, and simple short questions directly via the small model (`guardOutcome: 'direct_answer'`), while strict non-interception guardrails keep prompts with attachments, explicit teams/bots, design/academic signals, or coding/analysis intent on the full runtime path.
4. **One-click loopback bots (`src/chat/bots/`, `services/grokbot/`, `services/muse/`, `compose.bots.yaml`)**: `BotDeployManager` manages isolated `grokbot` (`127.0.0.1:18782`) and `muse` (`127.0.0.1:18783`) HTTP services via structured `argv` (`shell: false`), supporting Docker Compose (`compose.bots.yaml`) with automatic fallback to zero-dependency local Node loopback processes, `/health` readiness probing, bounded in-memory sessions (20 turns, 100 sessions), clean `dispose()` child termination on shutdown, and direct chat via `POST /api/bots/:botId/chat` or `@grokbot` / `@muse` message routing.
5. **Built-in open-source skills (`src/chat/extensions/builtin-skills.ts`, `src/chat/skills/`)**: Ships 14 `SKILL.md` skills (2 native + 12 curated MIT/Apache-2.0 skills cataloged in `catalog.json` with notices in `ATTRIBUTION.md`). `ExtensionHost` mounts them opt-in via `builtinSkillsDir` (preserving empty-config test invariants), enforces strict frontmatter + `realpathSync` containment, strips host root paths from `/api/skills/catalog`, and lets user-configured skills override built-in IDs.

## Context and recovery

Each invocation is a fresh model window. The runtime estimates request size before sending, records actual usage, emits one soft-threshold notice, and switches windows before the configured hard threshold. A handoff packet is assembled mechanically from persisted source references, plans, dispositions, files, and receipts. Unknown or incomplete delivery stops recovery rather than guessing.

Events are append-oriented and materialized into chat state. Recovery resumes only safe windows; failures, cancellations, and unknown exits are not silently replayed.

## Trust boundaries

1. API keys are read from named environment variables by provider adapters. Values do not enter configuration, events, prompts, the browser API, CLI child processes, terminal shells, or execution containers. Local-subscription CLI adapters and workspace terminals explicitly scrub `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `CURSOR_API_KEY`, and all `*_API_KEY` variables before spawning child processes.
2. A workspace must be explicitly granted via loopback-authenticated `POST /api/workspaces/select` (native OS picker) or `POST /api/workspaces/grant` (browser folder picker / worktree auto-grant), protected by `x-workbench-token` and strict Host/Origin validation. All file reads, diffs, and terminal `cwd` paths are normalized via `realpathSync` and constrained to granted workspaces.
3. Model-generated commands are structured argument arrays. The default Docker backend mounts only the work copy, runs as a non-root user, limits resources, and disables network for normal commands. Installation network access is a separate configured capability.
4. The execution image is configured by immutable local digest. The runtime does not pull, retag, or substitute an image.
5. Evidence refers to exact snapshots, commands, output hashes, and receipts. Independent acceptance operates on a frozen derived copy.
6. Custom upstream URLs for scene routing profiles (`claudeDesignBaseUrl`, `claudeScienceBaseUrl`) and bot bridges (`grokbot`, `muse`) pass SSRF checks allowing only public `https://` endpoints (rejecting private non-loopback IP literals and embedded credentials) or explicit loopback `http://127.0.0.1|localhost|[::1]`. Live Preview restricts iframe navigation strictly to loopback origins.

## Data and outputs

Chat state defaults to `data/chat/`, and shared cross-lab Markdown memory (`SOUL.md` / `MEMORY.md`) defaults to `data/chat/memory/<scope>/`. Isolated Git worktrees are created cleanly under `<repoParent>/.apex-worktrees/<repoName>/<slug>`. Project artifacts are written beneath the granted project, including architecture documents, `CONTRACT.json`, implementation state under `.agent/`, and TRACE. Local data, work records, capability proofs, and environment files are excluded from the publishing tree.
