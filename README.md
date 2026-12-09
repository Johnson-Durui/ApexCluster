<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/apexcluster-logo-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/apexcluster-logo.svg" />
  <img src="docs/images/apexcluster-logo.svg" alt="ApexCluster Logo" width="96" />
</picture>

# ApexCluster v2.0

### 本地优先的多厂商 Agent 指挥操作系统 · Local-First Multi-Lab Agent Command OS

**6 大前沿实验室（18 精确模型） · Fabel 可视化编排 · Git Worktree 并行隔离 · 五大融合工作台（拓扑 / Diff 审查 / 终端 / 实时预览 / 6-Lab 记忆矩阵）· `Ctrl/⌘+K` 极速调度 · 零云端锁定**

<p>
  <a href="https://johnson-durui.github.io/ApexCluster/"><strong>▶ 在线交互演示</strong></a> ·
  <a href="README.md"><strong>中文</strong></a> ·
  <a href="README.en.md">English</a> ·
  <a href="ARCHITECTURE.md">架构设计</a> ·
  <a href="apex.yaml"><code>apex.yaml</code></a> ·
  <a href="docs/CONFIGURATION.md">配置指南</a> ·
  <a href="SECURITY.md">安全模型</a> ·
  <a href="CHANGELOG.md">更新日志</a>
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

