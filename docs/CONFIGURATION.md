# Configuration

The API runtime reads `config/chat.config.json` when present. Start from `config/chat.config.example.json`, then replace local values. Configuration stores environment-variable names and policy, never API-key values.

## API keys

Copy `.env.example` to `.env` or export the variables in the process environment. A pipeline run needs the keys for the providers it uses.

| Provider | Variable |
| --- | --- |
| Anthropic | `ANTHROPIC_API_KEY` |
| OpenAI | `OPENAI_API_KEY` |
| Google | `GEMINI_API_KEY` |
| xAI | `XAI_API_KEY` |
| DeepSeek | `DEEPSEEK_API_KEY` |
| Meta (Muse Model API) | `META_MODEL_API_KEY` |

Optional feature override variables are also documented as empty entries in `.env.example`:
- Scene routing: `CLAUDEDESIGN_MODEL`, `CLAUDEDESIGN_BASE_URL`, `CLAUDE_SCIENCE_MODEL`, `CLAUDE_SCIENCE_BASE_URL`
- Team plan: `FABEL_ORCHESTRATOR_MODEL`, `FABEL_ORCHESTRATOR_EFFORT`
- One-click bots: `GROKBOT_PORT`, `GROKBOT_UPSTREAM_URL`, `GROKBOT_MODEL`, `MUSE_PORT`, `MUSE_UPSTREAM_URL`, `MUSE_MODEL`; for a bot on another address than this computer `GROKBOT_HOST`, `MUSE_HOST` and `BOT_ALLOW_REMOTE` ([below](#3-grokbot-and-muse-one-click-deployment--direct-chat-bots))
- Small model for the first message (off by default): `SMALL_MODEL_GUARD_ENABLED`, `SMALL_MODEL_GUARD_MODEL`
- Multimodal image/video (optional): `FFMPEG_PATH`, `SEEDANCE_MCP_TOKEN`, `FLOW_BRIDGE_API_KEY`

`.env` is local and must never be committed. API mode loads it at startup. Secret values are not returned by the capabilities API; the UI sees only the variable name and whether it is present.

## Git

Everything that reads a repository (the diff view, workspaces, receipts) needs Git 2.31 or newer, and the fleet needs 2.40; an older one is refused with a message. From that version on, Git can be told for every call which programs from a repository's own settings it must not start.

## One workbench per data folder

`dataDir` in `config/workbench.config.json` (default `./data`) belongs to one running workbench. A second one on the same folder names the address of the first and stops. To run two side by side, give each its own `dataDir` and `port`.

## Model registry and proof

`config/models.registry.json` is the source of exact model IDs, provider families, wire protocols, context limits, output limits, supported effort values, key-variable names, and pricing metadata. Aliases and silent fallback are rejected.

Run a schema-only offline check with:

```sh
npm run models:verify -- --offline
```

To verify listings for the entire registry, set a key for every registered provider and run the following command.

```sh
npm run models:verify
```

For a subset, supply `--provider` for each provider whose listings you want to verify. This example requires the OpenAI and Anthropic keys. Both commands use listing requests and send zero inference requests.

```sh
npm run models:verify -- --provider openai --provider anthropic
```

The proof is stored under the configured `dataRoot`. A model is unavailable when its key is missing, its listing cannot be proved, its SDK version differs from the recorded proof, or its configured effort is unsupported. Listing proof does not send a prompt and is distinct from the opt-in live smoke test.

The shipped rosters use `gpt-6.2-astra` and `gpt-6.2-sol` for new chats. Refresh the OpenAI listing proof for API mode after upgrading. Existing API chats keep their frozen model bindings, and the registry retains the specifications they reference.

## Rosters and presets

`config/roster.json` and `config/presets/roster.flagship.json` define named seats, phase-specific model/effort/delegation bindings, capabilities, pools, and provider families. `config/presets/roster.single-provider.json` is architecture-only when all implementation authors and reviewers resolve to one family. Additional specialized presets ship under `config/presets/`: `roster.design.json` (Claude Design workflow), `roster.science.json` (Astra 6.2 Max + Claude Science cross-family academic workflow), and `roster.fabel-rapid.json` (Fabel rapid orchestration workflow).

`rosterFile` may point to another validated roster. A roster must use exact registry IDs. Permission belongs to the seat and phase, not to a model name.

The bundled `single-provider` preset uses OpenAI models. For the bundled flagship roster, set the five variables listed above and run `npm run models:verify`. With a custom roster, verify the providers it uses in one command by repeating `--provider`. Review the result for the exact model IDs selected by your roster. If a model is unavailable to your account, update the registry and roster to verified specifications and supported effort values before starting a new chat.

Set a positive integer `delegationWeight` on every seat and worker pool to enable weighted delegation. An agent may submit work only to an eligible target with strictly lower weight. Named seats also require `can.delegateSeats` permission, and pools must be available in the current layer. A cluster submission requires permission for every seat in that mode. The runtime preserves phase, task mode, and workspace checks.

The flagship roster starts with Fable 5.2 at 4, Astra 6.2 and Opus at 3, Carbon and Sol at 2, and worker pools at 1. Weights belong to roster seats and pools, so two seats can use the same model with different authority. Chats keep their frozen roster. Rosters without weights follow their original delegation policy.

Advanced operators can also add custom or local loopback (`http://127.0.0.1`, `localhost`, `[::1]`) OpenAI-compatible endpoints (`openai-chat` or `openai-responses`) via `config/models.registry.local.json`. Custom entries still require a named `apiKeyEnv` variable, streaming usage reporting, and a passing `models:verify` listing check (no silent aliases or fallback).

## Per-task custom teams and Lead Agent dispatch

You do not need all five providers configured to run multi-agent tasks. Startup never blocks on missing models or keys, and Command Deck allows composing a **per-task custom team** — including designating **any available model or qualified local CLI seat as the Lead Agent (`主 Agent`)** with explicit dispatch authority — either in the composer popover (`任务协作团队` / `自定义协作团队`) or via HTTP API.

### Discovery: `GET /api/chat-capabilities`

- `teamConfiguration` returns the active `driverMode` (`"api"` or `"cli"`), `supported`, `defaultRoster`, and the full `options[]` catalog (`id`, `label`, `provider`, `family`, `authLabel`, `defaultEffort`, `efforts`, `available`, `reason`, `model`, `contextWindow`). Unavailable models remain visible with their exact `reason` and are never silently substituted.
- `teamConfiguration.defaultRoster` is the team that works on this computer. In API mode without a `rosterFile`, a seat whose model cannot be used here gets the usable model closest to it in price, and `defaultRoster.changes[]` (`{ seatId, from, to }`) names every replacement before the first message is sent. One verified provider is therefore enough to start. A roster file that you set yourself is used exactly as it is written.
- `apiConfiguration.presets[]` preserves `available` (full end-to-end pipeline readiness) and adds `scope` (`"full"` or `"architecture_only"`) plus `architectureAvailable`. When you only have one API provider family (such as OpenAI with `single-provider`), the UI allows selecting that preset when `architectureAvailable` is `true` and displays a clear Gate-A scope notice (`仅架构阶段 · 至关卡 A`).

### Creation: `POST /api/chats` (`team` payload)

Pass an optional `team` object when creating a normal chat (`team` and `pipeline` are mutually exclusive; sending both returns `400`). Omitting `team` uses the default team.

```json
{
  "title": "API service refactor",
  "workspaceId": "w-my-project",
  "team": {
    "leadModel": "gpt-6.2-astra",
    "leadEffort": "max",
    "delegation": "proactive",
    "allowLeadWrite": false,
    "requireAcceptanceReview": true,
    "members": [
      { "model": "gpt-6.2-sol", "role": "writer", "effort": "max" },
      { "model": "claude-opus-5-5", "role": "reviewer", "effort": "max" }
    ]
  }
}
```

- `leadModel`: exact registered model ID in API mode, or one of `claude`, `astra`, `sol`, `grok` in local CLI mode (no longer locked to `claude`). Optional `leadLabel` (<= 60 chars) and `leadEffort` (in API mode; CLI mode pins the qualified effort).
- `delegation`: Lead dispatch authority — `"proactive"` (autonomously decompose and dispatch authorized members), `"explicit"` (dispatch only when asked or needed), or `"none"` (Lead works solo; dispatch disabled).
- `members`: `0..16` authorized collaborators (each a model/CLI ID string or `{ model, label?, effort?, role? }`):
  - `"collaborator"` (default, weight `2`): read-only analysis, options, and synthesis.
  - `"writer"` (weight `2`): code implementation and command execution (`exec`). The first `writer` owns main-workspace write & integration when `allowLeadWrite` is `false`; additional writers operate in isolated copies (`writeIsolated`).
  - `"reviewer"` (weight `3`): independent read-only snapshot review, test execution, and acceptance (`acceptance`, `exec`).
  - In local CLI mode, the Lead cannot be listed as its own collaborator and each CLI role can appear at most once.
- `allowLeadWrite` (default `false`): grants the Lead main-workspace write, integration, and `exec` authority (recommended for single-model execution or direct lead coding).
- `requireAcceptanceReview` (optional): defaults to `true` when `delegation !== "none"` and at least one `"reviewer"` member is selected, otherwise `false`. Setting `true` without a `"reviewer"` or under `delegation: "none"` fails closed with HTTP `400`. It makes the workbench ask the Lead to hand larger work to a reviewer before it ends the turn. It does not decide how the result is marked: see [How a turn ends](#how-a-turn-ends).
- **Fail-closed & frozen per chat**: Unknown IDs or unsupported efforts return `400`; any unavailable Lead or member returns `503` with the exact reason (zero silent downgrade). Valid teams are synthesized and frozen onto the chat record (`apiRoster` in API mode, `cliRoster` in CLI mode, plus `team: FrozenChatTeam`). During execution, a frozen custom team binds `agent_submit` (and CLI `grok_submit` when authorized) strictly to its frozen authorized members and fails closed with HTTP `503` if a frozen member goes offline mid-session — never silently dropping it (by contrast, default non-pipeline chats automatically prune offline seats/pools from `agent_submit`, `worker_submit`, and `fanout_submit`). `delegationWeight`, `can.delegateSeats`, and `WorkspaceGateway` boundaries are enforced in code throughout.

### Choosing again: `POST /api/chats/:id/setup`

A chat starts with its first accepted message. If that message was refused, for example because a key is missing, send the same body as for `POST /api/chats` to `/api/chats/:id/setup` to choose project, team and pipeline again. After an accepted message the answer is `409`.

### How a turn ends

A finished turn says who checked its result. The value is decided from recorded checks, never from what a model claims, and stands as `acceptance` on the root task of the turn and in `GET /api/chats`:

| `acceptance.state` | In the page | Meaning |
| --- | --- | --- |
| `accepted` | Checked · name | Somebody other than the author checked the present state. If the project was changed, tests were run on it and passed. |
| `reviewed` | Reviewed · name | Somebody else looked at it, but something is missing, such as a test run. `reason` says what. |
| `unchecked` | Not checked | Nobody else checked the present state. `reason` says why. |

A turn without a product, such as an answer to a question, has no `acceptance`.

## Scene teams, team plans, bots, the small model, and built-in skills

All five are stored in the extension/service settings file (`GET /api/chat-settings` / `PUT /api/chat-settings`, persisted under `<dataRoot>/config/chat-services.json`) and configurable directly in Command Deck Settings (`#env-routing`, `#env-bots`, `#env-skills`). None of these features require or invoke local Claude CLI authentication.

### 1. Auto scene routing (`sceneRouting`)

Automatically classifies prompts into **art/design** (`ppt`, `web`, `software`, `visual`) or **academic/scientific** (`paper`, `literature`, `review`, `stats`, `latex`) scenes and binds specialized prompts, recommended built-in skills, and team routing:

```json
{
  "sceneRouting": {
    "enabled": true,
    "claudeDesignModel": "claude-opus-5-5",
    "astraScienceModel": "gpt-6.2-astra",
    "astraScienceEffort": "max",
    "claudeScienceModel": "claude-opus-5-5"
  }
}
```

- Optional SSRF-checked URL overrides: `claudeDesignBaseUrl` (`CLAUDEDESIGN_BASE_URL`) and `claudeScienceBaseUrl` (`CLAUDE_SCIENCE_BASE_URL`) accept public `https://` or loopback `http://127.0.0.1|localhost|[::1]` without embedded credentials, query strings, or fragments.
- Model env overrides: `CLAUDEDESIGN_MODEL` and `CLAUDE_SCIENCE_MODEL`.
- Preview live routing without creating a chat via `POST /api/chat-route/preview` (`{ prompt, chatId?, hasAttachments?, explicitTeamOrBot? }`), or enable automatic routing on `POST /api/chats` / `POST /api/chats/:id/messages` with `autoSceneRoute: true` and optional `autoScenePrompt`.
- The team of a scene is used when all of its models can be reached. Otherwise the default team does the work with the instructions of the scene, and `teamNote` in the preview and in `sceneProfile` says which models were missing.

### 2. Team plan before sending (`fabelOrchestrator`)

One model, by default `claude-fable-5-2` at `low` effort (`fabel` and `fable` are accepted as aliases), writes who does what in which steps and which skills help. You read the plan, and the team starts with it:

```json
{
  "fabelOrchestrator": {
    "enabled": true,
    "model": "claude-fable-5-2",
    "effort": "low",
    "maxOutputTokens": 2048,
    "timeoutMs": 30000,
    "fallbackToHeuristic": false
  }
}
```

- Env overrides: `FABEL_ORCHESTRATOR_MODEL`, `FABEL_ORCHESTRATOR_EFFORT`.
- Preview or create an orchestrated chat directly via `POST /api/fabel/orchestrate` (`{ prompt, chatId?, model?, effort?, offline?, createChat?, title?, workspaceId? }`), or pass `fabelOrchestrate: true` / `fabelPlan` to `POST /api/chats`.

### 3. GrokBot and Muse one-click deployment & direct chat (`bots`)

Manages hardened loopback-only bridge services for `grokbot` (default `127.0.0.1:18782`, model `grok-4.7`, official upstream `https://api.x.ai/v1`, key `XAI_API_KEY`) and `muse` (default `127.0.0.1:18783`, model `muse-spark-1.3`, official upstream `https://api.meta.ai/v1`, key `META_MODEL_API_KEY` / fallback `MODEL_API_KEY`):

```json
{
  "bots": {
    "grokbot": {
      "id": "grokbot",
      "enabled": true,
      "mode": "auto",
      "port": 18782,
      "model": "grok-4.7",
      "upstreamBaseUrl": "https://api.x.ai/v1",
      "apiKeyEnv": "XAI_API_KEY"
    },
    "muse": {
      "id": "muse",
      "enabled": true,
      "mode": "auto",
      "port": 18783,
      "model": "muse-spark-1.3",
      "upstreamBaseUrl": "https://api.meta.ai/v1",
      "apiKeyEnv": "META_MODEL_API_KEY"
    }
  }
}
```

- `mode`: `"auto"` (uses Docker Compose via `compose.bots.yaml` when available, otherwise falls back to a zero-dependency local Node loopback process), `"docker"`, or `"local"`.
- One-click CLI helpers:
  - Windows PowerShell: `./scripts/deploy-bots.ps1 <grokbot|muse|all> <deploy|start|stop|status> [-Mode auto|docker|local]`
  - Bash: `./scripts/deploy-bots.sh <grokbot|muse|all> <deploy|start|stop|status> [--mode auto|docker|local]`
  - Docker Compose directly: `docker compose -f compose.bots.yaml --profile <grokbot|muse|all> up -d`
- HTTP endpoints: `GET /api/bots`, `POST /api/bots/:botId/deploy`, `POST /api/bots/:botId/stop`, `POST /api/bots/:botId/chat`.
- Direct chat in any conversation: pass `directBot: "grokbot" | "muse"` (with optional `autoDeployIfStopped: true`) to `POST /api/chats/:id/messages`, or simply prefix the prompt with `@grokbot` / `@muse` in the Command Deck composer.
- `stop` ends only a bot that runs from this folder. If another program answers on that port afterwards, the script says so and leaves it running.
- Address: a bot listens on `127.0.0.1` and refuses any other address (`GROKBOT_HOST`, `MUSE_HOST`), because everybody who can reach it could spend with your key. `BOT_ALLOW_REMOTE=1` lifts that. The container images set it, since a container has to listen on all of its own addresses; Compose publishes the port on `127.0.0.1` only. Set it yourself only behind something that asks for a login; the bridge does not.
- Security: custom `upstreamBaseUrl` values are SSRF-validated (public HTTPS or loopback HTTP only); ApexCluster never scrapes browser cookies.

### 4. Small model for the first message (`smallModelGuard`)

Off by default: every message goes to the Lead. When it is on, two things change, and both cost extra calls of the small model:

- The first message of a new chat, if it is short, is shown to the small model. A greeting or a question that needs one sentence is answered directly and no team starts. Attachments, a chosen team, and work such as code, design or research always go to the Lead.
- A delegated subtask is compared with the subtasks of the same turn that are still running, and is not started a second time. Checks by a reviewer are exempt, and a finished subtask never stops a new one.

Your own messages are never cancelled, also when you ask the same thing twice.

```json
{
  "smallModelGuard": {
    "enabled": false,
    "model": "gpt-6-luna",
    "dedupEnabled": true,
    "dedupThreshold": 0.82,
    "dedupWindowMs": 600000,
    "dedupCheckSubtasks": true,
    "trivialFastPathEnabled": true,
    "maxTrivialChars": 120,
    "useLlmWhenAvailable": true,
    "heuristicFallback": true
  }
}
```

- Recommended small models in `config/models.registry.json`: `gpt-6-luna` (default), `claude-haiku-5-5`, `deepseek-flash`, `muse-ember-1.0`.
- Env overrides: `SMALL_MODEL_GUARD_ENABLED`, `SMALL_MODEL_GUARD_MODEL`.
- `trivialFastPathEnabled` and `maxTrivialChars` belong to the first message. `dedupEnabled` and `dedupCheckSubtasks` must both be `true` for the comparison of subtasks, which `dedupThreshold` and `dedupWindowMs` adjust. Without a usable small model, rules decide instead (`heuristicFallback`).
- Pass `bypassSmallModelGuard: true` with a message to send it to the Lead in any case.

### 5. Built-in open-source GitHub skills (`builtinSkills`)

Mounts 14 validated `SKILL.md` skills from `src/chat/skills/` (cataloged in `src/chat/skills/catalog.json`, attributed in `src/chat/skills/ATTRIBUTION.md`) into `ExtensionHost` with progressive disclosure (`skill_list`, `skill_read`, `skill_evaluate`):

```json
{
  "builtinSkills": {
    "enabled": true,
    "disabledIds": []
  }
}
```

- HTTP endpoints: `GET /api/skills/catalog` (returns metadata and SHA-256 hashes without exposing host filesystem paths) and `GET /api/skills/catalog/:id` (returns full `SKILL.md` body).
- Toggle individual skills in Command Deck under **Settings → Built-in Skills (`#env-skills`)** (persisted via `PUT /api/chat-settings`). Any explicitly configured custom skill in `skills[]` with the same `id` takes precedence over the built-in entry.

### 6. Multimodal image (GPT Image 2.6) & video generation (`media.gptImage`, `media.video`)

Stored under `media` in `GET / PUT /api/chat-settings` (configured in Command Deck under **Settings → Multimodal (`#env-media`)** and **Video Generation (`#env-video`)**):

- **GPT Image 2.6 (`media.gptImage`)**: Supports `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare`, or custom `gpt-image-2.6*` model IDs with three local-first modes:
  - `local-http` (default, loopback OpenAI-compatible `/v1/images/generations` & `/v1/images/edits`; no `allowPaidCalls` gate required on loopback).
  - `local-cli` (structured `argv` with `shell: false`, no paid API calls).
  - `openai-api` (explicit opt-in `allowPaidCalls: true` + `OPENAI_API_KEY`).
  - Strict routing priority for `image_generate` with zero silent fallback: `media.gptImage.enabled` → `media.codex.enabled` → `media.image.enabled`. Image validation uses Docker `document-worker` when running and falls back to fail-closed local PNG/JPEG/WebP inspection when offline.
- **Video generation (`media.video`)**: Exposes `video_generate` (available in general, `presentation`, and `video` profiles) with four selectable engines and zero cross-engine fallback:
  - `builtin-ffmpeg`: built-in local FFmpeg synthesizer (probes `builtin.ffmpegPath`, `FFMPEG_PATH`, `PATH`, and local media-tool paths; supports storyboard/image-to-video with Ken Burns/xfade/optional audio or prompt-only procedural motion MP4).
  - `minimax`: local MiniMax-H3 ComfyUI (`http://127.0.0.1:8188`) with optional `autoStart` and workbench-managed start/stop (`POST /api/media/video/minimax/{start,stop}`, clean disposal on shutdown).
  - `seedance`: local unified adapter supporting Streamable HTTP MCP (`mcp-http`, e.g., `http://127.0.0.1:19876/mcp` with optional `SEEDANCE_MCP_TOKEN` or local token file), `local-http`, and `local-cli` (`shell: false`).
  - `flow`: configurable local bridge supporting `local-http` (optional `FLOW_BRIDGE_API_KEY`; non-loopback `https://` requires `allowPaidCalls: true`) and `local-cli` (`shell: false`).
- **Video management & preview**:
  - Live probe across all four video providers: `GET /api/media/video/status`.
  - Managed MiniMax-H3 lifecycle: `POST /api/media/video/minimax/start`, `POST /api/media/video/minimax/stop`.
  - Generated `video/mp4` and `video/webm` attachments support up to 100 MiB (keeping uploads and non-video files at 20 MiB) and inline sandboxed playback with HTTP `Range` / `206 Partial Content` at `GET /api/chats/:id/attachments/:fileId?preview=1`.

## Gates, quality, scheduling, and budget

- `gates.clarify`, `gates.architecture`, and `gates.delivery`: `user` or `auto`.
- `quality.crossReview`: require cross-review.
- `quality.maxReworkRounds`: `1` through `10`; the default is `2` reworks after the initial attempt.
- `quality.clusterCrossRounds`: `1` or `2`.
- `scheduler.seatConcurrency`: concurrent named-seat requests.
- `scheduler.fanoutMaxItemsPerCall`, `workerMaxItemsPerCall`, `parentOutstanding`, and `queued`: positive limits or `null`.
- `budget.maxUsd`: positive run cap or `null`.
- `budget.maxTokens`: positive token cap or `null`.
- `recovery.autoResume`: whether eligible safe windows resume after restart.

Before each request, the runtime reserves against the most conservative configured price category. Actual normalized usage replaces the reservation after a response.

## Context windows

`context.seats` and `context.pools` configure `softTokens`, `hardTokens`, initial/output limits, tool actions, and elapsed minutes. `context.overrides` may specialize a model. `hardRatio` is an additional physical-window safety ratio.

The registry supplies physical limits and verification supplies current proof. Missing hard-limit facts make a model unavailable; the runtime does not guess.

## Docker execution

Build the local image, then resolve its immutable ID:

```sh
docker build -t dmw-sandbox:local docker/sandbox
docker image inspect --format '{{.Id}}' dmw-sandbox:local
```

Put the returned `sha256:` ID in `exec.docker.image`. Tags are accepted by the offline demo as a convenience, but production configuration requires an immutable local ID. The runtime never pulls or silently substitutes it.

Merge this `exec` entry into the copied `config/chat.config.json` and replace the sample image value with the ID printed by Docker.

```json
{
  "exec": {
    "backend": "docker",
    "installNetwork": false,
    "docker": { "image": "sha256:<image-id>" }
  }
}
```

`exec.backend` defaults to `docker`. `exec.installNetwork` controls the separate package-install path; ordinary commands remain offline. Docker settings can limit memory, CPUs, PIDs, user, allowed environment-variable names, installation commands, and the named package-cache volume. The cache is mounted only where policy allows it.

Browser acceptance uses the separate immutable `exec.browserImage`. If no browser image is configured, UI acceptance stays explicitly unverified; it is never converted into a command-line pass.

The `wsl-bwrap` and `windows-mxc` backends require a current local capability proof. `local-unsafe` is an explicit compatibility option and does not qualify as isolated independent evidence.

## Local CLI mode

ApexCluster separates **local-subscription CLI execution** from **BYOK API key execution** with explicit boundaries and zero silent fallback between modes:

| Surface / Subsystem | Auth Mode | Supported Providers / Agents | Out-of-the-Box w/ Local Subscription? | Notes & Guardrails |
| --- | --- | --- | --- | --- |
| **Dual-Model Reviews** (`/api/runs`, `npm run probe`, Web UI `New Review`) | Local Subscription CLI | **Claude Code** (Claude Pro/Max), **Codex CLI** (ChatGPT Plus/Pro); optional **Cursor Agent CLI** (Grok) | **Yes** (Claude Code + Codex CLI; zero API keys) | Actively strips `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `CURSOR_API_KEY`, and all `*_API_KEY` env vars before spawning CLIs. Cursor CLI requires H7 capability records. |
| **Command Deck Chat CLI Mode** (`driverMode: "cli"`) | Local Subscription CLI | `claude` (Claude Code), `astra` / `sol` (Codex CLI `app-server`), `grok` (Cursor Agent CLI) | **Proof-gated** (fail-closed) | Supports per-task custom teams & designating **any qualified CLI seat** (`claude`, `astra`, `sol`, `grok`) as Lead (`cliRoster`). Requires `capabilities/models.json` proofs + Windows Job supervisor (`windows-job-supervisor.exe` on Windows desktop/portable builds); Cursor chat requires WSL2 `bwrap` isolation. |
| **Command Deck Chat API Mode** (`driverMode: "api"`, default) | BYOK API Keys | Anthropic, OpenAI, Google Gemini, xAI, DeepSeek + custom/local OpenAI-compatible endpoints | No (API keys via `.env`) | Supports partial providers (`models:verify -- --provider <p>`) and per-task custom teams (`POST /api/chats` `team`). |
| **v1 Two-Layer Pipeline** (`npm run pipeline` & Web UI `Pipeline`) | BYOK API Keys only | Same 5 API providers (`single-provider` for Gate A; multi-family for full delivery) | No (requires API mode) | Always runs in API mode; Gemini and DeepSeek are API-key only. No hybrid CLI+API mixing inside a single chat. |

### Dual-Model Reviews (Out-of-the-Box Local Subscriptions)

The web UI's [New Review](http://127.0.0.1:5170/#/new) page and `/api/runs` use authenticated local CLIs through the review workflow, independently of the chat driver setting.

1. Install and sign in to **Claude Code** (`claude` login, Claude Pro/Max) and **Codex CLI** (`codex login`, ChatGPT Plus/Pro) under the same local user that starts the workbench. The review workflow uses Claude Code for Claude and Codex CLI for Astra and Sol. Cursor Agent CLI (Grok) is optional and requires separate H7 capability checks.
2. Run `npm run probe` from the repository root. It checks binary discovery, versions, `claude auth status` (`claude.ai` / `oauth_token`), and `codex login status` without sending a model prompt, and explicitly warns if an API-key billing path is detected. Before launching CLI child processes, adapters also strip `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `CURSOR_API_KEY`, custom base URLs, and all `*_API_KEY` variables to prevent accidental paid API billing. To override binary paths or model IDs, copy `config/workbench.config.example.json` to `config/workbench.config.json`.
3. Run `npm ci --prefix web`, `npm run build:web`, and `npm start`. On New Review, confirm the subscription-quota prompt before launching a real review.

### CLI-Backed Chats (`driverMode: "cli"`)

For CLI-backed **new chats** (including custom per-task teams with any qualified CLI role as Lead via `cliRoster`), set `"driverMode": "cli"` in `config/chat.config.json` and supply a local capability proof for each seat you intend to use. `capabilitiesFile` defaults to `<dataRoot>/capabilities/models.json`. Proofs bind the CLI binary, model, effort, and isolation policy. Claude, Astra, and Sol require Windows Job isolation (`windows-job-supervisor.exe`) and a matching supervisor manifest, and Cursor/Grok chat requires WSL2 `bwrap` isolation and verified tool-exclusion records. An absent or stale proof keeps that seat disabled rather than falling back. `npm run probe` does not generate isolation proofs.

## The fleet

The fleet works without a settings file. To change something, copy `config/fleet.config.example.json` to `config/fleet.config.json` and keep only what you need. The file is read at the start. Unknown fields and wrong values are not accepted: the fleet then stays off and its page says why, and the rest of the workbench works as before.

| Field | Meaning | Default |
| --- | --- | --- |
| `workRoot` | Where the working copies of the agents and the clean copies for checks go. Relative to the program's folder; `~` is your home folder. On Windows a short path helps, because long ones fail. | `<dataRoot>/fleet/work`; the clean copies go to the system's temporary folder |
| `limits` | What the form for a new mission starts with, see below. | see below |
| `concurrency` | Steps of one runner at the same time, over all missions: `api`, `claude-code`, `codex`, each 1 to 64. | 32, 3, 3 |
| `heavy` | Installs and test runs at the same time, over all missions, 1 to 16. | a quarter of the processor's threads, at least 1, at most 4 |

Each limit can be changed for a single mission before it starts, up to the highest value:

| Field in `limits` | Meaning | Default | Highest |
| --- | --- | --- | --- |
| `agents` | agents that are ever created, with the lead | 200 | 2,000 |
| `depth` | levels below the lead | 3 | 5 |
| `children` | agents that one agent has below it at a time | 8 | 16 |
| `running` | steps at the same time in one mission | 8 | 64 |
| `steps` | steps of one agent | 24 | 200 |
| `tokens` | tokens of the whole mission | 5,000,000 | 1,000,000,000 |
| `usd` | dollars of the whole mission; `null` is no limit. Refused, at the start and later, when a chosen model has no price in the registry | `null` | 10,000 |
| `minutes` | time at work: only while a step, a reading or the checks of a change run. Waiting for you, or for an account whose allowance comes back in some hours, does not count | 240 | 10,080 |
| `messages` | messages that one agent may send | 60 | 500 |
| `returns` | how often one change may come back to its author | 3 | 10 |

When `tokens`, `usd` or `minutes` is used up, no new step starts and the mission asks you:

- **Raise** adds half of the limit, or half of what has been used if that is more. If a second limit is used up too, that is a second question.
- **Wrap up and end** gives every agent that has not ended at most two more steps, with at most 60,000 tokens each. For Claude Code and Codex only the number of steps is certain.
- **Stop** ends the mission for good. Like "Stop everything", it also ends a change that is just being taken back or brought in, and the trunk stays where it was.

A step whose use nobody reported, because it was cut off or ran out of time, is charged with an estimate. The sums then say "about". With a subscription there is no bill per step, and the dollars shown are an estimate as well.

The checks of a mission are commands that you choose in the form. Each of them starts from the files of the change: what one command has written over is put back before the next one runs. Commands that build on each other, such as a build and a look at its result, belong in one line, joined with `&&`.

A question that says what happens without an answer waits 30 minutes. That time stands still while the mission is paused or interrupted. An agent that has asked you several questions waits up to two minutes after an answer for the next one, so that it does not plan with half of them.

Models come from `config/models.registry.json`: over the API, with `driverMode` on `api`, those with a key and a current listing proof ([Model registry and proof](#model-registry-and-proof)), and those of Claude Code and Codex when the programs are installed and signed in. If a program is not on the PATH, its place is set under `adapters` in `config/workbench.config.json`. In a git repository the fleet needs Git 2.40 or newer.

### Records, and how to throw a mission away

Everything about a mission is in `<dataRoot>/fleet/`, by default `data/chat/fleet/`:

- `missions/<id>/`: the events, prompts, answers and reports. The id of a mission stands in the address of its page.
- `receipts/<id>-…/`: the receipts of its changes, with what the checks printed.
- `work/<id>/`, or `<workRoot>/<id>/`: the working copies. Most of it is removed when the mission ends.

If a file of a mission disappears, for example because a virus scanner or a sync program has taken it, the mission does not open any more and its line in the list says why. Put the file back. If only the newest events are missing, that is not always noticed. So keep the data folder out of folders that are synchronised.

In your repository a mission makes branches under `flt/<id>/`. When it has ended, its trunk stays, and so does the branch of every agent whose work did not land.

There is no button that deletes a mission. To do it by hand, end the mission, close the workbench, and delete the three places above. Then run this in your repository; the last command once for each branch that the second one lists:

```sh
git worktree prune
git branch --list "flt/<id>/*"
git branch -D flt/<id>/trunk
```

What you already brought into your own branch stays there.

## Data locations

`dataRoot` defaults to `./data/chat`. Relative paths resolve from the repository root. The application checks that the destination is writable and has at least 256 MiB available. Product workspaces are independent: the runtime gains access only after a native local directory selection grant.

## Headless behavior

`npm run pipeline` always uses API mode, even when an old local desktop configuration defaults to CLI mode. Use `--auto` for unattended gates. Without `--auto`, a non-interactive process exits with code `3` and emits an `input_required` JSON event instead of guessing a decision.

Each CLI invocation writes its chat journal and execution scratch data to a separate directory under the configured `dataRoot/pipeline-runs`. The initial `started` JSON event includes `sessionRoot` so the durable run record can be located and inspected without sharing mutable chat state with the web service or another CLI process. Model, runner, and media proofs, service settings, and workspace grants continue to come from the configured data root.
