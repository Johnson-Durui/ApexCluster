# Extending Multi-Agent Workbench

Extensions must preserve explicit identity, provider-family independence, workspace authority, and evidence binding. Add the smallest surface that fits the existing contracts.

## Add a model

1. Add an exact entry to `config/models.registry.json`: ID, provider, family, protocol, key-variable name, physical limits, supported efforts, and current pricing metadata.
2. Bind the model in a roster or preset. Do not add an alias, fallback, or inferred effort.
3. Extend registry, roster, and model-proof tests.
4. Run `npm run models:verify -- --offline`. Listing verification with real credentials is a separate operator action.

Changing a model ID or SDK version invalidates old proof. The runtime should report that state rather than falling back.

## Add a provider or protocol

Implement the contracts in `src/providers/types.ts` and normalize the provider stream into text, reasoning summary, tool call, usage, and terminal events. Keep provider-specific request construction and response parsing inside `src/providers/`.

Required properties:

- use the environment-variable name from the registry;
- disable provider-side storage when supported;
- preserve exact model IDs and requested effort;
- surface unsupported effort, refusal, context overflow, and protocol errors;
- normalize usage without fabricating absent fields;
- bind tool-call IDs and terminal reasons consistently;
- support abort and bounded retries only where the request is safe to replay.

Add a fake local protocol server or scripted fixture. Ordinary tests must not contact the provider. If the provider has a model-listing API, add a proof adapter that performs no inference.

## Add or change a seat

Seats live in roster JSON. Define a stable ID, kind, prompt file, strengths, phase bindings, and explicit capabilities. Then update prompt assembly and tests for every permitted and forbidden action.

The shipped roster is filled in for each computer by `src/chat/default-team.ts`: a seat whose model cannot be used gets the usable model closest in price, and every replacement is listed for the page. A new seat needs no fallback of its own. A roster set through `rosterFile` is never changed.

Do not grant permissions because a particular model is present. Permissions belong to the seat and phase. Implementation authors and reviewers must resolve to different provider families. Only the root lead can ask the user or deliver; only Sol can write or integrate the main workspace.

## Add a tool

Define a strict zod input schema and a narrow result schema. Route the tool through the existing host or execution boundary, enforce seat/phase permission before side effects, persist receipts, and make retries idempotent. File tools must remain inside the granted workspace. Command tools must use structured arguments and a configured execution backend, never a host shell string.

Tests should cover malformed input, permission denial, path escape, cancellation, duplicate delivery, recovery, and evidence references.

## Add an execution backend

Implement the runner/backend contract under `src/exec/` and expose an explicit availability reason. A backend used for acceptance must demonstrate:

- workspace-copy isolation and scoped mounts;
- non-root or equivalent least privilege;
- normal-job network denial and a separate controlled install path;
- environment allowlisting with no provider keys;
- timeout, cancellation, output limits, and owned-resource cleanup;
- immutable backend identity or a locally verified capability proof;
- receipts that bind argv, working directory, timeout, exit status, output hashes, snapshot, and backend.

Never silently fall back to `local-unsafe`. A missing backend blocks evidence-dependent work.

## Add pipeline state

Pipeline transitions are program-owned. Validate boundary data, persist the transition, and make event replay idempotent. Do not let model prose set completion. New artifacts should carry stable references and hashes, and recovery must stop when referenced input cannot be proved.

## Add a built-in skill

Built-in skills follow the `agentskills.io` `SKILL.md` convention under `src/chat/skills/<skill-id>/`:

1. Create `src/chat/skills/<skill-id>/SKILL.md` (<= 1 MiB) with single-line YAML frontmatter conforming to `ExtensionHost`'s strict validator:
   - `name`: must match `<skill-id>` and `^[a-z][a-z0-9_-]{0,39}$`;
   - `description`: non-empty single line `<= 500` characters describing purpose and trigger conditions;
   - optional `license` and `source` fields.
