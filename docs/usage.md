# 使用本地 MVP

第一次体验请走[隔离验收旅程](../demo/README.md)。以下用法进入真实项目，沿用当前用户配置和模型，可能消耗额度。使用可信项目与本机账号。产品以 OMP 19.2.1 和 Windows x64 为验证基线。

## 本机 Web 工作台

产品名为 **Agent 工作台**。Super Agent 是由 Router 协调、多个 Worker 独立工作的理念。已有安装更新后重新构建前端并重启 `osa web`。升级前已运行的进程继续使用原代码，正常退出并恢复后才能使用新增的进程控制。

按[运行环境](runtime.md)准备 Bun 和 OMP。在源码仓库运行 `npm.cmd ci` 和 `npm.cmd run web:build`，再运行 `.\scripts\osa.ps1 web`。若希望手动打开，运行 `.\scripts\osa.ps1 web --no-open` 后使用终端显示的一次性本机链接。

1. 在「设置」选择项目，查看项目权限、工作目录和派工规则。首次使用可在「工作目录」登记项目名称和本机绝对目录。
2. 目标明确时，在看板点击「新建并派工」，选择项目并填写目标和验收条件。需要先讨论时，打开「Router」里的主 Router。确定后输入 `/osa run music 调研同步方案`，将 music 换成已登记的项目名。两种入口共用主会话。关联工单会出现在 Router 详情。
3. 打开「待我处理」中的工单，答复当前问题、要求返工或验收当前交付。
4. 自动派工的 Worker 绑定后，随时点「打开网页终端」查看实时画面或输入。有人连接时，回合结束后仍可追问。若已正常退出，打开会按原 ID 恢复。旧版 RPC 和单独打开的原生窗口仍需等待释放。
5. 要从本机接入已托管的终端，点「打开原生 OMP」或运行 `osa worker T1`。第一个连接可以输入，其他连接只读。先释放，再在另一端申请。网页有对应按钮，本机用 Ctrl+G。网页「断开终端」和本机 Ctrl+] 都保留进程。要结束托管，在可输入端执行 `/quit`。直接用本机命令打开离线会话仍沿用独立原生窗口。

页面关闭后，托管会话继续运行。工作台终端可用 Ctrl+C 关闭。重新启动时使用新的登录链接。看板只监听本机回环地址，项目设置和权限与终端共用同一个状态目录。[会话管理和异常恢复](workbench.md)

`osa router` 直接接入或恢复主 Router，`osa router R2` 指定其他 Router。旧版独立窗口改用 `osa router --standalone`，适合依赖原有完整本机管理命令的脚本。受管 Router 限制可用操作，项目授权和设置在工作台或本机 CLI 中管理。已有独立 Router 和普通 OMP 私人会话不会自动导入。

## 启动

按[运行环境](runtime.md)准备独立依赖。每个 PowerShell 7 窗口都可从仓库根目录定义同样的入口。

```powershell
$osa = (Resolve-Path .\scripts\osa.ps1).Path
& $osa help
& $osa project music 'E:\path\to\your-project'
& $osa router
```

请将示例路径换成实际目录。默认本地库为用户目录下 `.omp-super-agent/osa.sqlite`。可在所有相关终端指定相同的 `OSA_HOME`。它应放在项目外的本地磁盘。使用其他兼容 OMP 安装时，可将 `OSA_OMP_CLI` 指向其 `dist/cli.js`。不要同时运行使用不同存储版本的进程。

- **完整模式** 通过启动器打开 Router 和 Worker。Router 只使用协调工具，绑定后的 Worker 使用工单工具，可调用只读临时助手。无需全局安装扩展。
- **手动模式** 日常 OMP 可用 `--extension <本仓库绝对路径>/index.ts` 加载命令，输入 `/osa router` 后启用总览。普通会话保留原工具，不自动消费工单。需要模型参与协调时用完整模式。
- **脚本模式** PowerShell 中用 `& $osa list`。终端内用 `/osa list`。长文本优先通过 CLI 的 `操作名 -` 传入 UTF-8 JSON。成功输出 JSON，错误写入标准错误并返回非零退出码。

分发包也可以解压后从任意位置直接运行 `bun <解压目录>/bin/osa.mjs`。这时应准备独立 Bun 和 OMP，并设置 `OSA_OMP_CLI`。验收脚本、完整设计史和演示使用源码检出。

## 自动派工调研

启动主 Router 或专属 Router 后输入

```text
/osa run music 调研现有导出模块。分别给出兼容性和迁移成本两项可以独立使用的结论。
```

将 `music` 换成已登记项目。Router 根据任务和项目拆单偏好建一张或多张工单，回复工单号后结束本轮。本机后台进程接手排队，在你关闭 Router 后也可继续。目录重叠的工单串行，目录独立时最多同时运行两个后台 Worker。查看进度用 `/osa list` 或 `/osa show T1`。实际编号以 Router 回执为准。

