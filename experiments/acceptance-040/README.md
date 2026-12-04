# 验收后反馈的终端回归

从完整仓库根目录运行，需准备[本地运行环境](../../docs/runtime.md)。完整恢复路径需要 Windows 能查询会话占用。脚本使用独立临时目录，退出时停掉本轮模拟模型并保留现场。

```powershell
& .\.runtime\node_modules\bun\bin\bun.exe experiments/acceptance-040/journey.mjs (Get-Command pwsh).Source
```

目录名保留了[0.4.0 首次复现的来源](../../docs/releases/m4/independent/README.md)。从 0.4.1 起，三单和九单都必须在 `/osa list` 的 T1 行看到历史验收、未处理反馈数和 `/osa reopen T1`。脚本按项目与在线状态列定位同一行，避免被小面板、通知或其他工单误导。缺少提示即返回非零。九单场景还检查未自动派工、详情保留原话。需要复查旧版纯观察行为时，可查看提交 `1639432` 的脚本。

独立运行默认在系统临时目录创建并保留专属现场。统一回归可将 `OSA_REVIEW_ROOT` 指向已存在的临时父目录，由调用者负责整体清理。
