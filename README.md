<p align="center">
  <a href="https://johnson-durui.github.io/ApexCluster/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/receipt-dark.webp">
      <img src="docs/images/receipt.webp" width="900" alt="桌上的一张纸质收据。它说：改好了，30 项测试全部通过。实测：25 过，5 败。盖着红章：退回。">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://johnson-durui.github.io/ApexCluster/">打开网页，看它打印</a> ·
  <a href="README.en.md">English</a> ·
  <a href="#给你的仓库开一张">给你的仓库开一张</a> ·
  <a href="#做不到的事">做不到的事</a>
</p>

# 多智能体协作编程工作台：AI 说做完了，请出示收据。

ApexCluster 是一个装在自己电脑上的多智能体协作编程工作台：让不同厂商的模型在各自隔离的 Git 工作树（独立副本）里分工写代码，写的和审的不能是同一家；每次交活，把代码原样冻结到仓库外的干净副本里重跑检查，再打印一张收据——跑了哪些命令、实测结果怎样、用了多久，旁边印着 AI 自己是怎么说的。没过，就退回去改。里面的 `receipt` 工具也可以单独拿出来用：一行 `npx`，不要密钥，就能给任何 git 仓库开一张收据。

让 AI 写过代码的人，大多听过这句话：“改好了，测试全部通过。”有时它根本没跑测试。有时它跑了，可是文件夹里还留着上次的旧文件。有时它把过不去的测试改掉了。上面那张收据来自一个会议室预约的小工具，我们在判断时间冲突的地方多写了一个字符：`<` 成了 `<=`。话还是那句话，30 项测试里有 5 项没过。

写代码的人，不能自己验收。AI 也一样。

## 给你的仓库开一张

在任何 git 仓库里运行，不管代码是谁写的：

```sh
npx --yes https://johnson-durui.github.io/ApexCluster/receipt.tgz --check "npm test"
```

检查可以是任何命令，不限语言。需要 Node.js 20 和 git 2.31 以上。不要密钥，不用账号，不用 Docker，也不调用模型。收据印在终端里，同时存成 `.receipt/receipt.html`，可以打开、打印、发给别人。

它做四件事：

1. **冻结。** 没提交的、新建的文件都算在内，整个文件夹算出一个 git 树号，印在纸上。你的文件、暂存区和提交都不会动。
2. **换个干净的地方。** 副本放在仓库外面，依赖按锁文件重新安装。只有在你电脑上才跑得通的，在这里会露出来。
3. **重跑。** 每条命令都有时间上限；环境变量只传系统和工具用得着的，密钥不传。
4. **照实印。** 结果由退出码决定，不听谁的说法。消失的、改名躲开的、被跳过的、断言变少的测试，还有顺手改过的检查脚本，都会在纸上标出来。它说的测试数目和实测对不上，也会标出来。

纸上还写明改动从哪个提交算起：分支离开主线的地方，没有主线就是最近一次提交。要从更早算起，用 `--base`。

信不过一张收据，就用 `receipt verify` 再验一次：代码还是那一份吗，结果、数目和记号还是那样吗。

### 让 AI 自己交

把这一段放进项目的 `.claude/settings.json`。Claude Code 每次说做完了，收据就自动开出来；没过，它拿着收据回去改。退回三次以后，由你决定。

```json
{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "timeout": 1800,
  "command": "npx --yes https://johnson-durui.github.io/ApexCluster/receipt.tgz hook --lang zh --by \"Claude Code\" --check \"npm test\"" } ] } ] } }
```

Codex 用同样的一段，放在 `.codex/hooks.json`。全部选项见 [receipt/README.md](receipt/README.md)。

<p align="center">
  <img src="docs/images/print.webp" width="560" alt="动画：收据从打印机里一行一行出来，测试没过，盖上“退回”；改好以后再印一张，盖上“通过”。">
  <br><sub>网页上的示例，内容是写好的，没有调用模型。</sub>
</p>

## 在工作台里用

<p align="center">
  <img src="docs/images/workbench.webp" width="900" alt="工作台：左边是和 AI 的对话，右边是刚打印出来的收据。">
</p>

工作台是一个只在你电脑上运行的网页：左边写下想改什么，右边看交来的收据和改动。没过，按一下就交回去改。想更放心，就请另一家的模型来查，写的和查的不能是同一家。大一点的事可以分步走：先看方案，你同意了才动手，最后由你收货。几个模型也可以分工，各自在自己的副本里改，再由程序合到一起。

先看一眼，不要密钥：

```sh
git clone https://github.com/Johnson-Durui/ApexCluster.git
cd ApexCluster
npm run demo
```

