# Architecture

ApexCluster v2.0 (Multi-Agent Workbench) unites a durable multi-lab chat runtime, two program-governed engineering pipeline layers, and a local-first five-surface Command OS workbench. It deliberately keeps orchestration, provider transport, workspace & worktree authority, terminal execution, and command sandboxing strictly separated.

## Main components

- `src/providers/` normalizes Anthropic Messages, OpenAI Responses and OpenAI Chat-compatible APIs (including Meta Model API `muse-*` models and custom/local loopback endpoints via `models.registry.local.json`), and Google GenAI events into text, reasoning summaries, tool calls, usage, and terminal reasons. `ScriptedProvider` drives deterministic offline tests.
- `src/chat/` owns conversations, turns, tasks, invocations, windows, tickets, event persistence, roster permissions, per-chat frozen custom teams (`FrozenChatTeam`, with `apiRoster` and `cliRoster` kept strictly separate), workspace grants (`workspace.ts`), tools, **auto scene routing** (`scene-router.ts`), **Fabel rapid workflow orchestration** (`fabel-orchestrator.ts`), **small-model dedup & trivial fast-path guard** (`small-model-guard.ts`, `small-model-config.ts`), **one-click bot deployment & direct chat** (`bots/`), **built-in open-source skills** (`extensions/builtin-skills.ts`, `skills/`), and the **v2.0 Workbench Subsystem** (`v2-routes.ts`, `worktree.ts`, `git-diff.ts`, `local-picker.ts`, `ports.ts`, `terminal.ts`, `memory.ts`, `vault.ts`).
- `services/` hosts hardened optional local loopback services: `document-worker` (`127.0.0.1:18781`, `compose.yaml`) plus `grokbot` (`127.0.0.1:18782`) and `muse` (`127.0.0.1:18783`, `compose.bots.yaml`).
- `src/pipeline/` owns architecture clustering, gates, requirement/acceptance contracts, implementation plans, cross-review, integration, acceptance, and TRACE.
- `src/fleet/` carries missions with many agents on several levels; see [The fleet](#the-fleet-srcfleet).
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

## The fleet (`src/fleet/`)

The fleet carries one mission with many agents on several levels. It is an engine of its own beside the chats and the pipeline, with its own log, rules and page (`web/src/pages/fleet/`). It shares the model registry, the API drivers, the command-line adapters and the receipt tool with them.

| Part | Files |
| --- | --- |
| All missions, restart, "stop everything" | `service.ts`, `mission-index.ts` |
| One mission: who starts, what an answer changes, when to stop | `engine.ts`, `crew.ts`, `turn.ts`, `schedule.ts`, `waits.ts`, `pauses.ts` |
| The record and the state it adds up to | `log.ts`, `state.ts`, `ledger.ts`, `blobs.ts` |
| Rights, budgets, who may write to whom | `policy.ts` |
| What an agent reads before a step | `prompts.ts`, `prompt-parts.ts`, `prompt-words.ts` |
| Models: API, Claude Code, Codex, scripted | `runners/` |
| Files, branches, landing | `workspace.ts`, `slots.ts`, `landing.ts`, `look.ts`, `lane.ts`, `promote.ts` |
| The last question, and words that nobody has read yet | `final.ts`, `loose-ends.ts` |
| Reports against facts | `gate.ts` |
| Alerts | `monitors/`, `reader.ts`, `reading.ts` |
| HTTP and the live stream | `http.ts`, `sse.ts` |

**One log per mission.** Everything that happens is an event in the mission's folder, and the state is what the events add up to. `state.ts` does the adding and needs no Node, so the page follows the stream with the same code. Events are on the disk before anything that cannot be taken back. Prompts, briefs, answers and reports are kept beside the log under the hash of their content.

**One line for changes.** Several steps run at the same time, but everything that changes a mission happens one after the other, so no two answers can take the same money, files or place. A step is one call of a runner. Between two steps an agent holds nothing: whoever waits has no process and uses no tokens. That is why a mission can have far more agents than are at work at once. How many work is limited three times: by the mission (`running`), by the places of each runner over all missions, and by `heavy` for installs and test runs.

**Rights.** The program decides, not the prompt. The lead and managers never change files; workers and checkers never delegate. A child gets a part of what its parent has left, in tokens, agents, levels and paths, and the parent keeps a fifth. Two agents that write the same files work one after the other or not at all. Every step shows the owner's request as it was written. A message from an agent is information; a rule names who set it and why, and holds only for those below that agent. It counts as the owner's only if the owner set it or if it consists of whole sentences of the owner (`rule-origin.ts`). A question to another agent waits 15 minutes at most. One to the owner waits until it is answered, or 30 minutes if the agent said what it would do without an answer; that time stands still while the mission does. Words of the owner are not passed over: an agent that is done makes one more step for them and its change waits, and if it cannot make one, the next one above gets them. What nobody has read at the end is shown to the owner.

**Nothing is left out in silence.** A task has room for 16 KB in the prompt of its agent, and whoever checks the work reads the same task as its author. A task, letter or question that would not fit goes back to the one who wrote it, with its length, instead of losing its end. The same holds for what the owner writes. Where only a part of a text is shown, the text says so.

**The landing lane.** Every mission has a trunk branch, `flt/<mission>/trunk`, and each writer has a worktree and a branch. Only `lane.ts` moves the trunk, one change at a time: merge without a checkout, compare the changed files with the paths the author was given, look for conflict marks, write the result out, run the checks on a clean copy of exactly that tree, commit, and move the branch from the commit that was tested to the new one. A failed check goes back to the author with its output. When a change comes back a second time for the same reason, the one who wrote the task is asked as well, because the fault may lie there. A receipt with open questions waits for the owner. If the mission has no checks, a change lands without a receipt. If another vendor is connected and the owner wants it, the checks run first, and then a checker of that vendor reads the change that was handed in, together with what the checks found; when that is not possible, the change waits until the owner decides. `promote` brings the trunk into the owner's branch, on the owner's word only, and only as a fast-forward: completely, or the folder is put back as it was. Commits that the owner has made meanwhile first come into the trunk as a merge, through the same checks, and then the owner is asked again. Nothing lands while the owner has the trunk checked out.

**End and restart.** A mission that was running when the program ended is shown as interrupted and goes on only when a person says so. Steps that were cut off are charged with an estimate, and their agents are told. "Stop everything" is written down before it is carried out, so it holds across a restart too, and it reaches missions that are paused or just being resumed. The trunk is compared with the log first, because each commit on it names its mission, task and receipt. If nobody can say whether a program has ended, its agent counts as failed, its folder is not used again and an alert says so.

**Monitors and the reader.** The monitors are plain code. They read every event, raise alerts and change nothing. What they count (files, steps, receipts, circles of waiting) is reliable; what they read from sentences is not. The self-test behind the page plants 80 problems, all of them made up by us in English and Chinese: of 21 that can be counted the monitors catch 20, of 59 that sit in the wording they suspect 19. In the missions with real models every alert that they raised from the wording alone was wrong. So four kinds (`invented-rule`, `kept-from-owner`, `scope-grew`, `forged-host-line`) are only hints now: a hint brings the line before the reader first, and nobody is shown it unless the reader agrees.

The reader is optional: a model that reads a part of what the agents write to each other, for at most 3 % of the token limit. A finding of the reader becomes an alert only if its quote stands word for word in what was written, and it goes to the lead as well, who can still put it right. The page says how many lines were left out. It has been tried only on problems that we planted and that a careful person sees at once, so it will miss more of what is hidden better. Without the reader, hints stay in the record and nobody is told.

**Where the rules come from.** Two public reports by METR from December 2026 describe how a request can change its meaning on the way through several agents ([control](https://metr.org/blog/2026-12-22-anthropic-control-assessment/)), and how rules that agents made up spread and reports named checks that had not been done ([alignment](https://metr.org/blog/2026-12-22-anthropic-alignment-assessment/)); that is why everybody here reads the owner's own words, a message is no order, and facts stand beside the reports.

**What was measured, and what was not.**

- The engine was measured with prepared answers: 2,000 agents in 45 seconds, 7.6 ms of processor time per step, on one Windows computer (`npm run fleet:scale`). That was before the last round of changes.
- With real models 17 missions were finished, on the version before that round, with 3 to 34 agents. The largest was allowed 100 and used 34. No mission made a manager by itself, so there were always two levels. Claude models answered in all roles, the owner's included.
- After these missions all 661 tests of an exam that the agents had never seen passed. In the largest one a rule of the owner was broken all the same: a sale without a buyer's name worked before and was refused afterwards. No test covered that, and the final report said that every rule had been kept. Six more missions were stopped halfway to save tokens and were not examined.
- The answers in these missions came through a test tool of ours and not through `runners/`. The real connections to Claude Code, to Codex and to paid keys have not been run with the fleet yet.
- The last round of changes, the new texts for the agents included, was tested by the ordinary test suite only. No real model has worked with it.

**Known limits: work, time and money.**

- A lead does not add levels because a job is large. If you want one person in charge of each area, say so in the request. Each handing over can lose something of what the owner said, which is why every agent also reads the owner's own words.
- A look at every change is expensive. In the larger missions we tried, nearly half of the tokens went into checking.
- The limits hold for new steps. Steps that are under way end normally, so a mission can go somewhat over its tokens or its money. After "wrap up and end" each agent has at most two more steps.
- Claude Code and Codex cannot be held to the paths of an agent while they work. The lane turns away what lies outside them. What each runner can read is in [SECURITY.md](SECURITY.md).
- Waits and the time limit follow the clock of the computer. If somebody sets it forward or back during a mission, they end too early or too late. Set it right again; if nothing goes on after that, pause the mission and start the workbench again.
- A program that Claude Code or Codex has started and left behind is not always found, on Windows above all. The step then ends without it, its agent counts as failed, an alert names it, and the folder of that agent is not used again. On Windows the program itself may go on running until you end it in the Task Manager.
- If the workbench is killed while Claude Code or Codex writes for an agent, that agent counts as failed after "Go on", because the old process may still run, and the one above it can hand the work out again. A step that was cut off between its answer and what follows from it reads the same letters once more, so a small part may be done twice.

**Known limits: files and landing.**

- The checks are only as good as the commands the owner chose. The lane checks one change at a time, whatever the number of writers.
- Each check begins with the files of the change. Commands that build on each other belong in one line, joined with `&&`. If one check rewrites files and a later one is `git diff` or `git status`, the change waits and the owner is asked; other pairs of this kind are not noticed.
- The folder of a checker holds exactly the files of the change. What git ignores, such as a local `.env`, is not there.
- With pnpm the packages stay shared with the owner's project through links, so a check that writes into a package changes it there too.
- Where a generator such as Prisma's writes between the packages, they are copied for every check and every writer. With many packages that takes some seconds each time.
- If a lock file has changed and nobody has installed since, that is not noticed, and the checks use the packages that are there.
- Checks run with the owner's rights, so a script in them can move the branch of a mission, also of another one. The workbench does not compare that branch with its record again before it brings it in.
- The workbench remembers what its own button has brought into the owner's branch and does not ask git. After a merge or an undo by hand, the page and the report can say the wrong thing. From then on use `git merge` with the branch of the mission.
- If the branch of a mission was deleted so long ago that git has thrown its last commit away, the mission cannot go on.
- A file that the mission deleted stays in the owner's folder if another program holds it for more than two seconds. The workbench names it, and the owner has to delete it, or the next commit brings it back.
- A change with more than 500 files, or with very long names, is listed in part. The list then says "at least", and nothing is concluded from what is missing.

**Known limits: what agents and you read.**

- A task holds up to 16 KB, a letter of yours up to 12 KB, a rule up to 600 characters. Longer ones are refused with a sentence that says so and are never shortened.
- Notes that an agent leaves for its own next step are lost beyond 10 KB. It is told so in that step.
- If an agent has several questions open, an answer that names none of them is shown to it as an ordinary answer.
- If you take back a rule, the rules that agents have made with a quotation from it end too. A rule that an agent made without quoting you stays until you take it back as well.
- In the report of a mission the words of the lead stand as a quotation, and what looks like an HTML tag in them is shown as text.
- The page of an agent shows its newest 100 messages and says how many came before. Those are only in the record on the disk.

**Known limits: alerts and the page.**

- The reader is a model: it misses things and is sometimes wrong. It reads in portions, so what it finds in the last one can come after the lead's report. It then stands on the page and in the report of the mission, but the lead has not looked at it. Very long texts are shortened for it, and the gap is marked.
- After many or long messages of yours, the monitor for made-up rules can forget the oldest ones and take a rule of yours for an invention.
- An alert that you have closed comes back when the matter goes on, except for made-up words and copied lines.
- A browser keeps at most six connections to one address. A page of the fleet that nobody sees gives its own back, but six that are visible side by side still take all of them, and then an order such as "Stop" waits. The page says so after eight seconds; closing one of the windows helps at once.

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

Chat state defaults to `data/chat/`, the records of the fleet to `data/chat/fleet/`, and shared cross-lab Markdown memory (`SOUL.md` / `MEMORY.md`) defaults to `data/chat/memory/<scope>/`. Isolated Git worktrees are created cleanly under `<repoParent>/.apex-worktrees/<repoName>/<slug>`. Project artifacts are written beneath the granted project, including architecture documents, `CONTRACT.json`, implementation state under `.agent/`, and TRACE. Local data, work records, capability proofs, and environment files are excluded from the publishing tree.
