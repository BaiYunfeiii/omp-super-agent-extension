# 本机 Web 工单工作台

**B009 工作台与 B019 Gateway。** 一次启动 `osa web` 即可使用看板、设置、网页终端和可选的 HTTP 收件。[启动与使用](usage.md#本机-web-工作台)

## 第一版界面

| 区域 | 用户可以做什么 |
| --- | --- |
| 交办 | 选项目，在同一个文本框写目标和验收条件。提交后显示 Router 受理状态和工单号。拆单时在原请求下显示各自目标。 |
| 工单看板 | 按项目筛选四列 Kanban。卡片显示工单号、最新进度和下一步，点击打开详情。 |
| 工单详情 | 查看反馈、报告、验证结果和附件。可答复、补充反馈、继续执行或验收。「打开网页终端」托管原会话，「打开原生 OMP」在本机窗口接入或恢复。 |
| 设置 | 从顶部菜单进入。项目设置集中管理权限、工作目录和派工规则，个人设置管理通知。 |

### 工单看板

参考 Plane 的按状态分列和卡片布局。点击卡片打开工单详情，回到总览时保留当前项目筛选。窄屏可按状态筛选查看单列。工作台内的提醒定位工单详情，可在网页或本机继续对话。 [Plane Board layout](https://docs.plane.so/core-concepts/issues/layouts#board-layout)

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
    Adapter[本机适配器] -->|POST /inbox| Web
    Store --> Worker[独立派工进程与 RPC Worker]
    Web <-->|鉴权管道| Host[独立 PTY 宿主]
    CLI[本机终端] <--> Host
    Host <--> TUI[原生 OMP Worker]
    TUI --> Store
    TUI --> Session
    Worker --> Store
    Worker --> Session[原 OMP 会话记录]
    Session --> Web
```

浏览器用小范围请求访问 OSA 工单操作。提交时先保存原文与浏览器请求 ID，断线或刷新后可在原标签页沿用 ID 重试。工作台用 RPC 打开只处理本次请求的 OMP Router。Router 共用工单创建和派工事务，数据库保存工单号和原请求回执。启动、目录互斥、派工占用、暂停和验收继续由工单操作管理。

列表和详情使用短轮询。答复、暂停和返工走结构化工单操作。自由对话通过 WebSocket 接入原生终端。Bun 在升级连接前单独校验 Host、Origin 和登录身份。Node.js 需在 PATH 中，宿主使用 node-pty 和 xterm.js 维护画面。输入权由宿主统一分配。[架构取舍](architecture.md#d12-独立持有交互终端共用工单占用) · [xterm.js 集成安全](https://xtermjs.org/docs/guides/security/)

只监听 `127.0.0.1`。终端能执行原生 OMP 键盘命令，具有本机账号的交互能力。B018 约束 Worker 工具，无法隔离同账号程序。请保护状态目录、登录链接和终端内容，避免端口转发或公开代理。

## 断线与恢复

| 情况 | 处理 |
| --- | --- |
| 只关闭页面 | 再打开同一工单的网页终端。宿主在内存保留当前画面和最多 300 行回滚，按顺序补后续输出。 |
| 工作台关闭或崩溃 | 重新运行 `osa web`，用新的登录链接打开原工单。按需核对宿主身份并接回。旧登录失效。 |
| 宿主正常退出，已释放占用 | 仍符合条件的未领取工作可重新派工。手动打开时按原会话 ID 恢复历史。宿主退出后不保留屏幕录像。 |
| RPC 或独立原生窗口在线 | 从原窗口继续或等待释放。网页无法接管这种进程。 |
| 租约、心跳、进程或管道身份无法确认 | 拒绝另起写者。重启工作台检查到启动器已退出时保留占用，将执行中动作转为待核对。按[恢复流程](releases/m3/README.md)分别处理释放与动作结果。 |

键入后断线，先查看画面和历史再决定是否重输。键盘输入没有 HTTP 回执。机器重启后无法接回原进程。

## 本机 HTTP 收件

默认关闭。需要固定地址时运行 `osa web --port 8787`。先按 [Listener 契约](releases/m4/listener.md)登记项目、来源、空间和操作者。适配器负责核实平台身份，持有某来源的密钥即可代表该来源提交事件。

1. 为每个来源生成独立随机令牌，建议用 32 个随机字节的 base64url 表示。适配器保管原文。对令牌字符串的 UTF-8 字节计算 SHA-256。
2. 在状态目录（默认 `~/.omp-super-agent`，可用 `OSA_HOME` 指定）的 `http-inbox.json` 保存数组，例如 `[{"source":"demo-im","sha256":"替换为64位小写十六进制摘要"}]`。每次投递重新读取，删除对应项即可撤销。
3. 向 `http://127.0.0.1:8787/inbox` 发送 POST，带 `Authorization: Bearer <令牌>` 和 `Content-Type: application/json`。接口拒绝带 Origin 的浏览器请求。以下示例沿用已登记的 demo-im。

```json
{"version":1,"source":"demo-im","space":"group","thread":"returns","eventId":"m1","actor":{"id":"me","kind":"person"},"kind":"request","text":"调查退货原因"}
```

同一来源、空间和事件 ID 只提交一次。超时或 503 可原样重试，检查 `receiptId`、`duplicate` 和业务 `status`。相同标识不同内容返回 409。修改或补充使用新事件 ID。对已绑定线程可传 `feedback`、带当前问题编号的 `answer`、`pause` 等。收件成功只说明处置已记录。

在线 Worker 空闲时领取。已有委托沿用自动派工。普通 Listener 单默认手动启动，`wake=explicit` 可为明确新请求或有效答复的对应动作唤醒后台。重启会扫描仍符合条件的队列。已有项目授权仍生效，外部消息无法扩大授权或解除人工暂停。此入口不负责平台登录、补读或外发。

## 首版验收

1. 浏览器提交一次任务，连续点击或断线重试返回同一批工单。关掉页面后，Worker 仍继续并交付。
2. 看板列随后台状态和已提交的工单操作更新。卡片能打开最近进度、版本、权限来源和验证结果。网页答复匹配当前问题。
3. 网页终端执行耗时任务时强杀工作台，检查离线进展、原 PID、会话 ID、画面和后续输入，再与本机交接控制权。
4. 从顶部设置选择项目并调整项目权限。回到详情可核对本单有效权限，确认授权的 PoC 能跑、收紧后下一次操作被拒绝，待核对状态仍可见。

### Gateway 验收记录

2026-12-10 在 Windows x64、Node 22.20.0、Bun 1.4.4 和 OMP 19.2.1 上验证。前端构建成功，启用目录联接检查后 27 个文件的 131 项测试全部通过。以下两项真实 OMP 验收另行运行，使用临时项目和本机脚本模型，未接入真实外部消息平台。

- [浏览器验收](../test/workbench-browser.mjs)在 OMP 等待回复时强杀工作台，确认回复在停机期间写入原历史。重启后核对 Worker PID、启动器 PID 和会话 ID，读取原画面并继续追问。网页与本机交接输入、关闭页面再打开、正常退出后恢复原 ID 和停止工单释放均通过。
- [宿主测试](../test/pty-host.test.mjs)和[客户端测试](../test/terminal-client.test.mjs)覆盖只读输入、尺寸、挑战重放、错误凭据、进程不符、心跳超时和旧占用失效。首轮发现 Windows 在启动器退出后可能保留 ConPTY 句柄。宿主增加退出检查，复测可释放临时目录。
- [HTTP 实测](../test/http-inbox-live.mjs)验证强杀工作台后后台 RPC 仍提出问题并正常退出。重启后重复请求命中原回执，答复唤醒新进程，沿用原会话交付。[收件测试](../test/http-inbox.test.mjs)覆盖并发重试、异载荷冲突、忙时排队、暂停、撤权和启动失败重试。

### 复跑

在 Windows 上完成[运行环境初始化](runtime.md)，使用本机 Chrome 或 Edge。需要指定 Chromium 路径时设置 `CHROME_PATH`。验收在临时 Git 仓库和工单库上运行，用回环脚本模型驱动真实 OMP，无需个人模型账号。

```powershell
npm.cmd ci
npm.cmd run web:build
# Windows 若允许在临时目录创建目录联接，可启用额外的越界路径检查
$env:OSA_TEST_LINKS = '1'
& .\.runtime\node_modules\bun\bin\bun.exe test ./test
& .\.runtime\node_modules\bun\bin\bun.exe test/workbench-browser.mjs
& .\.runtime\node_modules\bun\bin\bun.exe test/http-inbox-live.mjs
```
