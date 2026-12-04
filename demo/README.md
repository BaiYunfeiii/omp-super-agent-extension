# 亲手验收 OMP Super Agent

预计 15 分钟，另有 3 分钟的可选消息实验。准备三个 PowerShell 7 标签页，分别称为 **R（Router）、A（布局）、B（调查）**。一条一条输入，等上一条返回再继续。以 `/` 开头的命令在 OMP 内输入，其他命令在 PowerShell 输入。

**这次要判断的是协作体验。** 终端、扩展、SQLite、写文件、关闭和恢复都是真实的。模型是本机固定脚本，只认识下列情景。布局成果是一份文本样稿，音高调查是一份模拟报告。不需要模型账号，不联网发帖，不修改日常 OMP 配置。请勿输入真实工作资料。

## 1 · 用一个入口安排两件事

本机运行环境已准备好。若在新设备上复跑，先按[安装说明](../docs/runtime.md)准备依赖。在三个终端分别进入本仓库。本机路径如下。

```powershell
Set-Location 'E:\home\yfbai\Workspaces\yunfei-daily\omp-super-agent-extension'
```

在 **R** 启动。首次使用 `morning`，重复验收可全部替换为另一个英文名称。若要继续已有一轮，用 `resume` 替代 `new`。

```powershell
.\demo\start.ps1 new -Run morning
```

看到 Router 后逐条输入。第三条明确允许布局单创建和覆盖一个文件。

```text
/osa new layout 练习页面布局
/osa new research 调查音高抖动
/osa grant T1 layout.txt
/osa list
```

在 **A** 的 PowerShell 打开布局 Worker。

```powershell
.\demo\start.ps1 worker -Run morning -Ticket T1
```

在 **B** 的 PowerShell 打开调查 Worker。

```powershell
.\demo\start.ps1 worker -Run morning -Ticket T2
```

等两个终端都显示 Worker，回到 **R**。

```text
/osa run T1
/osa run T2
/osa list
```

**看什么**　T1 等你决定布局，T2 可以独立到达待验收。T1 还不应生成样稿。终端显示的工单阶段与 Worker 是否在线是两项信息。

## 2 · 关闭 Router，直接找 Worker

在 **R** 输入 `/quit`。保持 A 和 B 打开。在 **A** 输入 `/osa show T1`。先选全屏，但暂时不让它写样稿。下面的 Q7 和 H9 都是示例，请替换成终端显示的实际编号。

```text
/osa hold-answer T1 Q7 全屏
/osa show T1
```

**看什么**　选择已保存，T1 显示人工等待，没有实施待办。此时即使已有文件授权，样稿也没有生成。你可以先去 B 看调查报告。准备继续时，在 A 使用当前 H 编号明确放行。

```text
/osa resume T1 H9
```

如果以后想答复后立即推进，可直接用 `/osa answer T1 Q7 全屏`。两条路径任选其一。

等 A 报告交付。在 **R** 的 PowerShell 中找到成果。这里会打印文件的真实内容。

```powershell
$run = .\demo\start.ps1 status -Run morning | ConvertFrom-Json
Get-Content -Encoding utf8 (Join-Path $run.home 'layout\layout.txt')
.\demo\start.ps1 router -Run morning
```

在新的 **R** 中输入 `/osa show T1` 和 `/osa show T2`。

**看什么**　T1 的决定来源是 Worker 终端，样稿含“全屏”。两张工单应该都在等你验收。记录 T1 的会话 ID。普通聊天可以讨论，只有明确答复会解除等待。

## 3 · 要求返工，并故意验收旧版

在 **R** 逐条输入。

```text
/osa feedback T1 请保留暂停按钮
/osa run T1
/osa show T1
```

等待交付变成 V2。用任意编辑器查看刚才的 `layout.txt`，或稍后在 R 退出后再次用 PowerShell 查看。脚本把反馈写进样稿。现在故意输入以下命令。

```text
/osa accept T1 V1
```

**看什么**　旧版本应被拒绝，T1 仍待验收。若版本号与示例不同，请按实际新旧版本判断。

## 4 · 隔天继续的演练

趁 T1 还在待验收，在 **A** 输入 `/quit`，等回到 PowerShell。再打开同一张工单。

```powershell
.\demo\start.ps1 worker -Run morning -Ticket T1
```

在 **A** 输入 `/osa show T1`。核对会话 ID 与第 2 步相同，交付仍为 V2。若提示已占用，先找原终端或等退出完成。占用未知时保留现场，不要强行另起写者。

确认后，在 **R** 逐条输入。

```text
/osa accept T1 V2
/osa accept T2 V1
/osa list
```

**看什么**　两单均已验收。没有自动合并、发布或删除目录。若还要继续工作，应先明确重开。

## 5 · 收尾并保存你的判断

在三个 OMP 终端都输入 `/quit`。在 **R** 的 PowerShell 停止单独运行的本地模拟模型。关闭终端本身不会停止这个模型。

```powershell
.\demo\start.ps1 stop -Run morning
```

可选的 [M4 消息旅程](channels.md) 可以在模型关闭后执行。以下命令自动走完偏好调整、离线收件、超时核对和明确答复。再执行一次应无重复工单和回帖。

```powershell
.\demo\channels.ps1 all -Run morning
```

最后生成个人验收记录。

```powershell
.\demo\result.ps1 -Run morning -Save
```

脚本根据本轮数据勾选可核查的项目，打印并另存一份带时间的 Markdown。请补上最后三项主观判断和最想改进的地方。报告只保存在本机，不会发给任何人。

## 找回或排查

- `status` 显示本轮绝对路径，`online` 仅指模型。默认目录为 `%LOCALAPPDATA%\OMP-Super-Agent-Demo\morning`。设置 `OSA_DEMO_ROOT` 时，各终端应使用同一独立的非 Git 目录。
- 用 `.\demo\start.ps1 resume -Run morning` 恢复模型和 Router。重开前先退出旧窗口。只查工单可用 `.\demo\start.ps1 cli -Run morning -CommandArgs @('show','T1')`。
- 中途结束也请执行第 5 步的 stop。已有数据保留。要从头开始，换一个名称即可。
- 想先自动走一遍，可运行 `& .\.runtime\node_modules\bun\bin\bun.exe demo/check.mjs (Get-Command pwsh).Source`。它使用另一套临时数据。自动验收结果见[总报告](../docs/releases/m4/README.md)。
