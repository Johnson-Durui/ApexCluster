# receipt

**Your AI says it's done. Ask for the receipt.** · 中文说明见[主页](../README.md)

```
npx --yes https://johnson-durui.github.io/ApexCluster/receipt.tgz --check "npm test"
```

Works in any git repository, for whichever agent wrote the code. No key, no account, no Docker, no model, no dependencies. Node 20 and git 2.31 or newer.

1. **Freeze.** The working folder as it is now, uncommitted and new files included, becomes one git tree hash. Your index, HEAD, stash and files are only read.
2. **Clean copy.** That tree is unpacked outside your repository and dependencies are installed from the lock file. What only worked because of leftovers fails here.
3. **Run.** Each check runs there with a time limit and without a shell where possible. It gets a short list of environment variables: those of the system, languages, tools, proxies and CI. Everything else stays out, your keys included, unless you name it with `--env`. It still runs with your rights and can read your files.
4. **Print.** What ran, how it ended, how long it took, how many tests, and what the agent had claimed. Also: tests that vanished, were renamed out of the way, skipped or assert less, that git ignores, files behind a check that were edited in the same change, and a claim that names another number of tests than passed.

The paper names the commit from which the change is counted. That is where your branch left the main line (`origin`'s, or your own `main`); without one it is the last commit, or the one before when nothing has changed since, and a note says that earlier commits were not compared. `--base <commit>` names another start.

You get the receipt in the terminal and in `.receipt/`: `receipt.html` to look at, print or send, `receipt.json` to check, and the full logs.

| | |
|---|---|
| `receipt --check "npm test" --claim "214 tests pass" --by "Claude Code"` | print one, with the claim beside the measurement |
| `receipt verify` | same code? Runs the commands again after asking, and compares results, numbers of tests, marks and stamp; for `receipt.html` also what the page shows |
| `receipt show --lang zh` | print it again, also in the other language |
| `receipt hook --check "npm test"` | for agents: ask for the receipt whenever they stop |
| `receipt --help` | everything else |

Exit code: `0` passed, `1` sent back, `3` passed, but look at the notes first, `2` no receipt.

## Let your agent ask for it

**Claude Code**, in `.claude/settings.json`:

```json
{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "timeout": 1800,
  "command": "npx --yes https://johnson-durui.github.io/ApexCluster/receipt.tgz hook --by \"Claude Code\" --check \"npm test\"" } ] } ] } }
```

**Codex CLI**, the same block in `.codex/hooks.json` (Codex asks you to trust a new hook once, with `/hooks`).

When a check fails, the agent gets the receipt and goes back to work. After three returns in one session it may stop and the decision is yours. The change is counted from the last commit before the conversation began, so what the agent has committed itself is looked at too. When nothing has changed since the last receipt, nothing runs again; if that one said SENT BACK, you are told so in one line. It stays quiet while planning and while helpers are still working.

**Update.** `npx` keeps the version that it downloaded first from this address. `npm cache npx rm` makes it fetch the newest one (with an older npm, delete the folder `_npx` in `npm config get cache`). Every receipt names the version that printed it.

## What a receipt proves, and what it does not

It proves that these commands ended like this, on exactly this code, on this machine. Commit the same state and `git rev-parse HEAD^{tree}` gives the number on the paper.

It does not prove that the checks are any good. It is not signed: the seal catches a changed number, not a deliberate forger; `receipt verify` is the answer to doubt, and it says in one line what it cannot check: what was said, the names, the date and the computer. The numbers of tests are read from the output of node:test, vitest, jest, pytest, go test and cargo test, only when a summary is complete and adds up; the result itself comes from the exit code. The search for weakened tests uses simple patterns for JavaScript, TypeScript, Python, Go and Rust. It names what to look at; it does not find everything.

## In a repository you do not know

`receipt` itself starts git, the one on your PATH and never one inside the repository, and nothing the repository names for git: no hooks, no filters, no diff or signature programs, no file watcher, no transport. Your own settings (`git config --global`, Git LFS) keep working. A file that needed a filter from the repository's own settings is frozen as it is, and the receipt says so in one line. If you trust that filter, put it into your global settings.

The checks are the exception, on purpose. `--check "npm test"` runs the code of this repository, and the installation before it runs the install scripts of its packages, with your rights on your machine. The clean copy is no sandbox. On Windows, a program that a check cuts loose in the background goes on running after the receipt. Ask for a receipt only where you would run `npm test` yourself. `receipt verify` takes its commands from the receipt, shows them and asks before it runs them.