`/osa new music 任务` 先登记一张工单，`/osa run T1` 交办已有工单。调研需要 PoC 时仍沿用该工单。默认可以逐文件授予写入，也可以为可信项目配置 [Worker 权限](#项目权限和-poc)。已有交付时先记录返工反馈，再继续。

待答或交付后，Windows 桌面提醒可打开对应的原生 OMP 会话。看到已验收的只读结果时，也可以打开原会话追问。需要安排后续处理时，使用工单的答复或返工操作。提醒未出现在桌面时，可在专用 Router 输入 `/osa open T1`，也可在终端运行 `& $osa worker T1`。通知需要 PowerShell 7 在 PATH 上。Windows 屏蔽弹窗时可从任务栏托盘查看短时保留的入口。

后台派工日志在状态目录的 `dispatch.log`。重新打开专用 Router 会处理尚未领取的委托，也可用 `& $osa dispatch` 在前台重试调度。明确人工暂停的工单仍需放行。启动失败后先看 `/osa show T1` 的原因，修复后用 `/osa run T1` 重试；占用不明时先核对会话和进程。

## 项目权限和 PoC

下文完整的 `/osa` 管理命令适用于 `osa router --standalone`。默认主 Router 和受管专属 Router 支持协调、查询和常用工单操作。授权、采用权限、管理附件、核对异常等请使用工作台对应操作、独立窗口或本机 CLI。例如在 PowerShell 中运行 `& $osa grant T1 src/layout.txt`。

项目设置接受 `permissions.write`、`permissions.readRoots` 和 `permissions.commands`。例如在 PowerShell 7 中给已登记的 `music` 项目添加权限。将示例资料目录换成你的实际目录。

```powershell
$bun = (Resolve-Path .\.runtime\node_modules\bun\bin\bun.exe).Path
@{
  project = 'music'
  permissions = @{
    write = 'worktree'
    readRoots = @('E:\path\to\reference')
    commands = @{
      poc = @{ executable = $bun; args = @('run', 'poc/probe.mjs') }
    }
  }
} | ConvertTo-Json -Depth 8 -Compress | & $osa project.settings -
```

| 设置 | 行为 |
| --- | --- |
| `readonly` | 文件工具以只读工作。 |
| `files` | 默认。用 `/osa grant T1 相对文件路径` 逐文件授予写入。 |
| `worktree` | 在本单独立 Git worktree 内写普通文件，可以新建子目录。现有工作目录仍按逐文件授权。 |
| `readRoots` | 可列出指定资料目录并以只读方式读取不超过 256 KiB 的 UTF-8 普通文件，目录身份变化时需重新确认。 |
| `commands` | Worker 可以按名称运行已配置的验证。可执行文件绝对路径、指纹和参数固定，工作目录为本工单目录。 |

新增授权用于新工单。旧单在退出 Worker 并核对未决动作后，可用 `/osa access.adopt T1` 采用当前项目权限，再回到原会话。已结束的工单先用 `/osa reopen T1` 重开。项目收紧时及时约束旧单，扩大项目配置需要重新采用。`/osa restrict T1` 撤销本单写入和已配置命令。用 `/osa show T1` 查看实际权限，授权和收紧操作可在工单历史中核对。

用 `/osa attach T1 E:\path\note.md` 保存本单的 UTF-8 文件快照，也可用 `/osa attachment.add {"id":"T1","name":"验收口径","text":"原文摘录"}` 保存摘录。其他工单只能访问各自的附件。用 `/osa detach T1 附件编号` 移除后续工具访问，历史会话里的既有内容继续保留。

验证程序及其加载的脚本仍以本机账号运行。固定入口和参数约束 OSA 如何启动它，程序的文件和网络权限由运行环境决定。撤权或超时会尝试停止直接子进程，并保留待核对记录。

## 一张工单的操作

| 想做什么 | 在独立 Router 输入 | 说明 |
| --- | --- | --- |
| 登记工作 | `/osa new music 调查布局，先给预览` | 默认只读，保存原话。也可以请 Router 模型为明确请求建单 |
| 查状态 | `/osa list`、`/osa show T1` | 编号以实际返回为准。区分工单阶段、会话占用和下一步 |
| 打开 | `/osa open T1` | 专用 Router 可以打开离线委托的原会话。其他场景显示定位或启动提示。也可另开 PowerShell 运行 `& $osa worker T1` |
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

交付格式不正确时，工单详情可以查看和复制最近一组失败草稿。第三次失败会停止本轮自动重试。字段示例、整份附件补交及核对步骤见[报告校验和草稿恢复](workbench.md#报告校验和草稿恢复)。

## 三种不同的等待

下面的编号都以 `/osa show T1` 为准。先看当前问题、等待原因和权限，再选择对应动作。

| 意图 | 命令 | 实际影响 |
| --- | --- | --- |
| 已选定，现在继续 | `/osa answer T1 Q7 全屏` | 记录选择。若没有独立阻塞，安排下一轮 |
| 已选定，保持等待 | `/osa hold-answer T1 Q7 全屏` | 在同一次提交中记录选择和人工等待，没有实施待办 |
| 已经预览过候选 | `/osa hold-confirm T1 Q7.2` | 按候选版本记录并等待。要立即继续用 confirm |
| 暂时不作决定 | `/osa pause T1 等我看预览` | 保留原问题，冻结实施。可能已经执行的动作要另行核对 |
| 明确解除人工等待 | `/osa resume T1 H9` | 仅本机可操作。仍有业务问题时重新编号并等答复。仍有技术阻塞时等线索。否则安排下一轮 |
| 只解除等待，不排队 | `/osa resume {"id":"T1","hold":"H9","queue":false}` | 没有其他问题时保持普通暂停，可另行 run 或人工补报告 |
| 补充技术线索 | `/osa clue T1 B12 可查已有的 320px 基线` | 只读复评。Worker 必须记录阻塞已解除的依据才可在原授权内继续 |

Q 是业务问题，H 是人工等待，B 是技术阻塞。同一张工单可能同时有几种限制。撤销写入用 restrict，解除 H 不会恢复被撤销的授权。run、普通反馈、技术线索、重启和模型判断均不能解除 H。若已进入待核对，请先 inspect，按证据处理未知结果。

**要保证暂停，请使用显式命令。** 0.5.0 对部分常见中英文等待短语另有保守检查。例如在答复中写“先别做”可能只暂停并保留问题，不猜测你选了什么。检查可能误判或漏判，也不会理解所有转述。看见人工等待编号才表示已经登记。它无法撤回已经发生的动作。

### 只减少某一类提问

在 Router 或 CLI 中用 `policy.show` 查看来源。下面通过 PowerShell 预览个人在 music 项目中的例外。只在你同意预览后执行第二段。

```powershell
$p = @{scope='personal-project'; project='music'; patch=@{
    askGuidance='同类间距沿用现有标准。若改变导航、信息层级或验收条件，仍先问我。'
}}
$preview = ($p | ConvertTo-Json -Depth 8 -Compress | & $osa policy.preview - | Out-String) | ConvertFrom-Json
$preview.after
$preview.affected
```

```powershell
$p.expectedVersion = $preview.version
$p.expectedImpact = $preview.impact
$p | ConvertTo-Json -Depth 8 -Compress | & $osa policy.apply -
& $osa policy.show T1
```

更具体层的文字整段替换继承内容。将字段设为 `null` 可恢复继承，设为空字符串可屏蔽外层例外并恢复谨慎默认。按同样步骤重新预览再提交。仅本单适用时用 `scope='ticket'` 和实际 `id`。新一轮会读取最新有效值，历史消息保留。模型不会自动学习或保存长期免问权限。

### 给 Listener 开发者

新请求默认由主 Router 异步处理。已有适配器升级前请核对[路由、模型调用和回执变化](workbench.md#本机-http-收件)。明确答复、暂停和收紧权限仍走工单操作。

获准且已定位目标的个人事件可以提交 `kind:"pause"`、`kind:"answer", hold:true` 或 `kind:"clue", block:"B12"`。沿用[消息契约](releases/m4/listener.md)的来源、空间、线程、事件、身份及问题编号等字段。选择过期时仍处理独立的暂停意图，回执中的 hold 给出等待编号。外部事件不能放行 H。明确的撤权可另带 `restrict:true`。适配器应显式传递这些意图，不依赖文本匹配。

## 怎样读总览

“已验收 · V3”表示当前仍有这份交付记录。若出现“历史已验收 · 1 条反馈待处理”，请打开详情核对新要求；只有确认继续时才在 Router 重开。若显示“当前无交付，需核对”，请先查看撤下原因。占用不明时仍需先核对写者。

面板优先显示待答、待核对、待验收和暂停的工单，再显示交付已撤下的历史验收单。六行之外还有待跟进项时，用 `/osa list` 查看。CLI 的 JSON 列表保留原顺序。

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
- 不接外部平台也能走完本地流程。适配器验明来源后可按[消息契约](releases/m4/listener.md)调用 CLI，或向工作台的[本机 HTTP 收件接口](workbench.md#本机-http-收件)投递。HTTP 接口可按策略唤醒后台派工。

## 使用边界

本版面向单机可信操作者。共享账号下的偏好名只区分配置。工单工具约束本包发起的操作，无法隔离任意第三方扩展、用户手动修改和已在执行的外部动作。受控写入只支持已有父目录内的普通 UTF-8 文本文件，单次最多 1 MiB。真实项目请检查工作目录和现有修改，先用可恢复的副本试用。写入途中崩溃时文件可能不完整。

模型连接使用 OMP 自身的重试行为。业务动作结果不明时进入人工核对。普通对话、模型输出和转发内容都不会自动成为程序认可的授权。请使用明确的工单操作记录决定或撤权。专用 Worker 只接受本单操作；切换工单请使用另一个终端。

关闭模型、关闭终端、停止工单和删除数据是不同操作。正常退出请用 `/quit`。不要为解除未知占用直接改库。升级前退出所有相关进程，备份工单库、原生会话和工作目录。
