# Changelog

All notable changes to **ApexCluster** (Multi-Agent Workbench) are documented here. The format follows Keep a Changelog, and versions follow semantic versioning.

## [2.0.0] - 2026-12-09

### Added

- **Obsidian Nocturne (Dark, Default) + Command Deck Porcelain (Light) + Bilingual ZH/EN Design System**: Added `web/src/lib/theme.ts`, `web/src/lib/i18n.ts`, pre-paint theme/locale script in `web/index.html`, dual-theme `color-mix()` semantic surfaces in `web/src/styles/{tokens,base}.css`, and WCAG >= 4.5:1 dual-theme contrast verification in `web/src/styles/styles.test.ts`.
- **5-Surface Multi-Lab Split Workbench (`web/src/pages/chat/surfaces/`)**:
  - `WorkspaceSurfaceBar.tsx`: Quiet monochrome pill tabs (`Observatory | Diff Review | Terminal | Preview | 6-Lab Arena`) with live telemetry badges and 6 one-click Task Layout Presets (`Focus Chat`, `Observatory`, `Code + Diff`, `Dev + Terminal`, `UI + Preview`, `6-Lab Mission`).
  - `DiffReviewPane.tsx`: Unified & Split side-by-side Git diff reviewer, workspace file explorer, clickable/Shift-selectable line ranges with inline `DiffCommentCard` (`Bug` / `Refactor` / `Security` / `Perf` / `Style`), **Send Notes to Chat**, and **Dispatch Cross-Lab Critique**.
  - `TerminalPane.tsx`: Multi-tab workspace streaming terminal with safe pure-React ANSI SGR color rendering, **OSC 7501** (`working` / `needs-you` / `idle`) live status detection, `↑/↓` history, and auto-detected `apex.yaml` / `orca.yaml` quick-run script chips.
  - `PreviewPane.tsx`: Embedded loopback-only localhost preview browser with live port discovery (`/api/workspaces/ports`), Desktop / Tablet (`768px`) / Mobile (`390px`) viewports, and docked **Design Note → Claude Design / `@Muse`** feedback capture.
  - `ArenaMemoryPane.tsx`: Live **6-Lab Matrix & Arena** with side-by-side seat output comparison, Workspace/Global **`SOUL.md` & `MEMORY.md`** Markdown editor + live preview (`Ctrl+S`), and full-text **Session Vault** search across chats, messages, and 14 built-in skills.
  - `FolderPickerModal.tsx`: Browser-native local directory browser (drive roots, breadcrumbs, `.git`/`pkg`/`orca.yaml` badges) and **Git Worktrees** manager tab (create, switch, and safely remove isolated worktrees directly from `npm start` web mode).
- **Rich Safe GFM + Lazy Mermaid Renderer (`web/src/components/markdown/MarkdownRich.tsx`)**: Upgraded assistant answers to render aligned tables, task lists, GitHub-style callout blocks, syntax-tinted copyable code blocks, diff `+`/`-`/`@@` coloring, and DOMParser-sanitized lazy-loaded Mermaid SVGs with zero `dangerouslySetInnerHTML`.
- **Worktree-First Shell, `Ctrl/⌘+K` Command Palette, 10s Quick Setup & 7-Tab Settings**:
  - Upgraded `Sidebar.tsx` (unified ApexCluster v2.0 branding, Needs-You attention banner, Workspaces with Git branch/`+N -M` indicators, pulsing status dots) and `StatusBar.tsx` (6-Lab Ready HUD, clickable active dev ports, attention counters, token/USD readout, theme & locale toggles).
  - Added `CommandPalette.tsx` (`Ctrl/⌘+K` sub-50ms jump & dispatch with Vault search and `> route:`, `> fabel:`, `@grokbot`, `@muse` actions) and `QuickSetupModal.tsx` (6-Lab health matrix, theme/language picker, 1-click `orca.yaml` / `.cursorrules` / `devcontainer.json` detector).
  - Refactored `EnvironmentPage.tsx` into a calm 7-tab left-nav Settings workspace (`Labs & Keys`, `Routing & Fabel`, `Workspaces & Worktrees`, `Bots`, `Skills & MCP`, `Media Engines`, `Appearance & Shortcuts`).
- **Modular V2 Backend Workbench APIs (`src/chat/v2-routes.ts`)**: Added `src/chat/worktree.ts`, `src/chat/git-diff.ts`, `src/chat/local-picker.ts`, `src/chat/ports.ts`, `src/chat/terminal.ts`, `src/chat/memory.ts`, `src/chat/vault.ts`, `web/src/lib/v2-api.ts`, root declarative `apex.yaml`, and comprehensive offline integration coverage in `tests/v2-workspace-workbench.test.ts`.
- **Upgraded Interactive GitHub Pages Demo (`web/demo/`)**: Mocked all v1.1 + v2.0 workbench endpoints so visitors can interactively explore Git Worktrees, Split Diff annotations, ANSI/OSC 7501 Terminal, editable `SOUL.md`/`MEMORY.md`, Session Vault, and `Ctrl+K` with zero backend.

### Changed

