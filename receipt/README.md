# receipt

**Your AI says it's done. Ask for the receipt.** · 中文说明见[主页](../README.md)

```
npx --yes https://johnson-durui.github.io/ApexCluster/receipt.tgz --check "npm test"
```

Works in any git repository, for whichever agent wrote the code. No key, no account, no Docker, no model, no dependencies. Node 20 and git 2.31 or newer.

1. **Freeze.** The working folder as it is now, uncommitted and new files included, becomes one git tree hash. Your index, HEAD, stash and files are only read.
2. **Clean copy.** That tree is unpacked outside your repository and dependencies are installed from the lock file. What only worked because of leftovers fails here.
3. **Run.** Each check runs there with a time limit, without a shell where possible, and without your secrets.
4. **Print.** What ran, how it ended, how long it took, how many tests, and what the agent had claimed. Also: tests that vanished, were skipped or assert less, and check scripts that were edited in the same change.

You get the receipt in the terminal and in `.receipt/`: `receipt.html` to look at, print or send, `receipt.json` to check, and the full logs.

| | |
|---|---|
| `receipt --check "npm test" --claim "214 tests pass" --by "Claude Code"` | print one, with the claim beside the measurement |
| `receipt verify` | same code, same results? Runs the commands again after asking |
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

When a check fails, the agent gets the receipt and goes back to work. After three returns in one session it may stop and the decision is yours. It stays quiet when nothing has changed since the last receipt, while planning, and while helpers are still working.

## What a receipt proves, and what it does not

It proves that these commands ended like this, on exactly this code, on this machine. Commit the same state and `git rev-parse HEAD^{tree}` gives the number on the paper.

It does not prove that the checks are any good. It is not signed: the seal catches a changed number, not a deliberate forger; `receipt verify` is the answer to doubt. The numbers of tests are read from the output of node:test, vitest, jest, pytest, go test and cargo test, only when a summary is complete and adds up; the result itself comes from the exit code. The search for weakened tests uses simple patterns for JavaScript, TypeScript, Python, Go and Rust. It names what to look at; it does not find everything.

## In a repository you do not know

`receipt` itself starts git, the one on your PATH and never one inside the repository, and nothing the repository names for git: no hooks, no filters, no diff or signature programs, no file watcher, no transport. Your own settings (`git config --global`, Git LFS) keep working. A file that needed a filter from the repository's own settings is frozen as it is, and the receipt says so in one line. If you trust that filter, put it into your global settings.

The checks are the exception, on purpose. `--check "npm test"` runs the code of this repository, and the installation before it runs the install scripts of its packages, with your rights on your machine. The clean copy is no sandbox. Ask for a receipt only where you would run `npm test` yourself. `receipt verify` takes its commands from the receipt, shows them and asks before it runs them.