[![ApexCluster v2.0 Obsidian Nocturne 旗舰工作台](docs/images/apex-v2-dark-workbench.png)](https://johnson-durui.github.io/ApexCluster/)

**[▶ 立即打开 v2.0 在线交互演示（零后端、免 API Key） →](https://johnson-durui.github.io/ApexCluster/)** &nbsp;|&nbsp; **[试用演示交付的 RoomDesk 应用 →](https://johnson-durui.github.io/ApexCluster/demo-project/)**

</div>

---

## 为什么是 ApexCluster v2.0？

大多数 AI 编程工具停留在**单厂商聊天框**或**单 Agent 终端套壳**阶段：遇到复杂架构要手工切模型、缺一个 API Key 就全盘罢工、代码审查靠眼睛翻终端、多 Agent 之间没有跨厂商制衡与共享记忆。

**ApexCluster v2.0** 将其升级为一套完整的 **本地优先、程序掌权、跨六大前沿实验室协同的 Agent 指挥操作系统（Command OS）**：

- **Obsidian Nocturne（默认暗夜）+ Command Deck Porcelain（瓷白浅色）+ 中/英双语一键切换**：克制的单色静音边框、圆角细线工作台卡片、`color-mix()` 语义高亮与双主题 WCAG ≥ 4.5:1 对比度。
- **五大无缝切换工作台（5-Surface Split Workbench）**：同一屏幕右侧一键切换 **拓扑观测（Observatory） · 代码审查（Diff Review） · 流式终端（Terminal） · 实时预览（Live Preview） · 6-Lab 矩阵与共享记忆（Arena & Memory）**，配合 6 套任务布局预设与 `Alt+A` 全屏缩放。
- **浏览器原生目录选择 + Git Worktree 并行隔离 + 一键兼容 `orca.yaml`**：`npm start` 浏览器模式直接可视化浏览本机盘符与目录、一键创建/切换/清理隔离 Git Worktree，自动识别 `apex.yaml`、`orca.yaml`、`.cursorrules`、`AGENTS.md`、`CLAUDE.md` 与 `devcontainer.json`。
- **6 大前沿实验室统一调度，缺模型照样用**：原生协同 **Anthropic · OpenAI · Google · xAI · DeepSeek · Meta** 共 18 个钉死模型；支持本机 **Claude Code / Codex CLI** 订阅免 Key 启动与 BYOK API，仅有 1 个模型也能跑通完整任务。
- **程序掌权而非大模型口头承诺**：严格加权委派（`4 → 3 → 2 → 1`）、跨厂商家族互审与独立验收、`CONTRACT.json` 契约门控、无损上下文轮换、不可变 `sha256` Docker 沙箱与零密钥泄露防线。

---

## v2.0 全景视觉预览

以下截图均在本地真实 ApexCluster v2.0 后端 + 真实 Git 仓库环境下实时捕获：

| | |
|---|---|
| [![Diff Review 双栏审查与行级批注](docs/images/apex-v2-diff-review.png)](docs/images/apex-v2-diff-review.png)<br>**交互式 Diff Review & 跨 Lab 批注**：支持 Unified / Split 双栏视图、文件树探索、行号框选内联 `DiffCommentCard`，一键发送至对话或**发起跨 Lab 深度评审** | [![流式终端与 6-Lab 共享记忆](docs/images/apex-v2-terminal-arena.png)](docs/images/apex-v2-terminal-arena.png)<br>**流式 ANSI 终端 & 6-Lab 共享记忆**：多标签终端内置 **OSC 7501** 实时状态感知与 `apex.yaml`/`orca.yaml` 快捷脚本芯片；支持全实验室共享 `SOUL.md` / `MEMORY.md` |
| [![Ctrl+K 极速跳转调度与 10 秒向导](docs/images/apex-v2-command-palette.png)](docs/images/apex-v2-command-palette.png)<br>**`Ctrl/⌘+K` 全域调度面板**：毫秒级检索 Session Vault（历史会话/消息/Skills）、切换工作台与布局，支持 `> route:`、`> fabel:`、`@grokbot`、`@muse` 直接派发 | [![瓷白浅色模式与 7 分类设置工作台](docs/images/apex-v2-light-settings.png)](docs/images/apex-v2-light-settings.png)<br>**Porcelain 浅色主题 & 7 分类设置中心**：左侧导航清晰收纳 6-Lab 密钥、场景路由、Worktree、Bot 一键部署、14 开源 Skills、多模态媒体引擎与外观快捷键 |

<details>
<summary><strong>查看在线交互演示流程（RoomDesk 会议室预约应用全链路交付）</strong></summary>

<br/>

[![在线演示：一个需求从架构到交付的完整流水线](docs/images/walkthrough.gif)](https://johnson-durui.github.io/ApexCluster/)

在线演示运行本仓库真实的 **React 19 ApexCluster v2.0 前端**（零后端、免 API Key，完整模拟 Git Worktree、Diff 审查、ANSI 终端、共享记忆、Session Vault、`Ctrl+K` 面板与 RoomDesk 完整 4 阶段交付链路）。本地启动同一份演示：

```sh
npm ci --prefix web && npm --prefix web run dev:demo   # http://localhost:5180
```

</details>

---

## 架构级能力对比

| 能力维度 | 单 Agent 终端壳（如 Orca 类 Electron 套壳） | 单厂商 IDE Agent | **ApexCluster v2.0** |
| :--- | :--- | :--- | :--- |
| **多厂商协同与制衡** | 手动在不同标签页里开多个独立 CLI，彼此零协同 | 锁定单一模型家族，自写自审 | **6 大前沿实验室原生编排**（Anthropic / OpenAI / Google / xAI / DeepSeek / Meta），强制跨厂商互审与独立验收 |
| **任务路由与 DAG 编排** | 人工判断用哪个 Agent | 单线程对话循环 | **自动场景路由**（`claudedesign` / `astra6.2max + claude science`）+ **Fabel 可视化 DAG 编排** + 实时光纤拓扑观测 |
| **Git Worktree 与审查闭环** | 支持 Worktree、终端与 Diff 批注 | Diff 仅绑定单编辑器，无跨厂评审 | **Worktree 隔离 + Unified/Split Diff + 行级批注一键「跨 Lab 深度评审」** + 一键自动识别 `orca.yaml` / `.cursorrules` / `devcontainer.json` |
| **终端与本地预览联动** | 内置终端 + OSC 状态提示 | 终端输出与设计改稿割裂 | **ANSI/OSC 7501 流式终端 + 端口自动发现 + 响应式本地预览 +「Design Note → Claude Design / Muse」一键改稿闭环** |
| **跨实验室共享记忆** | 各自 CLI 独立上下文文件 | 仅服务单一厂商插件 | **统一 `SOUL.md` & `MEMORY.md` 跨 6-Lab + GrokBot + Muse 共享编辑** + 全文 **Session Vault** 检索 |
| **部署架构与隐私边界** | 重型桌面安装包，依赖宿主终端环境 | 强制云端账号与遥测 | **Web-First + 便携桌面双形态**（仅监听 `127.0.0.1`），支持本地订阅免 Key + BYOK + 不可变 Docker 沙箱，零云端强制登录 |
| **成本控制与多模态** | 无自动防重复与多模态引擎 | 按用量直扣 | **小模型守卫**（重复问题自动拦截 + 寒暄直答省 Token）+ **GPT Image 2.6 & 4 大视频生成引擎** + 预算硬护栏 |

---

## 五大核心工作台（5-Surface Workbench）

1. **拓扑观测（Observatory）**：实时光纤流动画呈现主控拆解、席位派发、决策管道（架构 → 关卡 A → 实现 → 独立验收 → 关卡 B）、推理档位仪表与上下文窗口水位。
2. **交互式代码审查（Diff Review）**：支持 **Changes（Git 状态/增量）** 与 **Files（项目文件树）** 双模式、**Unified / Split** 双栏切换；点击行号或 `Shift+点击` 框选多行弹出 `DiffCommentCard`（支持 Bug / Refactor / Security / Perf / Style 标签），一键 **「发送批注到对话」** 或 **「发起跨 Lab 深度评审」**。
3. **工作区流式终端（Terminal）**：多标签隔离终端（自动剥离全部 `*_API_KEY` 环境变量）、纯 React 安全 ANSI 色彩渲染、**OSC 7501** 实时状态指示灯（`working` / `needs-you` / `idle`）、`↑/↓` 历史记录与 `apex.yaml` / `orca.yaml` 自动脚本芯片。
4. **嵌入式实时预览（Live Preview）**：通过 `GET /api/workspaces/ports` 自动发现本机监听端口（Vite/Next/React Dev Server、GrokBot `:18782`、Muse `:18783`、Document Worker `:18781`），支持桌面 / 平板（768px）/ 手机（390px）视口切换与底部 **Design Note** 视觉反馈条（捕获 URL + 视口 + 选择器意见直发 Claude Design 或 `@Muse`）。
5. **6-Lab 矩阵 · 共享记忆 · Session Vault（Arena & Memory）**：一屏查看 6 大实验室实时在线态、注意力计数与费用估算；并排对比各席位输出；在线编辑与实时预览跨实验室共享的 **`SOUL.md`** 与 **`MEMORY.md`**（`Ctrl+S` 保存）；全文检索所有历史会话、消息片段与 14 个内置 Skills。

此外，所有助手最终回复已全面升级为 **安全 GFM + 延迟加载 Mermaid 渲染器**（支持对齐表格、任务清单、Callout 警示块、语法着色与一键复制代码块、Diff 红绿着色、DOMPurify/DOMParser 严格清洗的 Mermaid 架构图，全程零 `dangerouslySetInnerHTML`）。

---

## 最佳模型工作流、六大实验室与工程护栏

> **产品经理独立可用（架构层直出 PRD 与原型）**：输入原始想法，架构层并行完成澄清、多维发散、跨厂互审与可运行 `demo/` 原型，在 **关卡 A** 冻结 `PRD.md` + `ARCHITECTURE.md` + `DEV_GUIDE.md` + `CONTRACT.json`；需要研发落地时确认关卡 A 即可进入跨厂商隔离实现与独立验收。

```mermaid
flowchart TD
    subgraph Arch["架构层 · 产品与技术蓝图（直出 PRD 与交互原型，PM 可直接签收）"]
        direction LR
        A1("1. 需求澄清<br/>Fable (W4)"):::archNode
        A2("2. 多维发散<br/>Carbon (W2)"):::archNode
        A3("3. 跨厂互审<br/>Astra ⇄ Opus (W3)"):::archNode
        A4("4. 原型与契约<br/>Sol demo/ · CONTRACT"):::archNode
        GA{{"◆ 关卡 A 冻结"}}:::gateA
        A1 --> A2 & A3 --> A4 --> GA
    end

    subgraph Impl["实现层 · 跨厂商三权分立交付（Worktree / Docker 沙箱实证）"]
        direction LR
        I1("5. 里程碑互签<br/>Sol ⇄ Opus DAG"):::implNode
        I2("6. 隔离并行实现<br/>Sol 主区 + Opus 候选"):::implNode
        I3("4×64 并发算力池<br/>Grok · Hydrogen · DeepSeek"):::implNode
        I4("7-9. 互审 · 集成 · 验收<br/>Docker · Sol · Astra"):::implNode
        GB{{"◆ 关卡 B 交付<br/>TRACE 溯源"}}:::gateB
        I1 --> I2 & I3 --> I4 --> GB
    end

    Arch ==>|"confirm 确认进入实现层"| Impl

    classDef archNode fill:#171b26,stroke:#6366f1,stroke-width:1.4px,color:#f8fafc
    classDef implNode fill:#171b26,stroke:#10b981,stroke-width:1.4px,color:#f8fafc
    classDef gateA fill:#312e81,stroke:#818cf8,stroke-width:2px,color:#eef2ff
    classDef gateB fill:#064e3b,stroke:#34d399,stroke-width:2px,color:#ecfdf5
    style Arch fill:#0f172a,stroke:#6366f1,stroke-width:1.4px,color:#e2e8f0
    style Impl fill:#0b1f1a,stroke:#10b981,stroke-width:1.4px,color:#e2e8f0
```

### 5 大旗舰决策席位 + 4 大高并发算力池（Weight `4 → 3 → 2 → 1`）

| 席位 / 算力池 | 权重 | 默认旗舰模型 | 厂商家族 | 核心职责与硬权限边界 |
| :--- | :---: | :--- | :--- | :--- |
| **`claude` (Lead)** | `4` | `claude-fable-5-2` | Anthropic | 唯一用户入口、需求澄清、Fabel 快速 DAG 规划与最终交付；仅向下委派 |
| **`astra` (Secondary)** | `3` | `gpt-6.2-astra` | OpenAI | 架构可行性审查、风险修正、**跨家族独立验收**（`acceptance`, `exec`） |
| **`opus` (CrossRef)** | `3` | `claude-opus-5-5` | Anthropic | 架构互参、实现计划互签、**隔离候选实现**（`writeIsolated`）与跨厂评审 |
| **`carbon` (Ideator)** | `2` | `gemini-4-carbon` | Google | 提供多样化架构方案与盲区分析，专注发散不作裁决 |
| **`sol` (Builder)** | `2` | `gpt-6.2-sol` | OpenAI | **主工作区唯一写者与集成者**（`writeMain`, `integrate`, `exec`），构建 `demo/` |
| **`grok` / `hydrogen` / `deepseek` / `mini`** | `1` | `grok-4.7` · `gemini-4-hydrogen` · `deepseek-v4-pro` · 自适应小模型 | xAI / Google / DeepSeek / 自适应 | 最高 `64` 并发的有界工程子任务、超长上下文分析与校验算力池 |

### 智能加速生态（开箱即用 · 零强制本地 CLI 登录）

- **自动场景路由**：美术 / PPT / 网页 / UI 设计自动路由至 **`claudedesign`**；学术论文 / 文献综述 / LaTeX / 统计分析自动路由至 **`astra6.2max` + `claude science`**。
- **按任务自由配队（缺模型照样用）**：仅有 1 个、2 个或任意子集模型即可直接启动；可在输入框旁自由指定**任意可用 API 模型或本地 CLI 席位作为主 Agent**，选配 `0–16` 位协作者与读写/验收边界（会话级冻结 `FrozenChatTeam`，绝不静默降级）。
- **GrokBot & Muse 一键部署与直连**：内置加固 loopback 服务 `services/grokbot`（`:18782`）与 `services/muse`（`:18783`，Meta Muse Model API），支持 Docker Compose 或零依赖 Node 自动回退；输入框直接切换 `@GrokBot` / `@Muse` 极速直答。
- **小模型守卫（省 Token、防刷屏）**：轻量小模型（默认 `gpt-6-luna`）自动拦截重复/相似提问及子任务并提供原轮次跳转与一键绕过，寒暄与简单速问直答不唤醒重型集群。
- **14 个内置开源 Skills（`agentskills.io` 标准）**：保留原生 `document-delivery` / `source-research`，集成 12 个 MIT/Apache-2.0 高星开源 Skill（UI/UX、PPT、前端幻灯片、视觉设计、科研论文、文献综述、同行评审、LaTeX、统计分析、工作流规划、系统排障），见 [`src/chat/skills/catalog.json`](src/chat/skills/catalog.json)。
- **多模态创意引擎**：内置 **GPT Image 2.6** 图像生成与 **4 大视频生成引擎**（Veo / Sora / Kling / Runway 兼容配置），可在设置页 `#env-media` 统一管理。

---

## 30 秒快速开始

环境要求：**Node.js >= 22.12**、**Git**（运行沙箱工程流水线需运行中的 **Docker**）。

### 1. 启动 ApexCluster v2.0 指挥台（支持本地订阅 + BYOK API）

```sh
git clone https://github.com/Johnson-Durui/ApexCluster.git && cd ApexCluster
npm ci && npm ci --prefix web
npm run build:web && npm start
```

打开 **<http://127.0.0.1:5170>**（仅监听本机回环地址，绝不向前端暴露任何密钥值）：

1. 点击欢迎页 **「10 秒快速配置 / 导入 `orca.yaml`」** 查看 6-Lab 实时就绪矩阵、切换暗夜/瓷白主题与中/英语言；
2. 点击 **「绑定项目目录 / Worktree」** 直接在浏览器内浏览本机盘符、授权任意本地仓库、或一键创建隔离 **Git Worktree**（不再受限于桌面端弹窗！）；
3. 按 **`Ctrl+K` / `⌘+K`** 随时跳转历史会话、Skills、切换五大工作台或执行 `> fabel:` / `> route:` 极速派发。

### 2. 本机订阅免 API Key（Claude Code / Codex CLI）或按需配置 BYOK

```sh
# 方式 A：复用本机已登录的 Claude Code / Codex CLI 订阅（子进程自动剥离全部 *_API_KEY）
npm run probe                         # 零推理核查本地 CLI 登录状态，打开 http://127.0.0.1:5170/#/new

# 方式 B：BYOK API — 复制 .env.example 为 .env，只填入你已有的厂商 Key，零推理核验
npm run models:verify -- --provider openai --provider anthropic

# 可选：一键部署 GrokBot 与 Muse 本地回环服务
./scripts/deploy-bots.ps1 all deploy  # Windows PowerShell（macOS/Linux 用 ./scripts/deploy-bots.sh all deploy）
```

### 3. 声明式工作区配置（`apex.yaml` / 兼容 `orca.yaml`）

在你的项目根目录放置 `apex.yaml`（或直接沿用已有的 `orca.yaml` / `.cursorrules` / `AGENTS.md` / `devcontainer.json`），ApexCluster 会自动识别脚本芯片与 Worktree 复制清单：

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

### 4. 零费用离线 Docker 全链路演练 / 无头工程流水线

```sh
# 推荐第一步：脚本化 Provider（0 真实模型调用）+ 真实本地 Docker 隔离容器全链路验证
docker build -t dmw-sandbox:local docker/sandbox && npm run demo:offline

# 真实 API 流水线（支持单厂商 single-provider 至关卡 A，或全旗舰 flagship 端到端交付）
mkdir product
npm run pipeline -- --preset single-provider --requirement tests/fixtures/pipeline/todo-cli/requirement.md --workspace ./product
npm run pipeline -- --preset flagship        --requirement tests/fixtures/pipeline/todo-cli/requirement.md --workspace ./product
```

<details>
<summary><strong>查看 CLI 参数与 NDJSON 退出码说明</strong></summary>

| 参数 | 说明 |
| :--- | :--- |
| `--requirement <file>` | UTF-8 需求文件路径（必填） |
| `--workspace <directory>` | 目标产品目录（必填） |
| `--preset <name>` | 名册预设，默认为 `flagship`（可选 `single-provider` 或自定义名册） |
| `--auto` | 自动通过澄清与关卡 A/B；不传时在交互终端接受 `confirm`、`revise` 或 `cancel` |

退出码（NDJSON 逐行输出）：`0` 完成 · `2` 参数/路径无效 · `3` 取消或非交互遇到人工关卡 · `4` 运行失败/停滞 · `5` 配置、模型证明或沙箱不可用。

</details>

---

## 仓库结构、质量验证与 ⭐ Star 涨势

```text
├── apex.yaml        # v2.0 声明式工作区与 Worktree 配置示例（自动兼容 orca.yaml / .cursorrules / devcontainer）
├── src/
│   ├── providers/   # Anthropic Messages / OpenAI Responses & Chat (含 Meta Muse) / Google GenAI / ScriptedProvider
│   ├── chat/        # 持久化对话运行时、v2-routes (worktree / git-diff / local-picker / ports / terminal / memory / vault)、
│   │                # 场景路由、Fabel 编排、小模型守卫、Bot 管理器与 14 个内置开源 Skills
│   ├── pipeline/    # 架构集群、关卡 A/B、契约校验、里程碑 DAG、跨厂商互审、集成、独立验收与 TRACE
│   ├── exec/        # 不可变 Docker 沙箱、WSL bwrap、Windows MXC 与结构化 argv 命令回执
│   └── server/      # 仅监听 127.0.0.1 的安全本地 API（Token + Host/Origin 校验）与 SSE 实时事件流
├── web/             # React 19 + TypeScript + Vite 双主题双语 Command OS（5 大工作台 / Cmd+K / 快速向导 / 7 分类设置 / 在线演示）
├── services/        # 加固本地服务：document-worker (18781)、grokbot (18782) 与 muse (18783)
├── config/          # 18 模型精确注册表、设计/科研/Fabel/旗舰/单厂商预设与配置模板
├── docker/sandbox/  # 离线非 root 隔离执行容器定义（以及 compose.yaml / compose.bots.yaml）
├── scripts/         # 离线验证、安全扫描、便携桌面构建与一键 Bot 部署脚本
├── tests/           # 全量离线确定性前后端测试套件
└── docs/            # 配置、扩展、安全文档与 v2.0 实景截图
```

```sh
npm run check                                           # 后端 TypeScript 类型检查 + 全量测试套件
npm --prefix web run typecheck && npm --prefix web test # 前端 TypeScript 类型检查 + 完整 Vitest 测试套件
npm run build:web && npm run prepublish:scan            # 生产构建 + 敏感信息 / 本地路径 / 密钥泄露扫描
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/star-surge-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/star-surge.svg" />
    <img src="docs/images/star-surge.svg" alt="ApexCluster Star 涨势：首颗 star 之后 5 天从 0 涨到 184" width="760" />
  </picture><br/>
  <sub>首颗 star 后 5 天 0 → 184，单小时峰值 +28 · <a href="https://star-history.com/#Johnson-Durui/ApexCluster&Date">查看实时曲线 →</a></sub>
</p>

---

## 深入文档与许可证

- [ARCHITECTURE.md](ARCHITECTURE.md) — v2.0 Multi-Lab Command OS 架构、五大工作台、Worktree/OSC 7501 与双层流水线信任边界
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md) — 18 模型注册表、按任务自定义团队、预算护栏、Docker 镜像钉死与本地 CLI 模式
- [docs/EXTENDING.md](docs/EXTENDING.md) — 接入新模型、新 Provider、新席位、自定义工具与执行后端
- [SECURITY.md](SECURITY.md) — 安全模型、操作者职责、SSRF 防护与依赖审计说明
- [CHANGELOG.md](CHANGELOG.md) — 完整版本变更记录 · [English Documentation](README.en.md)

基于 [MIT](LICENSE) 协议开源。