这是真的工作台和一个真的小仓库，只有模型的回答是写好的；收据是当场开的，测试真的在跑。正式用的时候，把最后一行换成 `npm start`，再打开 http://127.0.0.1:5170 。需要 Node.js 22.12 和 git 2.31 以上。第一次启动要安装依赖，等几分钟。

| 你手上有 | 现在能做的 |
| --- | --- |
| 什么都没有 | 给任何仓库开收据，看 `npm run demo` 和[在线演示](https://johnson-durui.github.io/ApexCluster/workbench.html) |
| Claude Code 或 Codex | 每次改完自动开收据；在“新建评审”里让它们比较方案 |
| 一家厂商的 API 密钥 | 在工作台里交代任务。缺的成员由能用的模型顶上，页面会写明换了谁 |
| Anthropic、OpenAI、Google 的密钥，加上 Docker | 完整的分步流程：方案、你同意、实现、另一家检查、你收货 |

密钥写在 `.env` 里，照着 [.env.example](.env.example) 填，只留在你的电脑上。模型和价格集中在一个文件里，换模型不用改代码：[docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

## 集群：很多成员做一件事

一件大事交给一个总负责人：它把事情拆开，往下分给几层负责人和成员，有人写，有人查，做好的改动一处一处合到任务自己的分支上。你在一页上看到谁在做什么、哪件事在等你。

<p align="center">
  <img src="docs/images/fleet.webp" width="900" alt="集群的页面：左边有一个问题等你回答，右边是总负责人和下面三层成员，各自标着在做、在等或做完了。">
  <br><sub>写好的示例，没有调用模型。</sub>
</p>

先看一遍，不要密钥：运行 `npm run demo:fleet`。37 个成员分四层，把一个订会议室的小工具改到全公司能用。中途有一个问题要你回答，最后由你决定要不要合进 main，一两分钟走完。成员说的话和写的代码是写好的，文件、git、测试和收据都是真的。

正式用的时候，在工作台左边点“集群”，写下你要什么，选一个文件夹。模型可以用 API 密钥，也可以用已经登录的 Claude Code 或 Codex。文件夹是至少有一次提交的 git 仓库，成员才能改文件，不然只读不改；它们从最近一次提交开始，没提交的改动不算在内。在 git 仓库里用，git 要 2.40 以上。

| 上限 | 默认 | 最多能调到 |
| --- | --- | --- |
| 成员，连总负责人在内 | 200 个 | 2,000 个 |
| 层数，连总负责人在内 | 4 层 | 6 层 |
| 一个负责人手下 | 8 个 | 16 个 |
| 同时在做 | 8 个 | 64 个 |
| 全部成员用的 token | 500 万 | 10 亿 |
| 工作时间 | 4 小时 | 7 天 |

token 或时间用到上限，任务就停下来问你：再加一半，收尾并结束，还是停止。选了收尾，每个成员最多再做两步。只有成员在做事、检查在跑的时候才算工作时间，等你回答不算。有的步骤查不到用量，程序估一个数记上，页面会写“约”。钱没有默认上限，用密钥付费的话，开始前在“更多”里填一个；不知道价格的模型不能这样限制。

人一多就容易乱。让它保持看得懂的是这几条：

- **你的原话给每个人看。** 每个成员每一步都读到你写的要求本身，不是上级转述的。太长放不下时，会注明只显示了开头。中途你写给某个成员的话，它会多做一步来读；读不了，就交给它的上级。[`src/fleet/prompts.ts`](src/fleet/prompts.ts)
- **消息不是命令。** 别的成员发来的话只算信息。权限和预算由程序核对，上级只能从自己剩下的里面往下分。你定的，或者整句照抄你原话的，才算你的规则。负责人自己给下面定的要署名、写理由，你可以撤销。[`src/fleet/policy.ts`](src/fleet/policy.ts)
- **报告旁边放着事实。** 改了哪些文件、测试有没有收据、几个下级失败了，由程序记录。报告和记录对不上，先退给它改一次，还对不上就标在报告上。[`src/fleet/gate.ts`](src/fleet/gate.ts)
- **先过检查再落地。** 每处改动先和已经落地的合在一起，在干净的副本里重跑你选的检查，印一张收据；没过就退回给作者。一条检查都没选的话，改动会直接落地，也没有收据。[`src/fleet/lane.ts`](src/fleet/lane.ts)
- **你的分支等你按按钮。** 成员在自己的分支和副本里改。你按下按钮，结果才合进你的分支。你自己这时也可以提交：你的新提交先并进任务的分支，跑过同样的检查，再问你一次。你的文件不会被覆盖，git 忽略的也不会。[`src/fleet/workspace.ts`](src/fleet/workspace.ts)

## 一次改动怎么走

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/way-dark.svg">
    <img src="docs/images/way.svg" width="900" alt="五步：写的人交出改动，冻结成副本，另一家来看，在干净的地方重跑，打印收据。没过就退回第一步。">
  </picture>
</p>

值得点开看的几处：

- **写和查必须是两家。** 如果来自同一家，程序直接拒绝这次检查。[`src/pipeline/implementation.ts`](src/pipeline/implementation.ts)
- **标准先锁住。** 你同意方案的那一刻，验收标准算出指纹，后面的每一步都带着它。[`src/pipeline/contract.ts`](src/pipeline/contract.ts)
- **没验过就写“没验过”。** 少一张回执，这一条就不算通过。[`src/pipeline/trace.ts`](src/pipeline/trace.ts)
- **同一张收据，三种样子。** 终端、网页和打印件由同一份数据画出来，不会互相矛盾。[`receipt/src/slip.mjs`](receipt/src/slip.mjs)
- **只听你自己的电脑。** 服务只开在 127.0.0.1，别的网页发来的请求会被拒绝。[`src/server/security.ts`](src/server/security.ts)

## 这个仓库怎么检查自己

它也给自己开收据。每次更新主线，下面这些检查都要在一份干净的副本里重跑一遍，有一项没过，网页就不会更新。[最近的一张](https://johnson-durui.github.io/ApexCluster/latest/receipt.html)

| 命令 | 检查什么 |
| --- | --- |
| `npm test --prefix receipt` | 收据：改过的数字、混进来的旧文件、被删掉的测试，能不能发现 |
| `npm test` | 工作台和集群：对话、分工、权限、断电以后的恢复，用写好的模型回答，文件和 git 是真的 |
| `npm --prefix web test` | 界面 |
| `npm run typecheck` | 类型 |

都不需要密钥。用真实厂商跑完整流程，目前没有公开的记录。

集群另有两条命令，要自己运行：`npm run fleet:scale` 不用模型，量一量你的电脑带得动多少成员；`npm run fleet:live` 试一试装好的 Claude Code 和 Codex，会用到你的额度，所以不加参数时只说明它要做什么。

## 做不到的事

- 收据只说：这些命令，在这份代码上，是这样结束的。检查本身写得好不好，它不知道。
- 它不是签名。封条能发现改过的数字，挡不住存心造假的人。
- 干净的副本不是沙箱，检查照样用你的权限运行，你能读的文件它都能读。在 Windows 上，检查在后台启动的程序可能会继续运行。
- 找被削弱的测试，用的是简单的规则，只认 JavaScript、TypeScript、Python、Go 和 Rust，不保证全都找到。
- 测试的数目只认 node:test、vitest、jest、pytest、go test 和 cargo test 的输出；别的工具只印通过或没过。
- 分步流程里每一段都由另一家检查，最后的整体验收目前和主要作者是同一家。
- 集群还没有用真实的模型跑过任务，更没有跑过这么大的。用写好的回答跑过 2,000 个成员：这说明程序带得动，不说明模型做得好。
- 能有多少成员，不等于同时有多少在做。默认同时 8 个，其中 Claude Code 和 Codex 各不超过 3 个，其余的在等。改动一次只检查一处，检查要 30 秒的话，一分钟大约落地两处。
- 集群的告警漏得很多。自检里埋了 80 处我们自己编的问题，程序抓到 39 处。没有告警，不等于没有问题。
- 集群里的每处改动可以先给另一家公司的模型看过，但得接上两家；只接一家，就没有这一步。选了这一步又看不成的时候，要你点头才会落地。
- 集群里的 Codex 能读到项目以外的文件，也包括密钥。每种成员能碰到什么，见[安全](SECURITY.md)。
- 只在 Windows 上实际用过。Linux 上只有 GitHub 的检查在跑，macOS 没有试过。
- “评审”和“过程”两页，还有一部分设置，只有中文。

## 也许更适合你的

只想给改动留一份测试证据，可以看 [trustbut](https://github.com/isAlmogK/trustbut)。想自己并排开几个编程助手，各在各的工作树里，亲自看着它们、亲自挑结果，可以看 [Orca](https://github.com/stablyai/orca) 或 [Parallel Code](https://github.com/johannesjo/parallel-code)，它们能接的命令行助手比这里多。

## 文档

[配置](docs/CONFIGURATION.md) · [扩展](docs/EXTENDING.md) · [结构](ARCHITECTURE.md) · [安全](SECURITY.md) · [更新记录](CHANGELOG.md) · [参与](CONTRIBUTING.md)

[MIT](LICENSE) 许可证。