- Updated `scripts/desktop/build-portable.mjs` to bundle `@anthropic-ai/sdk`, `@google/genai`, `openai`, `compose.bots.yaml`, `services/{grokbot,muse}`, and `scripts/deploy-bots.{ps1,sh}` under unified `ApexCluster` portable naming.
- Elevated `Welcome.tsx` into a flagship Command OS launchpad with live 6-Lab readiness strip, 6 one-click starter missions, and Quick Setup / Folder Picker CTAs.
- Updated `tests/chat-runner-windows.test.ts` to skip cleanly when host Windows MXC fails environmental DLL initialization (`0xC0000142`) while preserving strict assertions where supported.

### Security

- Resolved root `cross-spawn` advisory and `web/` `dompurify` high advisory via `npm audit fix` (0 critical / 0 high remaining).
- Enforced `realpathSync` workspace containment, secret/binary filtering, loopback-only iframe origins, API-key env scrubbing across workspace terminals, and strict `x-workbench-token` CSRF protection on all new v2.0 endpoints.

## [1.1.0] - 2026-11-30

### Added

- **Auto Scene Routing (`claudedesign`, `astra6.2max`, `claude science`)**: Added bilingual CN/EN scene classification and virtual profile routing (`src/chat/scene-router.ts`, `config/presets/roster.{design,science}.json`, `src/chat/prompts/scene-{design,science}.md`, `POST /api/chat-route/preview`). Art, PPT, web, and software UI prompts automatically route to `claudedesign` (default `claude-opus-5-5`, overridable via `CLAUDEDESIGN_MODEL` / `CLAUDEDESIGN_BASE_URL`); academic paper, literature review, LaTeX, peer-review, and statistical prompts automatically route to cross-family `astra6.2max` (`gpt-6.2-astra` @ `max`) + `claude science` (default `claude-opus-5-5`, overridable via `CLAUDE_SCIENCE_MODEL` / `CLAUDE_SCIENCE_BASE_URL`). Operates 100% via API and config without triggering local Claude CLI authentication.
- **Fabel Rapid Workflow Orchestration**: Added `src/chat/fabel-orchestrator.ts`, `config/presets/roster.fabel-rapid.json`, `src/chat/prompts/fabel-orchestrator.md`, and `POST /api/fabel/orchestrate` to synthesize multi-agent teams, DAG workflow steps, and recommended skills rapidly using `claude-fable-5-2` (`fabel` / `fable` aliases, default `low` effort), materializing directly into `FrozenChatTeam` with interactive preview and one-click launch in Command Deck.
- **One-Click Deployment & Direct Chat for `grokbot` and `muse`**:
  - Registered Meta Muse Model API models (`muse-spark-1.3`, `muse-wonder-1.0`, `muse-ember-1.0`, `https://api.meta.ai/v1`, `META_MODEL_API_KEY`) in `config/models.registry.json` (18 models total across 6 frontier labs).
  - Added hardened loopback services `services/grokbot` (`127.0.0.1:18782`, xAI `https://api.x.ai/v1` / `grok-4.7`) and `services/muse` (`127.0.0.1:18783`, Meta `https://api.meta.ai/v1` / `muse-spark-1.3`), `compose.bots.yaml`, one-click CLIs (`scripts/deploy-bots.ps1`, `scripts/deploy-bots.sh`), backend manager/client (`src/chat/bots/`), HTTP endpoints (`GET /api/bots`, `POST /api/bots/:botId/{deploy,stop,chat}`), and direct `@grokbot` / `@muse` chat integration in the composer and `POST /api/chats/:id/messages`.
- **Small-Model Guard (Duplicate Auto-Cancellation & Trivial Topic Fast-Path)**: Added `src/chat/small-model-config.ts` and `src/chat/small-model-guard.ts` (default `gpt-6-luna`; supports `claude-haiku-5-5`, `deepseek-flash`, `muse-ember-1.0` plus deterministic offline heuristics) to automatically cancel duplicate/similar user questions and delegated subtasks (`worker_submit` / `agent_submit` / `grok_submit`, exempting `execution_review`) and directly answer trivial greetings/chitchat with strict non-interception guardrails and one-click bypass (`bypassSmallModelGuard: true`).
- **14 Built-In Open-Source GitHub Skills**: Preserved `document-delivery` and `source-research` and added 12 curated MIT / Apache-2.0 skills (`frontend-design`, `ui-ux-pro-max`, `ppt-master`, `frontend-slides`, `canvas-design`, `scientific-writing`, `literature-review`, `peer-review`, `venue-templates`, `statistical-analysis`, `workflow-planning`, `systematic-debugging`) with `src/chat/skills/catalog.json`, `src/chat/skills/ATTRIBUTION.md`, `src/chat/extensions/builtin-skills.ts`, `GET /api/skills/catalog`, and `GET /api/skills/catalog/:id`.
- **Command Deck Web UI Upgrades**: Added composer smart route / Fabel preview / `@GrokBot` / `@Muse` controls (`SmartRouteControls.tsx`), turn badges and duplicate-bypass actions in `TurnBlock.tsx`, and settings panels for Routing & Small-Model Guard (`#env-routing`), One-Click Bots (`#env-bots`), and the interactive Built-in Skills Browser (`#env-skills`).
- **Deterministic Offline Tests**: Added comprehensive backend and frontend suites (`tests/chat-scene-router.test.ts`, `tests/chat-fabel-orchestrator.test.ts`, `tests/chat-small-model-guard.test.ts`, `tests/chat-bot-deploy.test.ts`, `tests/chat-builtin-skills.test.ts`, `tests/chat-v2-integration.test.ts`, and `web/` v2 Vitest suites).

