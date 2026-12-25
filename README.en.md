<p align="center">
  <a href="https://johnson-durui.github.io/ApexCluster/en/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/receipt-en-dark.webp">
      <img src="docs/images/receipt-en.webp" width="900" alt="A paper receipt on a table. Claimed: fixed, all 30 tests pass. Measured: 25 passed, 5 failed. Stamped in red: sent back.">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://johnson-durui.github.io/ApexCluster/en/">Open the page and watch it print</a> ·
  <a href="README.md">中文</a> ·
  <a href="#print-one-for-your-repository">Print one for your repository</a> ·
  <a href="#what-it-cannot-do">What it cannot do</a>
</p>

# Multi-agent coding workbench: your AI says it's done — ask for the receipt.

ApexCluster is a local multi-agent coding workbench that runs on your own computer. Models from different vendors split coding tasks in isolated Git worktrees, and the model that reviews a change cannot come from the same vendor as the one that wrote it. On every handoff, ApexCluster freezes the code into a clean copy outside the repository, runs the checks again there, and prints a receipt: which commands ran, how they actually ended, how long they took, and next to that, what the AI claimed. If a check fails, the work goes back. Its standalone `receipt` tool also works on its own — one `npx` command prints a receipt for any git repository, with no key required.

Anyone who lets AI write code has heard the sentence: "Fixed, all tests pass." Sometimes no test was run. Sometimes they ran in a folder that still held files from last time. Sometimes the test that failed was changed. For the receipt above, one character was added to a small tool for booking meeting rooms: `<` became `<=` where times are compared. The sentence is the usual one, and 5 of 30 tests fail.

Nobody signs off on their own code. That goes for an AI, too.

## Print one for your repository

Run this in any git repository, whoever wrote the code:

```sh
npx --yes https://johnson-durui.github.io/ApexCluster/receipt.tgz --check "npm test"
```

A check can be any command, in any language. You need Node.js 20 and git 2.31 or newer. No key, no account, no Docker, and no model is called. The receipt appears in the terminal and in `.receipt/receipt.html`, to open, print or send to somebody.

It does four things:

1. **Freeze.** The whole folder, with uncommitted and new files, becomes one git tree hash, and that number is printed on the paper. Your files, your index and your commits are not touched.
2. **Copy.** The copy lies in a clean place outside your repository, and dependencies are installed again from the lock file. What only worked on your computer shows here.
3. **Run again.** Every command has a time limit. Of your environment it gets only what a system and its tools need; keys stay out.
4. **Print what happened.** The exit code decides, nobody's word does. Tests that vanished, were renamed out of the way, skipped or assert less, and check scripts that were edited along the way, are marked on the paper. So is a claim that names another number of tests than passed.

The paper also names the commit from which the change is counted: where your branch left the main line, or else the last commit. `--base` names an earlier one.

If you do not trust a receipt, `receipt verify` does it once more: is this still the same code, and do the same results, numbers and marks come out?

### Let the AI hand it in

Put this into `.claude/settings.json` of your project. Whenever Claude Code says it is done, the receipt is printed; if a check fails, it takes the receipt and goes back to work. After three returns, you decide.

```json
{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "timeout": 1800,
  "command": "npx --yes https://johnson-durui.github.io/ApexCluster/receipt.tgz hook --lang en --by \"Claude Code\" --check \"npm test\"" } ] } ] } }
```

Codex takes the same block in `.codex/hooks.json`. All options are in [receipt/README.md](receipt/README.md).

<p align="center">
  <img src="docs/images/print-en.webp" width="560" alt="Animation: a receipt comes out of the printer line by line, a test fails, it is stamped sent back; after the repair a second one is stamped passed.">
  <br><sub>The example on the web page. Its content is prepared, no model was called.</sub>
</p>

## Use it in the workbench

<p align="center">
  <img src="docs/images/workbench-en.webp" width="900" alt="The workbench: a chat with the AI on the left, a freshly printed receipt on the right.">
</p>

The workbench is a web page that runs only on your computer: on the left you write down what should change, on the right you see the receipt and the change that came back. If a check failed, one click sends it back. If you want to be surer, a model from another vendor looks at it; the one that writes and the one that checks may not come from the same vendor. Larger work can go step by step: a plan first, nothing is written before you agree, and at the end you accept it. Several models can also share the work, each in its own copy, and the program puts the parts together.

Have a look first, without a key:

```sh
git clone https://github.com/Johnson-Durui/ApexCluster.git
cd ApexCluster
npm run demo
```

This is the real workbench with a small real repository. Only the model's answers are prepared; the receipt is made on the spot, and the tests really run. For real use, put `npm start` in the last line and open http://127.0.0.1:5170 . You need Node.js 22.12 and git 2.31 or newer. The first start installs the dependencies, which takes a few minutes.

