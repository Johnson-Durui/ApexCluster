# Security policy

## Supported version

Security fixes are made on the latest release.

## Reporting a vulnerability

Do not open a public issue for an unpatched vulnerability. Use the repository host's private security-advisory channel. Include the affected version, a minimal reproduction, impact, and any suggested mitigation. Do not include real API keys, private prompts, or user data.

If a private channel is unavailable, ask a maintainer in a public issue to enable private reporting without disclosing technical details.

## What holds

ApexCluster runs on your computer, for you. It guards against web pages, against what a repository brings along, and against a model that is wrong or misled.

- **Only this computer.** The workbench listens on `127.0.0.1`; there is no setting for another address. It checks Host and Origin, every change needs a token that other web pages cannot read, and its page runs no scripts but its own.
- **Keys stay out.** Provider keys are loaded from named environment variables. Values are not configuration, browser payloads, prompts, event records, child-process environment, or sandbox environment. One exception: a bot bridge that you start gets the key of its own provider.
- **A repository does not choose programs.** When the workbench or `receipt` runs Git, the hooks, file watcher, filters, diff, signature and transport programs from the repository's own settings are not started, and a `git` inside the repository is not taken for Git. Your own global settings and Git LFS stay in force. This needs Git 2.31 or newer; an older one is refused.
- **Private files stay closed.** `.env` files, `.git`, common key files and the sign-in folders of common tools are shown neither in the workbench, its diff view included, nor to the workbench's file tools for models, however the name is written. The list is in `src/chat/private-paths.ts`.
- **Workspaces** need a local selection grant, and paths are confined to them.
- **Commands of a model** in the chats and the step-by-step process use structured arguments and a configured execution backend. Docker is the default; normal commands run without network and with scoped mounts. Execution images are local immutable IDs. The runtime does not pull or substitute an image.
- **Models** are explicit: provider, model ID, effort, and family. There is no silent fallback.
- **Acceptance evidence** binds exact snapshots and receipts. A model's assertion is not proof of command success.
- **One workbench per data folder.** A second one on the same computer stops and names the address of the first.

## What does not hold

- **There is no login.** Every program that runs under your account can reach the workbench and read `data/`, which is not encrypted.
- **Private files are known by name.** A secret in an ordinary file such as `config.yaml` is an ordinary file, and a command, or a command-line agent with file tools of its own, can read whatever its sandbox can reach.
- **`local-unsafe` is no sandbox**, and neither is the clean copy of a receipt. The checks of a receipt, and the install scripts before them, are code of the repository and run with your rights.
- **A receipt is not signed.** Its seal shows a changed number, not a deliberate forger. `receipt verify` runs the checks again.
- **Repositories inside a managed build folder** are recorded by their commit, as Git does it. A reviewer does not see the files in them.
- **A bot bridge asks nobody for a login.** It refuses web pages, listens on `127.0.0.1`, and refuses any other address unless `BOT_ALLOW_REMOTE=1` is set.
- **A data folder shared with a container or another computer** is not noticed by the check for a second workbench.

## The fleet

What an agent can reach depends on the program its model runs in. Rights that hold for all of them: only a worker that was given paths may change files, and it does so in a worktree of its own; every change outside its paths is turned away before it lands.

| | Reads | Writes | Commands | Web |
| --- | --- | --- | --- | --- |
| **API key** | the project folder, without `.env`, keys, sign-in folders, `.git` and `node_modules` | only its own paths | none | none |
| **Claude Code**, with your login | the project folder; the same names are closed by rules handed to the program | anywhere in its worktree | none | only if you allow it for the mission |
| **Codex**, with your login | **everything its sandbox lets it read, also outside the project, secrets included** | its worktree | a shell in Codex's own sandbox, network off | only if you allow it for the mission |

- The limits of Claude Code and Codex are options that the fleet passes to them. They were held against the help texts of versions 2.1.292 and 0.167; they have not been run with the fleet yet, so no real run has confirmed them. `npm run fleet:live` tries most of them and uses your allowance.
- On Windows without support for Codex's newer sandbox, a weaker one is used, which keeps commands off the network only through their environment.
- **The folder of an agent is looked at before git runs there.** A link that leads out of it, a `.git` that is not ours, or settings that point elsewhere stop the change. The agent is told once; if it does not put that right, it has failed, its folder stays, and you are told where it is. When the program removes a folder it does not follow links.
- **Your own folder changes only when you press the button.** It moves forward completely or not at all, and a file that git ignores or does not know is never written over or deleted: the program stops and names it.
- **Checks run with your rights.** The commands you chose for a mission, and install scripts, run code that agents have written, in a clean copy but not in a sandbox, and can read what you can read. This happens before you have seen the change. A script in them can also move the branch of a mission, and the program does not compare that branch with its record again before you bring it in.
- **Agents read what others wrote.** A file in the project, a web page or another agent can try to mislead an agent. Texts of others are marked as quotations and carry no authority, and rights are checked by the program, but a model can still be fooled.
- **The records hold everything.** Prompts, answers, reports, messages and the output of checks are kept unencrypted in `<dataRoot>/fleet/`, with whatever an agent copied out of your files. [How to throw a mission away](docs/CONFIGURATION.md#records-and-how-to-throw-a-mission-away).
- **Alerts miss much.** They are help for reading, not a guard.
- A receipt that is opened from the fleet page is shown as a foreign page: it can run its own script and cannot reach the workbench.

## Operator responsibilities

- Keep `.env`, `data/`, `work/`, capability proofs, and product workspaces private.
- Use least-privilege provider keys and provider-side spending limits.
- Review `config/chat.config.json`, especially budgets, installation network access, environment allowlists, and image IDs.
- Rebuild and re-pin images after dependency or base-image security updates.
- Set `BOT_ALLOW_REMOTE=1` only behind something that asks for a login: every request to a bot is paid with your key. The container images set it, because a container has to listen on all of its own addresses; Compose publishes their ports on `127.0.0.1` only.
- Ask for a receipt only in a repository whose code you would run yourself.
- Give the fleet only a project whose checks you would run yourself, and no Codex where it must not read the rest of your files.
- Treat `local-unsafe` as host command execution; do not use it for untrusted requirements or independent acceptance.
- Review generated changes and TRACE before delivery.

## Live smoke tests

Live smoke testing is disabled unless `LIVE_SMOKE=1`, all required keys are present, and the command receives an explicit budget such as `--budget-usd 5`. It sends real provider requests and writes a local ledger. Never run it in ordinary CI or as part of offline verification.

## Known advisories in dependencies

Checked with `npm audit` on 2026-12-23: none for the server, three for `web/`.

- `happy-dom` (high) is used by the tests of the interface only and is not part of the built page. Test files are trusted input.
- `mermaid` and `katex` (low) are part of the page: a prototype pollution that already exists could get around KaTeX's trust setting. Diagrams are drawn in Mermaid's strict mode.

Each fix is a new major version and a migration of its own.

## Publishing checks

Run `npm run prepublish:scan` before publishing. It rejects likely secrets, personal absolute paths, machine identifiers, and email addresses except for narrow documented whitelist entries. The scanner reduces accidental disclosure risk; it does not replace secret rotation or review.
