# 本机 Web 工单工作台

**设计提案 · B009。** 让日常交办、查看结果、回复和验收从浏览器完成。Worker 继续使用 OMP，工单、授权、队列和历史由同一套 OSA 操作保存。

## 第一版界面

| 区域 | 用户可以做什么 |
| --- | --- |
| 交办 | 选项目，在同一个文本框写目标和验收条件。提交后显示 Router 受理状态和工单号。拆单时在原请求下显示各自目标。 |
| 工单列表 | 按项目筛选，先显示待我答复和待验收，再显示排队、运行、暂停及完成。每行展示最新进度和下一步。 |
| 工单详情 | 按时间查看反馈、Worker 报告和验证结果。附件只添加到选中的工单，列表显示名称、来源和大小。明确区分答复当前问题、补充反馈、继续执行和验收当前版本。提供打开原生 OMP 会话的按钮。 |
| 权限设置 | 项目中配置写入范围、只读资料目录和具名验证命令。工单详情显示实际生效的范围及其来源。权限收紧显示影响工单，旧单采用新权限是单独的操作。 |

桌面视图左侧保留工单列表，右侧打开当前工单。窄屏按列表、详情逐层打开。浏览器通知入口优先定位工单详情，原生会话入口仍可用来继续完整的 OMP 对话。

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

浏览器用小范围请求访问 OSA 工单操作。提交时先保存原文与浏览器请求 ID，断线重试沿用 ID。Router 继续决定是否拆单。现有终端命令每次生成新 ID，因此网页交办需要共用其派工逻辑并传入幂等标识。启动、目录互斥、派工占用、暂停和验收继续由工单操作管理。

第一版以状态快照和短轮询更新列表、详情及进度。在网页内提交答复或返工由现有工单输入流程消费。完整自由对话先打开原生 OMP。实现网页内对话时，托管原 Worker 的 OMP RPC 连接。网页用 POST 提交输入，用 SSE 接收输出和状态。断线后按事件序号补读并核对当前快照。已有原生进程占用时，网页仍可查看历史并定位原会话。[OMP RPC](https://github.com/can1357/oh-my-pi/blob/v19.2.1/docs/rpc.md) · [浏览器 SSE](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)

首版监听 `127.0.0.1`，由本机启动器打开浏览器并建立短期登录会话。校验 Host、Origin 与会话身份，浏览器请求只能映射到明确开放的工单操作。工单列表和历史只展示必要的字段，过滤租约令牌、内部派工消息及命令参数。项目权限设置页单独编辑固定参数，保存时按 B018 规则校验。历史按会话和工单 ID 读取，原有 CLI 查询最多返回最近 30 条文本，网页历史需要分页。

## 库与复用

| 候选 | 用在哪里 |
| --- | --- |
| **Bun + Hono** | 沿用现有 Bun 环境。Hono 负责路由、请求校验和本机会话中间件。网页聊天需要流式更新时复用 `streamSSE`。 [Hono 在 Bun 中运行](https://hono.dev/docs/getting-started/bun) · [Hono 流式助手](https://hono.dev/docs/helpers/streaming) |
| **Vite + React** | 用于交办表单、工单列表和状态按钮。原生表单足够时直接使用。对话框的键盘和焦点行为可按需交给 Radix Primitives。 [Vite](https://vite.dev/guide/) · [Radix Primitives](https://www.radix-ui.com/primitives/docs/overview/introduction) |
| **react-markdown** | 渲染交付和会话文本，关闭原始 HTML，限制链接和附件的打开目标。 [react-markdown](https://github.com/remarkjs/react-markdown) |

旧 DSH 工作台可参考状态筛选、会话详情和需人决定的提示。其组件直接依赖 DSH 的数据和操作模型，当前界面使用 OSA 自己的工单视图。完整 Web 终端需要额外的 PTY 输入和生命周期控制，只有确实需要复用 OMP 全部键盘交互时才评估 xterm.js。[xterm.js 集成安全](https://xtermjs.org/docs/guides/security/)

## 首版验收

1. 浏览器提交一次任务，连续点击或断线重试返回同一批工单。关掉页面后，Worker 仍继续并交付。
2. 打开工单可以看最近进度、版本、权限来源和验证结果。网页答复匹配当前问题，错过版本时重新加载，不向另一工单发送。
3. 打开原生 OMP 后读到原会话，追问一轮并回网页看到后续内容。网页内自由聊天用同一场景单独验收。
4. 在详情中调整项目权限。用同一工单确认授权的 PoC 能跑，收紧后下一次操作被拒绝，待核对状态仍可见。
