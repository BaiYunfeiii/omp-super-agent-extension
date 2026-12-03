# 可选验收 · 让外部消息回到同一张工单

约 3 分钟。在 PowerShell 7 中从仓库根目录操作。先按[主演示](README.md)准备运行环境。[验收脚本](channels.ps1)通过正式 CLI 收发合成事件。它不连接真实 IM、看板或模型，只有本机状态查询。模拟平台的“帖子”是一个本地 JSON 文件。

建议在主演示结束后使用同一轮 `morning`。这会增加独立示例项目 `m4-local-demo`、两条模拟连接和一张只读工单，不改变布局与音高项目。建议关闭 OMP 终端并停止本轮模型，亲眼确认离线仍能收件。

如果只体验本节，可以单独准备一轮。若名称已被使用，请换一个并替换下面的名称。

```powershell
.\demo\start.ps1 new -Run morning -NoWindow
.\demo\start.ps1 stop -Run morning
```

## 1. 先预览，再修改项目偏好

```powershell
.\demo\channels.ps1 preview -Run morning
.\demo\channels.ps1 apply -Run morning
```

初次预览应显示 `local → origin`，同时列出受影响的工单数量。第二步使用刚才预览的版本和影响摘要提交。若提示版本冲突，重新预览。回复原话题仍需来源允许回写。

## 2. 重复收到请求，关联只收消息的看板

```powershell
.\demo\channels.ps1 receive -Run morning
.\demo\channels.ps1 status -Run morning
```

脚本把同一条 IM 交办投递两次。应看到相同工单号和 `duplicate=True`。随后将看板卡片 `card-38` 关联到工单，模拟一次状态更新。脚本代替人工发起一个待答问题。看板只提供上下文，待发数为零。唯一待发通知指向 IM 原话题 `order-12`。工单编号以屏幕输出为准。

## 3. 模拟平台已收到回复，发送端却超时

```powershell
.\demo\channels.ps1 timeout -Run morning
$run = .\demo\start.ps1 status -Run morning | Out-String | ConvertFrom-Json
Get-Content -LiteralPath (Join-Path $run.home 'm4-simulated-post.json')
```

应看到 `unknown`，再次领取为零。打开文件，核对原话题、通知正文、操作 ID 和本地回帖编号 `local-post-1`。如果此时中断且操作仍是 `claimed`，等待领取到期后再检查。没有匹配的回帖证据时脚本会停下。

## 4. 核对原帖，再从原线程回答

```powershell
.\demo\channels.ps1 reconcile -Run morning
.\demo\channels.ps1 answer -Run morning
.\demo\channels.ps1 status -Run morning
```

核对后原回帖变成 `done`。答复“继续只读调查”解除当前等待，工单仍没有写权限，留下一个待处理动作。此处有意不启动 Worker。即使显示 `working`，也只是工单可以继续，模型仍可离线。

## 重复验收

可以直接运行 `.\demo\channels.ps1 all -Run morning` 自动走完上述步骤。再运行一次应仍只有一张模拟工单、一份决定、一个待办和原来的回帖。已完成的超时场景显示 `done`，不会回退或重发。想重新观察首次超时，另开一轮即可。请勿在两次验收之间手工改变这张工单。

2026-12-04 本机以模型离线状态实测完整流程并重放。未测试真实平台认证、网络回执或模型判断。