### Changed

- Extended `GET/PUT /api/chat-settings` (`extensionConfigSchema`) with defaulted `sceneRouting`, `fabelOrchestrator`, `smallModelGuard`, `bots`, and `builtinSkills` configuration sections while preserving backward compatibility for existing settings files.
- Updated `ExtensionHost` with opt-in `builtinSkillsDir` mounting so default chats expose built-in skills progressively without altering isolated `ExtensionHost` unit invariants.
- Updated `.env.example` with empty placeholder keys for Meta Muse and optional overrides for scene routing, Fabel orchestration, bots, and the small-model guard.

### Security

- Enforced SSRF validation (`https://` public endpoints or loopback `http://127.0.0.1|localhost|[::1]` only, rejecting private non-loopback IPs and embedded credentials) on all custom scene routing and bot bridge URLs.
- Hardened `services/grokbot` and `services/muse` as non-root, read-only-rootfs-compatible loopback services with structured `argv` (`shell: false`) process spawning, clean child termination on shutdown, and zero browser cookie scraping.
- Enforced strict frontmatter validation, `realpathSync` symlink containment, and stripped host filesystem roots from `/api/skills/catalog` responses.

## [1.0.0] - 2026-11-20

### Added

- Direct provider adapters for Anthropic Messages, OpenAI Responses-compatible APIs, and Google GenAI, with exact model/effort validation and listing proof.
- Configurable multi-provider seat roster, worker pools, cost/token budgets, rate-limit scheduling, and durable context-window handoffs.
- Optional weighted delegation: when every seat and worker pool declares `delegationWeight`, a seat may dispatch only to targets with a strictly lower weight. Rosters without weights keep their original delegation policy.
- Architecture pipeline with full and pair clusters, source-linked requirements, acceptance contracts, runnable demos, independent review, and gate A.
- Mixed-provider implementation pipeline with co-signed milestone plans, isolated candidates, cross-family review, Git checkpoints, independent Astra acceptance, TRACE, and gate B.
- Docker execution backend with offline normal jobs, controlled installation network, named cache, resource limits, receipts, snapshot isolation, cancellation, and cleanup.
- Optional WSL bwrap and Windows MXC runners based on local capability proof, plus an explicit unsafe local compatibility backend.
- Command Deck (`指挥台`) web UI featuring a unified shell, live observatory task map with dispatch/return animations, full-screen architecture view (topology, decision pipeline, and context usage), tabbed collaboration inspector, explicit gate A/B decision cards, task history inspector, and environment/connections dashboard.
- Static online demo (`web/demo/`) driven by preset synthetic data (RoomDesk meeting-room booking app with 30 automated tests), GitHub Pages deployment workflow (`.github/workflows/pages-demo.yml`), README screenshots and walkthrough GIF (`docs/images/`), and a matching built-in offline RoomDesk fixed demo (`web/public/fixed-demo/`).
- Headless JSONL CLI with presets, automatic or interactive gates, model status, context limits, fan-out progress, and cost visibility.
- Fully offline end-to-end demo using scripted providers and a real local Docker sandbox.
- Windows and Ubuntu CI, live-smoke guardrails, and a pre-publish privacy/secret scan.

### Changed

- Shipped rosters bind Astra and Sol to `gpt-6.2-astra` and `gpt-6.2-sol`. The registry retains `gpt-6-astra` and `gpt-6.1-sol` so existing API chats keep their frozen bindings. CLI-mode defaults follow the same models; CLI capability proofs are bound to the model ID and must be regenerated.
- OpenAI Responses requests carry the system prompt as the leading `developer` input item. GPT-6.2 appends top-level `instructions` after `input` and bills them uncached on every request. xAI and DeepSeek requests still use `instructions`.
- Portable defaults now use repository-relative data locations.
- Legacy local CLI mode remains available as a separate compatibility path; API mode is the default for clean installations and headless pipelines.
- Context management uses verified physical limits and actual response usage instead of fixed API-mode approximations.

### Security

- API keys are environment-only and excluded from prompts, persistence, browser responses, CLI children, and execution sandboxes.
- Workspace grants, immutable execution images, structured command arguments, cross-provider review, and evidence hashes are enforced by the program.
- Updated the root lockfile to `zod` 4.6.7 and `fast-uri` 3.1.9, and updated DOMPurify to 3.4.18 to remove the reported critical web finding.
- Disclosed seven unresolved audit nodes: five high-severity development-only glob/toolchain nodes and two low-severity Mermaid/KaTeX runtime nodes. Loopback development defaults and strict Mermaid rendering reduce exposure but do not resolve the advisories; major toolchain replacement is deferred beyond v1.0.0.