2. Keep built-in skills self-contained prose/checklists — never rely on executable `scripts/` (which `ExtensionHost` intentionally blocks from `skill_read`).
3. Register the skill in `src/chat/skills/catalog.json` (`id`, `name`, `title`, `titleZh`, `category`, `scenes`, `tags`, `sourceRepo`, `sourceUrl`, `license`, `description`, `enabledByDefault`) and record third-party copyright, source URL, and license/modification notices (MIT or Apache-2.0) in `src/chat/skills/ATTRIBUTION.md`. Never include personal email addresses or local paths.
4. Validate with `npx tsx --test tests/chat-builtin-skills.test.ts tests/chat-extensions.test.ts`.

## Add a scene or change how a team plan is made

- Scene classification and virtual profile alias resolution live in `src/chat/scene-router.ts` (`classifyChatScene`, `resolveModelAlias`, `resolveSceneRoute`), paired with prompt files under `src/chat/prompts/scene-*.md` and roster presets under `config/presets/roster.*.json`.
- Keep virtual product names (such as `claudedesign`, `astra6.2max`, `claude-science`, `fabel`) mapped at the routing layer to exact registered model IDs rather than introducing bare aliases into `config/models.registry.json`.
- Validate any custom upstream URL with SSRF checks (public HTTPS or loopback HTTP without embedded credentials, query strings, or fragments) and cover both positive and negative disambiguation cases in `tests/chat-scene-router.test.ts` and `tests/chat-fabel-orchestrator.test.ts` using `ScriptedProvider` or offline mode.

## Add a one-click loopback bot bridge

- Implement a zero-dependency loopback HTTP server under `services/<bot>/server.mjs` (plus a non-root read-only `Dockerfile` and an optional profile in `compose.bots.yaml`) exposing `GET /health`, `GET /v1/models`, and `POST /v1/chat/completions` with bounded session memory and `BOT_MOCK_MODE=1` offline test support.
- Register defaults, SSRF endpoint validation, and deploy lifecycle hooks in `src/chat/bots/{config,deployer,client}.ts`. Spawn subprocesses exclusively with structured `argv` (`shell: false`), bound startup readiness waits, and guarantee clean process termination in `dispose()`.
- Never scrape browser cookies or embed secrets in container args; read API keys strictly from named environment variables and verify offline end-to-end tests in `tests/chat-bot-deploy.test.ts`.

## Change what the small model may decide

- Settings and defaults live in `src/chat/small-model-config.ts`, the decisions in `src/chat/small-model-guard.ts`. It is off by default and stays so: it calls a model that nobody asked for by name.
- It may answer the first message of a chat when no work is asked for, and it may keep a subtask from being started while the same one is still running. It never cancels a message of the person, and a finished subtask never stops a new one.
- Attachments, code, design and research prompts, a chosen team or bot, and checks by a reviewer (`execution_review`) never go to it. Keep a rule-based answer for the case that no small model can be used, and test with `ScriptedProvider` in `tests/chat-small-model-guard.test.ts`.

## Change what counts as checked

`src/chat/acceptance.ts` decides from recorded facts how a finished turn is marked: accepted, reviewed or unchecked, each of the last two with a reason. The prose of a model is never an input. Add a new fact to `CheckFacts` and a case to `tests/chat-turn-end.test.ts`, and give the page its English words in `web/src/pages/chat/acceptance.ts`.

## Verification checklist

```sh
npm run check
npm ci --prefix web
npm --prefix web test
npm run build:web
npm run demo:offline
npm run prepublish:scan
```

A change to `src/fleet` is seen best in `npm run demo:fleet`, a whole mission with prepared answers and everything else real. `npm run fleet:live` checks the installed Claude Code and Codex with a real model; it uses the allowance of a person and starts nothing without its flag.

Add targeted tests before relying on the full suite. Live smoke testing is optional, budgeted, and guarded; it is not a substitute for deterministic protocol fixtures.
