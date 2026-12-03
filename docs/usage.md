# 使用本地 MVP

第一次体验请走[隔离验收旅程](../demo/README.md)。以下用法进入真实项目，沿用当前用户配置和模型，可能消耗额度。使用可信项目与本机账号。产品以 OMP 19.2.1 和 Windows x64 为验证基线。

## 启动

按[运行环境](runtime.md)准备独立依赖。每个 PowerShell 7 窗口都可从仓库根目录定义同样的入口。

```powershell
$osa = (Resolve-Path .\scripts\osa.ps1).Path
& $osa help
& $osa project music 'E:\path\to\your-project'
& $osa router
```

请将示例路径换成实际目录。默认本地库为用户目录下 `.omp-super-agent/osa.sqlite`。可在所有相关终端指定相同的 `OSA_HOME`。它应放在项目外的本地磁盘。使用其他兼容 OMP 安装时，可将 `OSA_OMP_CLI` 指向其 `dist/cli.js`。不要同时运行使用不同存储版本的进程。

- **完整模式** 通过启动器打开 Router 和 Worker。它显式加载同一扩展包、角色规则、Skill、只读临时助手和工单工具。无需全局安装扩展。
- **手动模式** 日常 OMP 可用 `--extension <本仓库绝对路径>/index.ts` 加载命令，输入 `/osa router` 后启用总览。普通会话保留原工具，不自动消费工单。需要模型参与协调时用完整模式。
- **脚本模式** PowerShell 中用 `& $osa list`。终端内用 `/osa list`。长文本优先通过 CLI 的 `操作名 -` 传入 UTF-8 JSON。成功输出 JSON，错误写入标准错误并返回非零退出码。

分发包也可以解压后从任意位置直接运行 `bun <解压目录>/bin/osa.mjs`。这时应准备独立 Bun 和 OMP，并设置 `OSA_OMP_CLI`。验收脚本、完整设计史和演示使用源码检出。

## 一张工单的操作

| 想做什么 | 在 Router 输入 | 说明 |
| --- | --- | --- |
| 登记工作 | `/osa new music 调查布局，先给预览` | 默认只读，保存原话。也可以请 Router 模型为明确请求建单 |
| 查状态 | `/osa list`、`/osa show T1` | 编号以实际返回为准。区分工单阶段、会话占用和下一步 |
| 打开 | `/osa open T1` | 显示定位或启动提示。离线时另开 PowerShell 运行 `& $osa worker T1`。在线时切回已有窗口 |
| 明确文件范围 | `/osa grant T1 src/layout.txt` | 每次允许创建或整份覆盖一个文件。先核对项目目录和原文件。需扩大授权时先结束或暂停在途工作 |
| 交办 | `/osa run T1` | 进入持久队列，在线 Worker 空闲时处理。也可先排队后打开 |
| 给反馈 | `/osa feedback T1 保留底栏` | 待答时只记录。待验收时撤下当前版，再用 run 发起返工 |
| 直接回答 | `/osa answer T1 Q7 选择全屏` | 也可在 T1 终端执行。用当前问题编号。普通聊天不会解除等待 |
| 先预览答案 | `/osa propose T1 选择全屏` | 按显示的候选编号确认，例如 `/osa confirm T1 Q7.2`。改选后旧编号失效 |
| 收紧、暂停、停止 | `/osa restrict T1`、`/osa pause T1`、`/osa stop T1` | 分别撤销写入、暂停推进、停止工单。停止后还要退出原窗口并核对占用 |
| 查交付与验收 | `/osa show T1`、`/osa accept T1 V2` | 阅读实际差异、报告和检查记录。验收不触发合并、发布或清理 |
| 找回历史 | `/osa history T1`、`/osa transcript T1` | 前者显示工单事件，后者读取当前绑定会话最近 30 条文本。已结束工单继续工作前先 `/osa reopen T1` |

Worker 可以在原生会话中直接讨论。需要同步给 Router 的决定、范围和反馈请用工单命令明确记录。模型通过 `osa_work` 提问、留进度、受控写入和报告。临时研究可交给只读 `osa-scout`。临时任务失败先核对副作用，再决定是否重做。

如果 Worker 回合结束但没有结构化结果，查看 `/osa inspect T1`。系统会保留不确定动作。先退出 Worker，再按[恢复步骤](releases/m3/README.md)核实写者、补记结果、保持暂停或批准重试。会话文件损坏时，按当前版本和成果摘要批准接续。原问题与限制保留。

## 项目和个人偏好

Git 项目默认使用独立 worktree。未提交内容不会自动复制过去，基线不明确时会提示。可以按项目设置后续工单的分支前缀、基线与交付说明，或在开单时明确使用已有目录。下列例子仅演示语法。

```powershell
'{"project":"music","branchPrefix":"task/","guide":"先交本地差异和检查记录"}' | & $osa project.settings -
'{"project":"music","goal":"只做调查","mode":"existing","investigation":true}' | & $osa create -
& $osa prepare T1
& $osa policy.show T1
```

- 个人主干可选 existing，非 Git 成果可选 research。更改默认值不会搬迁已有目录。项目说明用来指导协作。提交、测试命令、MR、合并和清理由操作者按项目约定处理。详见[工作目录](releases/m3/workspace.md)。
- 用 [policy.preview、apply 和 undo](releases/m4/policy.md)调整个人、项目、个人在项目中的偏好或单张工单。采用 plan 时先让 Worker 通过 progress 留方案，核对后运行 `/osa approve-plan T1 工单记录版本`，文件仍需单独授权。
- 不接外部平台也能走完本地流程。接入时使用[消息契约与示例](releases/m4/listener.md)。Listener 验明来源后投递，明确请求可创建并排队。离线自动打开终端由独立启动者按 `wakeCandidate` 提示另行决定。首版不提供常驻启动服务。

## 使用边界

本版面向单机可信操作者。共享账号下的偏好名只区分配置。工单工具约束本包发起的操作，无法隔离任意第三方扩展、用户手动修改和已在执行的外部动作。受控写入只支持已有父目录内的普通 UTF-8 文本文件，单次最多 1 MiB。真实项目请检查工作目录和现有修改，先用可恢复的副本试用。写入途中崩溃时文件可能不完整。

0.4.0 对模型连接使用 OMP 自身的重试行为。业务动作结果不明时进入人工核对。普通对话、模型输出和转发内容都不会自动成为程序认可的授权。请使用明确的工单操作记录决定或撤权。专用 Worker 只接受本单操作；切换工单请使用另一个终端。

关闭模型、关闭终端、停止工单和删除数据是不同操作。正常退出请用 `/quit`。不要为解除未知占用直接改库。升级前退出所有相关进程，备份工单库、原生会话和工作目录。