| You have | You can |
| --- | --- |
| nothing | print receipts for any repository, and look at `npm run demo` and the [online demo](https://johnson-durui.github.io/ApexCluster/workbench.html) |
| Claude Code or Codex | get a receipt after every change, and let them compare plans under "New review" |
| an API key from one vendor | give tasks to the workbench. Missing members are replaced by a model that works, and the page says which |
| keys from Anthropic, OpenAI and Google, plus Docker | go the whole way step by step: plan, your yes, the change, a check by another vendor, your acceptance |

Keys go into `.env`, as shown in [.env.example](.env.example), and stay on your computer. Models and prices are kept in one file, so changing a model needs no change in the code: [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## The fleet: many agents on one job

A large job goes to one lead. It divides the work and hands it down to managers and workers on several levels; some write, others check, and finished changes are brought together one by one on a branch of the mission's own. One page shows who does what, and what waits for you.

<p align="center">
  <img src="docs/images/fleet-en.webp" width="900" alt="The fleet page: on the left a question that waits for your answer, on the right the lead and three levels of agents below it, each marked as working, waiting or done.">
  <br><sub>A prepared example, no model was called.</sub>
</p>

Have a look first, without a key: run `npm run demo:fleet`. 35 agents on four levels get a small tool for booking meeting rooms ready for a whole company. One question on the way is for you, and in the end you decide whether the work goes into main. It takes one to two minutes. What the agents say and the code they write are prepared; the files, git, the tests and the receipts are real.

For real use, choose "Fleet" on the left of the workbench, write down what you want and pick a folder. Models come through API keys, or through a Claude Code or Codex that is signed in. Agents change files only in a git repository with at least one commit; anywhere else they just read. They begin at the last commit, so uncommitted changes are left out. In a repository the fleet needs git 2.40 or newer.

| Limit | Default | Can be raised to |
| --- | --- | --- |
| agents, with the lead | 200 | 2,000 |
| levels, with the lead | 4 | 6 |
| agents below one manager | 8 | 16 |
| at work at the same time | 8 | 64 |
| tokens of all agents | 5 million | 1 billion |
| time at work | 4 hours | 7 days |

When the tokens or the time run out, the mission stops and asks you: add half as much again, wrap up and end, or stop. If you choose to wrap up, each agent makes at most two more steps. Only the time in which agents work or checks run counts as time at work; waiting for you does not. If nobody reports what a step has used, the program counts an estimate, and the page says "about". Money has no default limit. If you pay by key, set one under "More" before the start; it cannot be set for a model whose price is not known.

If you want more levels, say so in the request, for example "one person is in charge of each area". Otherwise the lead will most likely work with its agents directly, with nobody in between: it did so in every mission we tried with real models.

Many agents get confusing quickly. These points keep the work understandable:

- **Everybody reads your own words.** In every step each agent gets the request as you wrote it, not as its manager retold it. If it is too long to fit, a note says that only the beginning is shown. A task that is too long for its agent is not cut in silence: it goes back to whoever wrote it, to be made shorter. What you write to an agent on the way gets a step of its own to be read; if the agent cannot make one, its manager gets your words. [`src/fleet/prompts.ts`](src/fleet/prompts.ts)
- **A message is not an order.** What another agent writes counts as information. The program checks rights and budgets, and a manager can only hand down a part of what it has left. A rule is yours only if you set it, or if it repeats whole sentences of yours. One that a manager sets for those below carries its name and a reason, and you can revoke it. [`src/fleet/policy.ts`](src/fleet/policy.ts)
- **Facts stand beside the report.** The program records which files changed, whether there is a receipt for the tests, and how many agents below failed. If a report does not fit the records, its author gets one chance to correct it; after that the mismatch is marked on the report. [`src/fleet/gate.ts`](src/fleet/gate.ts)
- **Checks come before landing.** Each change is merged with what has landed before, the checks you chose run on a clean copy of the result, and a receipt is printed. If a check fails, the change goes back to its author. If you choose no check at all, changes land as they are, without a receipt. You can also have a model of another vendor look at each change once the checks have passed. [`src/fleet/lane.ts`](src/fleet/lane.ts)
- **Your branch waits for your button.** Agents work on branches and in copies of their own. The result goes into your branch when you press the button. You can commit there meanwhile: your new commits first go into the branch of the mission, through the same checks, and then you are asked again. None of your files is written over, not even one that git ignores. [`src/fleet/workspace.ts`](src/fleet/workspace.ts)

## How a change travels

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/way-en-dark.svg">
    <img src="docs/images/way-en.svg" width="900" alt="Five steps: the author hands in a change, it is frozen as a copy, another vendor looks at it, the checks run again in a clean place, the receipt is printed. If it fails, it goes back to the first step.">
  </picture>
</p>

Worth opening:

- **Writer and checker come from two vendors.** If they share one, the program refuses the check. [`src/pipeline/implementation.ts`](src/pipeline/implementation.ts)
- **The criteria are locked first.** The moment you agree to the plan, the acceptance criteria get a fingerprint, and every later step carries it. [`src/pipeline/contract.ts`](src/pipeline/contract.ts)
- **What was not checked is called "not checked".** If one record is missing, that criterion does not pass. [`src/pipeline/trace.ts`](src/pipeline/trace.ts)
- **One receipt, three forms.** Terminal, web page and print are drawn from the same data, so they cannot contradict each other. [`receipt/src/slip.mjs`](receipt/src/slip.mjs)
- **It only listens to your own computer.** The server is open on 127.0.0.1 only and refuses requests that come from other web pages. [`src/server/security.ts`](src/server/security.ts)

## How this repository checks itself

It prints receipts for itself, too. With every update of the main branch, the checks below run again in a clean copy, and if one of them fails the web page is not updated. [The latest one](https://johnson-durui.github.io/ApexCluster/latest/receipt.html)

| Command | What it checks |
| --- | --- |
| `npm test --prefix receipt` | the receipt: are changed numbers, leftovers from old builds and deleted tests noticed |
| `npm test` | the workbench and the fleet: chats, teams, permissions, recovery after a power cut, with prepared model answers and real files and git |
| `npm --prefix web test` | the interface |
| `npm run typecheck` | the types |

None of them needs a key. There is no public record yet of the whole step-by-step process with real vendors.

Two more commands are for the fleet, and you run them yourself: `npm run fleet:scale` measures without a model how many agents your computer carries; `npm run fleet:live` tries the installed Claude Code and Codex. That uses your allowance, so without its flag it only says what it would do.

## What it cannot do

- The receipt says that these commands ended like this on this code. It does not know whether the checks are any good.
- It is not a signature. The seal catches a changed number, not somebody who sets out to forge one.
- The clean copy is no sandbox. Checks run with your rights and can read what you can read. On Windows, a program that a check starts in the background may go on running.
- It looks for weakened tests with simple patterns, in JavaScript, TypeScript, Python, Go and Rust. It does not find everything.
- Tests are counted from the output of node:test, vitest, jest, pytest, go test and cargo test. For other tools it prints only passed or failed.
- In the step-by-step process every part is checked by another vendor; the final check of the whole currently comes from the main author's vendor.
- With real models the fleet has only finished 17 missions, each with 3 to 34 agents. The largest was allowed 100 and used 34. None of them put a manager in between by itself, so it was always a lead with one level below it. Claude models answered every step, and a model played the owner, too.
- These answers went through a test tool of ours. The real connections to Claude Code, Codex and paid keys have not been run with the fleet yet.
- After these 17 missions, 661 tests that the agents had never seen all passed. That does not mean there were no mistakes. In the largest mission a ticket could be sold without a buyer's name before and was refused afterwards, against the owner's rule that old commands go on working. No test covered it, and the final report said that every rule had been kept. Six more missions were stopped halfway to save tokens and were not examined.
- The program has been changed a lot since, because of what these missions showed. After that only our own automatic tests ran; it was not measured again with real models.
- More than a thousand agents have only run with prepared answers, 2,000 at most. That shows what the program can take, not how well models do the work.
- The number of agents is not the number at work at once. By default 8 work at the same time, among them no more than 3 on Claude Code and 3 on Codex; the others wait. Changes are checked one at a time, so with checks of 30 seconds about two land per minute.
- The alerts of the fleet miss a lot. Its self-test plants 80 problems that we made up. Of 21 that can be counted, such as agents that wait for each other or a claim of tests without a receipt, the program catches 20. Of 59 that sit in the words it suspects only 19. In the missions with real models everything that it suspected from the wording alone was a mistake. So now you hear of such a thing only when the model that reads along agrees; without that model it is only kept in the record. No alert does not mean no problem.
- A model of another vendor can look at every change of the fleet only if two vendors are connected. With one, that step is left out. If you chose it and it turns out to be impossible, nothing lands without your yes. It costs many tokens: in the larger missions we tried, nearly half of them went into checking.
- The workbench remembers what its own button has brought into your branch and does not ask git. After you have merged or undone something by hand, the page and the report can be wrong. From then on, use `git merge` with the branch of the mission.
- If another program holds a file that should be deleted when the work goes into your branch, the file stays in your folder. The workbench names it, and you have to delete it, or your next commit brings it back.
- Files that a check changes are put back before the next check runs. Commands that build on each other belong in one line, joined with `&&`.
- Codex in the fleet can read files outside the project, keys included. [Security](SECURITY.md) says what each kind of agent can reach. All other known limits are in [Architecture](ARCHITECTURE.md#the-fleet-srcfleet).
- It has only been used on Windows. On Linux only the checks on GitHub run it, and macOS has not been tried.
- The pages "Reviews" and "Process" and part of the settings are in Chinese only.

## When something else fits better

If you only want evidence of tests for a change, look at [trustbut](https://github.com/isAlmogK/trustbut). If you want to run a few coding agents side by side, each in its own worktree, watch them yourself and pick the results yourself, look at [Orca](https://github.com/stablyai/orca) or [Parallel Code](https://github.com/johannesjo/parallel-code). They take more command-line agents than this one does.

## Documents

[Configuration](docs/CONFIGURATION.md) · [Extending](docs/EXTENDING.md) · [Architecture](ARCHITECTURE.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

[MIT](LICENSE) licence.
