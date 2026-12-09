# 本机 Web 工单工作台

**B009 · 本机工作台。** 日常交办、查看结果、回复和验收可以从浏览器完成。Worker 继续使用 OMP，工单、授权、队列和历史由同一套 OSA 操作保存。 [启动与使用](usage.md#本机-web-工作台)

## 第一版界面

| 区域 | 用户可以做什么 |
| --- | --- |
| 交办 | 选项目，在同一个文本框写目标和验收条件。提交后显示 Router 受理状态和工单号。拆单时在原请求下显示各自目标。 |
| 工单看板 | 按项目筛选四列 Kanban。卡片显示工单号、最新进度和下一步，点击打开详情。 |
| 工单详情 | 按时间查看反馈、Worker 报告和验证结果。附件只添加到选中的工单，列表显示名称、来源和大小。明确区分答复当前问题、补充反馈、继续执行和验收当前版本。提供打开原生 OMP 会话的按钮。 |
| 设置 | 从顶部菜单进入。项目设置集中管理权限、工作目录和派工规则，个人设置管理通知。 |

### 工单看板

参考 Plane 的按状态分列和卡片布局。点击卡片打开工单详情，回到总览时保留当前项目筛选。窄屏可按状态筛选查看单列。工作台内的提醒定位工单详情，从详情打开原生 OMP 会话继续对话。 [Plane Board layout](https://docs.plane.so/core-concepts/issues/layouts#board-layout)

| 列 | 进入条件 |
| --- | --- |
| 排队 | 已排队等待 Worker。仅登记的工单显示「待派工」标记。 |
| 执行中 | Worker 正在启动或运行。 |
| 待我处理 | 待答、待验收、暂停或需核对，卡片标出下一步。 |
| 已完成 | 已验收的工单。已停止工单可用筛选查看。 |

工单操作生效后自动移列。首版在工单详情中答复、继续和验收。

### 统一设置

顶部「设置」下有「项目」和「个人」。选择项目后，在「项目权限」查看和修改写入范围、只读资料目录及具名验证命令。同一项目的工作目录与派工规则使用相邻页面，个人通知放在「个人」。

项目权限页显示项目默认配置。保存权限收紧后显示受影响的工单，新增授权用于新工单，旧单可从工单详情明确采用。工单详情显示本单的实际生效权限和来源，并提供进入对应项目设置的链接。

## 与现有运行方式接合

```mermaid
flowchart LR
    UI[浏览器交办和工单页] --> Web[本机 Web 进程]
    Web --> Router[OMP Router]
    Router --> Store[OSA 工单操作与 SQLite]
    Web --> Store
    Store --> Worker[本机调度与 OMP Worker]
    Worker --> Store
    Worker --> Session[原 OMP 会话记录]
    Session --> Web
```

浏览器用小范围请求访问 OSA 工单操作。提交时先保存原文与浏览器请求 ID，断线或刷新后可在原标签页沿用 ID 重试。工作台用 RPC 打开只处理本次请求的 OMP Router。Router 共用工单创建和派工事务，数据库保存工单号和原请求回执。启动、目录互斥、派工占用、暂停和验收继续由工单操作管理。

第一版以状态快照和短轮询更新列表、详情及进度。在网页内提交答复或返工由现有工单输入流程消费。完整自由对话先打开原生 OMP。实现网页内对话时，托管原 Worker 的 OMP RPC 连接。网页用 POST 提交输入，用 SSE 接收输出和状态。断线后按事件序号补读并核对当前快照。已有原生进程占用时，网页仍可查看历史并定位原会话。[OMP RPC](https://github.com/can1357/oh-my-pi/blob/v19.2.1/docs/rpc.md) · [浏览器 SSE](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)

首版监听 `127.0.0.1`，由本机启动器打开浏览器并建立本机登录会话。校验 Host、Origin 与会话身份，浏览器请求只能映射到明确开放的工单操作。同一账号运行的本机服务属于信任范围。工单列表和历史只展示必要的字段，过滤租约令牌、内部派工消息及命令参数。项目权限设置页单独编辑固定参数，保存校验配置版本和 B018 权限规则。历史按会话和工单 ID 分页读取。

## 实现与后续

| 库 | 用在哪里 |
| --- | --- |
| **Bun + Hono** | 沿用现有 Bun 环境。Hono 负责路由和本机会话中间件。网页聊天需要流式更新时可用 `streamSSE`。 [Hono 在 Bun 中运行](https://hono.dev/docs/getting-started/bun) · [Hono 流式助手](https://hono.dev/docs/helpers/streaming) |
| **Vite + React** | 用于交办表单、Kanban 看板和设置页面。 [Vite](https://vite.dev/guide/) |
| **react-markdown** | 渲染交付和会话文本，关闭原始 HTML，限制链接和附件的打开目标。 [react-markdown](https://github.com/remarkjs/react-markdown) |

旧 DSH 工作台可参考状态筛选、会话详情和需人决定的提示。其组件直接依赖 DSH 的数据和操作模型，当前界面使用 OSA 自己的工单视图。完整 Web 终端需要额外的 PTY 输入和生命周期控制，只有确实需要复用 OMP 全部键盘交互时才评估 xterm.js。[xterm.js 集成安全](https://xtermjs.org/docs/guides/security/)

## 首版验收

1. 浏览器提交一次任务，连续点击或断线重试返回同一批工单。关掉页面后，Worker 仍继续并交付。
2. 看板列随后台状态和已提交的工单操作更新。卡片能打开最近进度、版本、权限来源和验证结果。网页答复匹配当前问题。
3. 打开原生 OMP 后读到原会话，追问一轮并回网页看到后续内容。网页内自由聊天用同一场景单独验收。
4. 从顶部设置选择项目并调整项目权限。回到详情可核对本单有效权限，确认授权的 PoC 能跑、收紧后下一次操作被拒绝，待核对状态仍可见。

### 复跑

在 Windows 上完成[运行环境初始化](runtime.md)，使用本机 Chrome 或 Edge。需要指定 Chromium 路径时设置 `CHROME_PATH`。验收在临时 Git 仓库和工单库上运行，用回环脚本模型驱动真实 OMP，无需个人模型账号。

```powershell
npm.cmd ci
npm.cmd run web:build
& .\.runtime\node_modules\bun\bin\bun.exe test ./test
& .\.runtime\node_modules\bun\bin\bun.exe test/workbench-browser.mjs
```
