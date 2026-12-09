<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/apexcluster-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/apexcluster-logo.svg" />
  <img src="docs/images/apexcluster-logo.svg" alt="ApexCluster Logo" width="96" />
</picture>

# ApexCluster v2.0

### The Local-First Multi-Lab Agent Command OS

**6 Frontier Labs (18 Pinned Models) · Program-Governed Fabel DAG Orchestration · Git Worktree Isolation · 5-Surface Workbench (Observatory · Split Diff Review · Streaming ANSI/OSC 7501 Terminal · Live Preview · 6-Lab Arena & Shared `SOUL.md`/`MEMORY.md`) · `Ctrl/⌘+K` Jump & Dispatch · Zero Cloud Lock-In**

<p>
  <a href="https://johnson-durui.github.io/ApexCluster/"><strong>▶ Live Interactive Demo</strong></a> ·
  <a href="README.md">中文</a> ·
  <a href="README.en.md"><strong>English</strong></a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="apex.yaml"><code>apex.yaml</code></a> ·
  <a href="docs/CONFIGURATION.md">Configuration</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p>
  <a href="https://johnson-durui.github.io/ApexCluster/"><img src="https://img.shields.io/badge/Live%20Demo-GitHub%20Pages%20v2.0-6366F1?logo=githubpages&logoColor=white" alt="Live Online Demo" /></a>
  <img src="https://img.shields.io/badge/Release-v2.0.0-8B5CF6" alt="v2.0.0" />
  <img src="https://img.shields.io/badge/Labs-6%20Frontier%20Labs%20%C2%B7%2018%20Models-0EA5E9" alt="6 Frontier Labs 18 Models" />
  <img src="https://img.shields.io/badge/Workbench-5%20Surfaces%20%2B%20Git%20Worktrees-10B981" alt="5-Surface Workbench and Git Worktrees" />
  <img src="https://img.shields.io/badge/Auth-Local%20Subscriptions%20%2B%20BYOK-0284C7" alt="Local Subscriptions + BYOK" />
  <img src="https://img.shields.io/badge/Theme-Obsidian%20Dark%20%2B%20Porcelain%20Light-18181B" alt="Dual Theme" />
  <img src="https://img.shields.io/badge/Skills-14%20Built--in%20Open%20Skills-059669" alt="14 Built-in Skills" />
  <img src="https://img.shields.io/badge/Sandbox-Immutable%20Docker-2496ED?logo=docker&logoColor=white" alt="Immutable Docker Sandbox" />
  <img src="https://img.shields.io/badge/License-MIT-0E8A16" alt="MIT License" />
</p>

<br/>

