# Agent 工作台

**Super Agent 是工作台的协作理念。** 你和 Router 讨论目标，由多个 Worker 分别推进工单。随时可以进入具体会话，查看依据、补充要求和验收结果。底层使用 OMP，保留 `osa` 命令、原有工单库和会话历史。

## 启动本机 Web 工作台

当前仍处于试用阶段。下一版可以直接调整命令、接口、页面和存储结构，无需维持旧版兼容。已有研究报告、会话和配置单独保全。下文描述当前版本，后续取舍见[精简方案](docs/workbench.md#下一版设计提案)。

Worker 提交报告时会收到具体字段提示。同一轮第三次提交失败后停止重试，工单详情可找回草稿。[报告格式和补交步骤](docs/workbench.md#报告校验和草稿恢复)

新版调度器自动启动的 Worker 从第一轮就有独立终端。执行中点「打开网页终端」或运行 `osa worker T1` 即可接入。升级前已运行的 RPC 无法接回画面，请让旧任务和旧调度器自然退出。见[接入与升级说明](docs/workbench.md#自动派工时接入终端)。

先按[运行环境](docs/runtime.md)准备 Bun 和 OMP，再在本仓库安装和构建前端。用 PowerShell 7 启动，沿用已有的本机模型与工单库。

```powershell
npm.cmd ci
npm.cmd run web:build
.\scripts\osa.ps1 web
```

页面打开后可在 Kanban 看板上派工并查看进度。项目权限、工作目录和派工规则集中在「设置」。点开有历史的工单，选「打开网页终端」即可接续 OMP。关闭页面或重启工作台后，独立宿主继续运行。重新登录并打开同一工单即可接回。参见[使用说明](docs/usage.md#本机-web-工作台)和[可选 HTTP 收件](docs/workbench.md#本机-http-收件)。

日常直接使用自动建立的**主 Router**。看板「新建并派工」和 `osa router` 都接到它。只有需要分开讨论、限定项目或单独接收某个来源时，才需要另建 Router。到「Worker」管理执行者，到「会话管理」搜索、收藏或恢复历史对话。参见[工作台指南](docs/workbench.md)。

**已有 Listener 的升级提示。** 未指定路由的来源会跟随主 Router。新请求会调用配置的模型，先返回排队回执。仍需同步建单或不希望通过 Router 模型处理时，在「Router → 外部来源」选择直接建单，或登记 `routerId: "direct"`。升级前请先查看[收件与迁移说明](docs/workbench.md#本机-http-收件)。

**本地 MVP 0.5.0 · 等待用户验收。** 适用于 Windows x64 上的可信本机环境。验证基线为 OMP 19.2.1。未发布到包注册表。

[产品 Backlog](docs/backlog.md) · [0.5.0 改动与验收](docs/releases/0.5.0/README.md) · [完整回归记录](docs/releases/0.5.0/verification.md)

默认在重要分歧前提问。想先记录决定、稍后再做时，用 `hold-answer`。人工等待需要当前编号明确放行，技术阻塞可按新线索只读复评。升级前先退出旧版本并备份状态。

## 安装为 OMP 扩展

已有 OMP 19.2.1 时，可以直接加载本仓库的 `index.ts`。首次获取源码时，在 PowerShell 中克隆并进入仓库。

```powershell
git clone https://github.com/BaiYunfeiii/omp-super-agent-extension.git
Set-Location omp-super-agent-extension
```

在仓库根目录单次加载扩展。

```powershell
omp --extension (Resolve-Path .\index.ts).Path
```

要让扩展随 OMP 自动加载，在当前 OMP 配置目录的 `config.yml` 中加入下面的绝对路径，然后重新启动 OMP。默认配置文件是 `~/.omp/agent/config.yml`。将示例路径换成实际路径，并保留 `extensions` 中已有的条目。

```yaml
extensions:
  - 'E:/path/to/omp-super-agent-extension/index.ts'
```

在 OMP 内输入 `/osa help` 检查扩展，再用 `/osa router` 打开工单总览并手动管理工单。`omp install` 需要插件包声明 `omp.extensions` 或 `pi.extensions`，当前仓库通过源码入口加载。见 [OMP 扩展加载文档](https://github.com/can1357/oh-my-pi/blob/main/docs/extension-loading.md#inputs-to-extension-loading)。

## 启动专用 Router 和 Worker

需要模型参与协调和独立 Worker 时，使用仓库的启动器。它会加载扩展、设置角色和工具，并为 Worker 绑定对应工单。

本地运行时需要 Windows x64、PowerShell 7、Node.js 22 和 npm。首次安装需要访问 npm，或已有完整的本机 npm 缓存。在仓库根目录运行以下命令。

```powershell
.\scripts\setup-runtime.ps1
.\scripts\osa.ps1 help
```

看到 `Runtime ready` 后，仓库内 `.runtime/` 的 Bun 1.4.4、OMP 19.2.1 和原生终端模块已通过检查。缓存安装和重装选项见[运行环境](docs/runtime.md)。

### 体验隔离演示

```powershell
.\demo\start.ps1 new -Run morning
```

演示使用独立配置和本地脚本模型，无需模型账号。按[约 15 分钟的验收步骤](demo/README.md)继续，可选[离线消息旅程](demo/channels.md)。

### 接入真实项目

将示例路径换成可信项目的实际目录，再登记项目并启动 Router。

```powershell
.\scripts\osa.ps1 project my-project 'E:\path\to\your-project'
.\scripts\osa.ps1 router
```

Router 沿用当前用户的 OMP 配置。使用模型前请确保 OMP 已配置可用模型，真实模型可能产生费用。在 Router 内输入 `/osa list` 查看工单，开单和启动 Worker 的步骤见[使用手册](docs/usage.md)。模型能力、真实平台认证和外发由使用环境另行验证。

当前主干可用 `/osa run my-project 调研请求` 建单并交办。Router 按需拆单，后台 Worker 可在关闭 Router 后继续。工单交付后，桌面提醒可打开原生会话供你追问。参见[自动派工](docs/usage.md#自动派工调研)和 [B017 验收](docs/backlog.md#已完成)。

可信项目可配置 [Worker 权限和 PoC 验证命令](docs/usage.md#项目权限和-poc)。[Agent 工作台](docs/workbench.md)记录了从浏览器派工、查看与继续会话的设计。

## 迭代验收

- [0.5.0 · 谨慎提问、人工等待、偏好与提醒](docs/releases/0.5.0/README.md)
- [0.4.1 · 验收后的跟进提示](docs/releases/0.4.1/README.md)
- [M1 · 本地双工单](docs/releases/m1/README.md)
- [M2 · 决策与实施](docs/releases/m2/README.md)
- [M3 · 恢复与交付](docs/releases/m3/README.md)
- [M4 · 分层偏好、Listener 和统一回归](docs/releases/m4/README.md)

## 阅读入口

| 想了解什么 | 从这里开始 |
| --- | --- |
| 下一步做什么，哪些已完成或暂缓 | [产品 Backlog](docs/backlog.md) |
| 首版做什么，按什么顺序交付，怎样验收 | [本地 MVP](docs/mvp.md) |
| 系统怎样工作，为什么这样设计，什么情况下重新考虑 | [总体技术方案与架构决策](docs/architecture.md) |
| Router、Worker、工单、会话和授权分别指什么 | [术语](GLOSSARY.md) |
| 用户偏好、项目流程、单次授权如何组合 | [协作策略与默认值](docs/policy.md) |
| 哪些决定要先问人，如何逐步减少打扰 | [DSH 提问机制研究与个人策略建议](docs/research/human-intervention.md) |
| 消息怎样收发、进程怎样恢复、哪些条件必须由程序检查 | [通信、状态与恢复](docs/reliability.md) |
| 怎么判断产品行为符合设计 | [长期验收场景](docs/verification.md) |
| 设计原则、双评审、每轮文档回写与独立复核 | [仓库协作](AGENTS.md) |

## 技术验证记录

- [PoC 004 · 从开单到跨重启验收](docs/poc/004-workflow/README.md) 在同一扩展中验证正常恢复、离线撤权、写入后结果不明三条路径。
- [PoC 003 · 人工决策、权限与验收](docs/poc/003-human-decisions/README.md) 覆盖多入口竞争答复、同一回合收紧写入权限与交付版本变化。
- [PoC 002 · 并发接管与故障接续](docs/poc/002-worker-recovery/README.md) 覆盖目录竞争、残留写者、损坏会话接续与临时助手重派。
- [PoC 001 · 独立持久 Worker](docs/poc/001-persistent-workers/README.md) 包含双评审、实测结果、复跑入口和未决问题。