[![ApexCluster v2.0 Obsidian Nocturne Flagship Workbench](docs/images/apex-v2-dark-workbench.png)](https://johnson-durui.github.io/ApexCluster/)

**[▶ Launch v2.0 Live Interactive Demo (Zero Backend, No API Keys) →](https://johnson-durui.github.io/ApexCluster/)** &nbsp;|&nbsp; **[Try the Delivered RoomDesk App →](https://johnson-durui.github.io/ApexCluster/demo-project/)**

</div>

---

## Why ApexCluster v2.0?

Most AI coding tools remain trapped as **single-vendor chat sidebars** or **single-agent terminal wrappers**: complex architecture forces manual model-hopping, one missing API key halts everything, code reviews stay detached from agent prompts, and agents share no cross-lab memory or independent verification.

**ApexCluster v2.0** evolves into a **local-first, program-governed Multi-Lab Agent Command OS**:

- **Obsidian Nocturne (Dark, Default) + Command Deck Porcelain (Light) + 1-Click ZH/EN Toggle**: Calm monochrome shell frame, rounded hairline workspace card, `color-mix()` semantic surfaces, and WCAG ≥ 4.5:1 verified contrast across both themes.
- **5-Surface Split Workbench & Task Layout Presets**: Seamlessly switch the secondary workbench pane between **Observatory · Diff Review · Streaming Terminal · Live Preview · 6-Lab Arena & Shared Memory** with borderless pill tabs, 6 layout presets, and `Alt+A` full-bleed maximize.
- **Browser-Native Folder Picker + Git Worktree Isolation + 1-Click `orca.yaml` Migration**: Bind local repositories directly from `npm start` web mode, create/switch/remove isolated Git worktrees under `.apex-worktrees/`, and auto-detect `apex.yaml`, `orca.yaml`, `.cursorrules`, `AGENTS.md`, `CLAUDE.md`, and `devcontainer.json`.
- **6 Frontier Labs, Partial-Model Ready**: Natively orchestrates **Anthropic · OpenAI · Google · xAI · DeepSeek · Meta** (18 pinned models), supports out-of-the-box local **Claude Code / Codex CLI** subscriptions (with automatic `*_API_KEY` isolation) and BYOK API keys — starts cleanly even with a single available model.
- **Program-Owned Engineering Guardrails**: Weighted delegation (`4 → 3 → 2 → 1`), mandatory cross-vendor author/reviewer separation, structured `CONTRACT.json`, lossless context rotation, immutable `sha256` Docker sandboxes, and zero API key exposure.

---

## Visual Tour of v2.0

All screenshots below were captured live against the real ApexCluster v2.0 server and a real Git workspace:

| | |
|---|---|
| [![Split Diff Review & Inline Line-Range Notes](docs/images/apex-v2-diff-review.png)](docs/images/apex-v2-diff-review.png)<br>**Interactive Diff Review & Cross-Lab Critique**: Unified & Split diffs, workspace file explorer, clickable/Shift-selectable line ranges with inline `DiffCommentCard`, 1-click **Send Notes to Chat**, and **Dispatch Cross-Lab Critique** | [![Streaming Terminal & 6-Lab Shared Memory](docs/images/apex-v2-terminal-arena.png)](docs/images/apex-v2-terminal-arena.png)<br>**Streaming ANSI Terminal & 6-Lab Shared Memory**: Multi-tab terminal with **OSC 7501** live status detection and auto-detected `apex.yaml`/`orca.yaml` script chips, paired with cross-lab `SOUL.md` & `MEMORY.md` editing |
| [![Ctrl+K Unified Jump & Dispatch Palette](docs/images/apex-v2-command-palette.png)](docs/images/apex-v2-command-palette.png)<br>**Sub-50ms `Ctrl/⌘+K` Command & Dispatch Palette**: Search Session Vault (chats, messages, 14 skills), switch surfaces/layouts, or run `> route:`, `> fabel:`, `@grokbot`, and `@muse` straight from the keyboard | [![Porcelain Light Mode & 7-Tab Settings](docs/images/apex-v2-light-settings.png)](docs/images/apex-v2-light-settings.png)<br>**Porcelain Light Theme & 7-Tab Settings Workspace**: Clean left-nav settings for 6-Lab keys, routing & Fabel, workspaces/worktrees, one-click bots, built-in skills, media engines, and appearance/shortcuts |

<details>
<summary><strong>Watch the Interactive Online Demo Walkthrough (RoomDesk End-to-End Delivery)</strong></summary>

<br/>

[![Online demo: one requirement taken from architecture to delivery](docs/images/walkthrough.gif)](https://johnson-durui.github.io/ApexCluster/)

The live GitHub Pages demo runs this repository's real **React 19 ApexCluster v2.0 UI** on zero-backend interactive mocks (including stateful Git Worktrees, Unified/Split Diff annotations, ANSI/OSC 7501 Terminal, editable `SOUL.md`/`MEMORY.md`, Session Vault search, `Ctrl+K`, and the full RoomDesk multi-lab delivery walkthrough). Run it locally:

```sh
npm ci --prefix web && npm --prefix web run dev:demo   # http://localhost:5180
```

</details>

---

## Capability Comparison Matrix

| Capability | Single-Agent Terminal Shells (Orca-style Electron wrappers) | Single-Vendor IDE Agents | **ApexCluster v2.0** |
| :--- | :--- | :--- | :--- |
| **Multi-Lab Orchestration & Checks** | Separate isolated CLI tabs; manual coordination | Single vendor family grades its own work | **6 Frontier Labs natively coordinated** (Anthropic / OpenAI / Google / xAI / DeepSeek / Meta) with cross-family review & independent acceptance |
| **Routing & Visual DAG Planning** | Manual model / CLI selection per tab | Single linear chat loop | **Auto Scene Routing** (`claudedesign`, `astra6.2max + claude science`) + **Fabel Visual DAG** + live fibre topology Observatory |
| **Git Worktrees & Review Loop** | Worktrees, terminal & single-agent diff notes | Diff bound to one IDE without cross-lab critique | **Worktree Isolation + Unified/Split Diff + Line-Range Annotations → 1-Click Cross-Lab Critique** + 1-click `orca.yaml` / `.cursorrules` / `devcontainer.json` detection |
| **Terminal & Live Preview Loop** | Embedded terminal + OSC status hooks | Terminal & visual design iterations disconnected | **ANSI/OSC 7501 Streaming Terminal + Auto Loopback Port Discovery + Responsive Preview + "Design Note → Claude Design / Muse"** |
| **Shared Cross-Lab Memory** | Per-CLI isolated instruction files | Single-vendor proprietary memory | **Shared `SOUL.md` & `MEMORY.md` editable across all 6 Labs + GrokBot + Muse** + full-text **Session Vault** |
| **Footprint & Local-First Trust** | Heavy Electron desktop monolith tied to host shells | Cloud account & telemetry required | **Web-First + Portable Desktop parity** (loopback `127.0.0.1` only), local subscriptions + BYOK + immutable Docker sandboxes, zero cloud account lock-in |
| **Cost Guardrails & Multimodal** | No duplicate-turn guard or media engines | Direct per-token billing | **Small-Model Guard** (duplicate cancellation + trivial fast-path) + **GPT Image 2.6 & 4 Video Engines** + hard budget limits |

---

## The 5-Surface Multi-Lab Workbench

1. **Observatory**: Live fibre-optic topology showing lead task decomposition, seat dispatches/returns, decision pipeline stages (`Architecture → Gate A → Implementation → Acceptance → Gate B`), effort meters, and live context-window gauges.
2. **Diff Review**: Toggle **Changes** (Git status/diff) and **Files** (workspace file tree), switch **Unified** vs **Split** side-by-side diffs, click or `Shift+click` line numbers to open an inline `DiffCommentCard` (`Bug` / `Refactor` / `Security` / `Perf` / `Style`), and click **Send Notes to Chat** or **Dispatch Cross-Lab Critique**.
3. **Streaming Terminal**: Multi-tab workspace-scoped shells (all `*_API_KEY` env vars scrubbed), safe pure-React ANSI color rendering, **OSC 7501** live attention indicators (`working` / `needs-you` / `idle`), `↑/↓` history, and auto-detected `apex.yaml` / `orca.yaml` script chips.
4. **Live Localhost Preview**: Auto-discovers local listening ports via `GET /api/workspaces/ports` (Vite/Next/React dev servers, GrokBot `:18782`, Muse `:18783`, Document Worker `:18781`), switches **Desktop / Tablet (768px) / Mobile (390px)** viewports, and docks a **Design Note → Claude Design / `@Muse`** bar capturing URL, viewport, selector, and visual feedback directly into the composer.
5. **6-Lab Arena, Shared Memory & Session Vault**: Real-time 6-Lab telemetry KPIs and side-by-side seat output comparison, live Markdown edit/preview of cross-lab **`SOUL.md` & `MEMORY.md`** (`Ctrl+S`), and full-text **Session Vault** search across chats, messages, and 14 built-in skills.

Assistant answers also ship with a zero-`dangerouslySetInnerHTML` **Rich GFM + Lazy Mermaid Renderer** (aligned tables, task lists, GitHub callout alerts, syntax-tinted copyable code blocks, diff line coloring, and DOMParser-sanitized Mermaid SVGs).

---

## Best-Fit Multi-Lab Workflow & Engineering Guardrails

> **Standalone for Product Managers (Gate A)**: Start from a product idea and let the architecture cluster clarify edge cases, explore competing designs, cross-review across labs, and build a runnable `demo/` prototype — freezing `PRD.md`, `ARCHITECTURE.md`, `DEV_GUIDE.md`, and `CONTRACT.json` at **Gate A**. Confirm Gate A to enter isolated cross-vendor implementation and independent acceptance.

```mermaid
flowchart TD
    subgraph Arch["Architecture Layer · Product & Tech Blueprint (PM Sign-Off Ready)"]
        direction LR
        A1("1. Clarification<br/>Fable (W4)"):::archNode
        A2("2. Diverse Options<br/>Carbon (W2)"):::archNode
        A3("3. Cross-Review<br/>Astra ⇄ Opus (W3)"):::archNode
        A4("4. Demo + Contract<br/>Sol demo/ · CONTRACT"):::archNode
        GA{{"◆ Gate A Freeze"}}:::gateA
        A1 --> A2 & A3 --> A4 --> GA
    end

    subgraph Impl["Implementation Layer · Cross-Vendor Build & Immutable Sandbox"]
        direction LR
        I1("5. Co-Signed DAG<br/>Sol ⇄ Opus Plan"):::implNode
        I2("6. Parallel Build<br/>Sol Main + Opus Isolated"):::implNode
        I3("4×64 Worker Pools<br/>Grok · Hydrogen · DeepSeek"):::implNode
        I4("7-9. Review + Accept<br/>Docker · Sol · Astra"):::implNode
        GB{{"◆ Gate B Delivery<br/>Hashed TRACE"}}:::gateB
        I1 --> I2 & I3 --> I4 --> GB
    end

    Arch ==>|"confirm (Gate A)"| Impl

    classDef archNode fill:#171b26,stroke:#6366f1,stroke-width:1.4px,color:#f8fafc
    classDef implNode fill:#171b26,stroke:#10b981,stroke-width:1.4px,color:#f8fafc
    classDef gateA fill:#312e81,stroke:#818cf8,stroke-width:2px,color:#eef2ff
    classDef gateB fill:#064e3b,stroke:#34d399,stroke-width:2px,color:#ecfdf5
    style Arch fill:#0f172a,stroke:#6366f1,stroke-width:1.4px,color:#e2e8f0
    style Impl fill:#0b1f1a,stroke:#10b981,stroke-width:1.4px,color:#e2e8f0
```

### 5 Leadership Seats + 4 High-Concurrency Worker Pools (`4 → 3 → 2 → 1`)

| Seat / Pool | Weight | Default Flagship Model | Provider Family | Role & Enforced Boundary |
| :--- | :---: | :--- | :--- | :--- |
| **`claude` (Lead)** | `4` | `claude-fable-5-2` | Anthropic | Sole user interface, clarification, Fabel rapid DAG planning & delivery; delegates downward only |
| **`astra` (Secondary)** | `3` | `gpt-6.2-astra` | OpenAI | Feasibility review, risk correction, **cross-family independent acceptance** (`acceptance`, `exec`) |
| **`opus` (CrossRef)** | `3` | `claude-opus-5-5` | Anthropic | Architecture critique, DAG co-signing, **isolated candidate coding** (`writeIsolated`) & cross-review |
| **`carbon` (Ideator)** | `2` | `gemini-4-carbon` | Google | Diverse architectural options & blind-spot analysis without adjudication authority |
| **`sol` (Builder)** | `2` | `gpt-6.2-sol` | OpenAI | **Sole main-workspace writer & integrator** (`writeMain`, `integrate`, `exec`); builds `demo/` |
| **`grok` / `hydrogen` / `deepseek` / `mini`** | `1` | `grok-4.7` · `gemini-4-hydrogen` · `deepseek-v4-pro` · Adaptive | xAI / Google / DeepSeek / Adaptive | Up to `64`-way parallel bounded engineering, long-context & verification worker pools |

### Built-In Intelligence & Productivity Ecosystem

- **Auto Scene Routing**: Visual/UI/PPT/landing-page prompts auto-route to **`claudedesign`**; academic manuscripts, literature reviews, peer review, LaTeX, and statistical tasks auto-route to **`astra6.2max` + `claude science`**.
- **Per-Task Custom Teams (Partial-Model Ready)**: Start with 1, 2, or any subset of available models — designate **any verified API model or qualified local CLI seat as Lead Agent**, pick `0–16` collaborators (`collaborator` / `writer` / `reviewer`), and enforce frozen session authority (`FrozenChatTeam`) with zero silent downgrade.
- **One-Click `GrokBot` & `Muse` Bridges**: Hardened loopback services (`services/grokbot` on `:18782`, `services/muse` on `:18783`) supporting Docker Compose with automatic zero-dependency local Node fallback; chat directly via `@GrokBot` / `@Muse`.
- **Small-Model Guard**: Lightweight guard (`gpt-6-luna` default) cancels duplicate/similar turns & subtasks with one-click bypass and fast-paths simple greetings/quick-QA without waking heavy clusters.
- **14 Built-In Open-Source Skills (`agentskills.io`)**: Native `document-delivery` & `source-research` plus 12 license-verified MIT/Apache-2.0 skills covering UI/UX, slides, visual design, scientific writing, literature review, peer review, LaTeX, statistics, planning & debugging — see [`src/chat/skills/catalog.json`](src/chat/skills/catalog.json).
- **Multimodal Media Engines**: Built-in **GPT Image 2.6** generation plus **4 Video Engines** managed cleanly inside Settings (`#env-media`).

---

## 30-Second Quick Start

Prerequisites: **Node.js >= 22.12**, **Git** (plus **Docker** for sandboxed two-layer pipelines).

### 1. Launch ApexCluster v2.0 Command OS

```sh
git clone https://github.com/Johnson-Durui/ApexCluster.git && cd ApexCluster
npm ci && npm ci --prefix web
npm run build:web && npm start
```

Open **<http://127.0.0.1:5170>** (bound strictly to loopback `127.0.0.1`; raw API keys are never sent to the browser):

1. Click **Quick Setup / Import `orca.yaml`** on the welcome screen to inspect live 6-Lab readiness and switch Dark/Light theme or ZH/EN language.
2. Click **Bind Folder / Worktree** to browse local drives directly in the browser, authorize any repository, or spin up an isolated **Git Worktree** in one click.
3. Press **`Ctrl+K` / `⌘+K`** anytime to search Session Vault, jump surfaces/layouts, or dispatch `> fabel:` / `> route:` prompts.

### 2. Local Subscriptions (No API Keys) or Partial BYOK Keys

```sh
# Option A: Reuse local Claude Code / Codex CLI logins (all *_API_KEY env vars scrubbed automatically)
npm run probe                         # Zero-inference check; open http://127.0.0.1:5170/#/new

# Option B: BYOK API — copy .env.example to .env with only the keys you own, then verify zero-inference
npm run models:verify -- --provider openai --provider anthropic

# Optional: One-click deploy GrokBot & Muse loopback services
./scripts/deploy-bots.sh all deploy   # macOS/Linux (Windows PowerShell: ./scripts/deploy-bots.ps1 all deploy)
```

### 3. Declarative Workspace Config (`apex.yaml` / `orca.yaml` Compatible)

Drop an `apex.yaml` in your repo root (or keep your existing `orca.yaml`, `.cursorrules`, `AGENTS.md`, or `devcontainer.json`) to populate Terminal quick-run chips and automatic Worktree file copies:

```yaml
version: 2
defaultSurface: observatory
scripts:
  dev: "npm run dev"
  test: "npm test"
sharedDirectories:
  - node_modules
include:
  - config/chat.config.json
defaultTabs:
  - observatory
  - diff
  - terminal
  - preview
  - arena
```

### 4. Zero-Cost Offline Docker Demo / Headless Engineering Pipeline

```sh
# First check: scripted providers (0 live model calls) + real local Docker sandbox
docker build -t dmw-sandbox:local docker/sandbox && npm run demo:offline

# Live API pipeline (single-provider through Gate A, or full flagship end-to-end delivery)
mkdir product
npm run pipeline -- --preset single-provider --requirement tests/fixtures/pipeline/todo-cli/requirement.md --workspace ./product
npm run pipeline -- --preset flagship        --requirement tests/fixtures/pipeline/todo-cli/requirement.md --workspace ./product
```

<details>
<summary><strong>CLI Flags &amp; NDJSON Exit Codes</strong></summary>

| Flag | Description |
| :--- | :--- |
| `--requirement <file>` | Required UTF-8 requirement file |
| `--workspace <directory>` | Required target product directory |
| `--preset <name>` | Roster preset, defaulting to `flagship` (or `single-provider` / custom roster) |
| `--auto` | Auto-confirm clarification and Gates A/B; otherwise interactive `confirm` / `revise` / `cancel` |

Exit codes (streaming NDJSON): `0` completed · `2` invalid args/paths · `3` cancelled or gate input required · `4` runtime failure/stall · `5` missing config, model proof, or sandbox.

</details>

---

## Repository Layout, Verification & ⭐ Star History

```text
├── apex.yaml        # v2.0 declarative workspace & worktree config (compatible with orca.yaml / .cursorrules / devcontainer)
├── src/
│   ├── providers/   # Anthropic Messages, OpenAI Responses/Chat (incl. Meta Muse), Google GenAI & ScriptedProvider
│   ├── chat/        # Durable runtime, v2-routes (worktree / git-diff / local-picker / ports / terminal / memory / vault),
│   │                # scene router, Fabel orchestrator, small-model guard, bot deployer & 14 built-in open skills
│   ├── pipeline/    # Architecture cluster, Gates A/B, contracts, milestone DAG, cross-review, acceptance & TRACE
│   ├── exec/        # Immutable Docker sandbox, WSL bwrap, Windows MXC & structured argv receipts
│   └── server/      # Loopback-only authenticated API (token + Host/Origin checks) & live SSE event stream
├── web/             # React 19 + TypeScript + Vite dual-theme bilingual Command OS (5 surfaces / Cmd+K / Quick Setup / 7-tab Settings / demo)
├── services/        # Hardened local services: document-worker (18781), grokbot (18782) & muse (18783)
├── config/          # 18-model pinned registry, design/science/fabel/flagship/single-provider presets & templates
├── docker/sandbox/  # Offline non-root execution container (plus compose.yaml & compose.bots.yaml)
├── scripts/         # Offline verification, prepublish scan, portable desktop builder & bot deploy CLIs
├── tests/           # Deterministic offline backend & frontend test suites
└── docs/            # Configuration, extending, security docs & v2.0 screenshots
```

```sh
npm run check                                           # Backend TypeScript typecheck + full test suite
npm --prefix web run typecheck && npm --prefix web test # Frontend TypeScript typecheck + full Vitest suite
npm run build:web && npm run prepublish:scan            # Production bundle + secret/path/identifier leak scan
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/star-surge-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/star-surge.svg" />
    <img src="docs/images/star-surge.svg" alt="ApexCluster star history: 0 to 184 stars in 5 days after the first star" width="760" />
  </picture><br/>
  <sub>0 → 184 stars in 5 days after the first star, peaking at +28 in a single hour · <a href="https://star-history.com/#Johnson-Durui/ApexCluster&Date">Live chart →</a></sub>
</p>

---

## Documentation & License

- [ARCHITECTURE.md](ARCHITECTURE.md) — v2.0 Multi-Lab Command OS architecture, 5 surfaces, Worktrees/OSC 7501 & trust boundaries
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md) — 18-model registry, per-task custom teams, budgets, Docker digest pinning & local CLI mode
- [docs/EXTENDING.md](docs/EXTENDING.md) — Adding models, providers, seats, tools & execution backends
- [SECURITY.md](SECURITY.md) — Security model, operator responsibilities, SSRF guardrails & dependency audits
- [CHANGELOG.md](CHANGELOG.md) — Release history · [中文文档](README.md)

Released under the [MIT](LICENSE) License.
