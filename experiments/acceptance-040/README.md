# 0.4.0 独立验收复跑

从完整仓库根目录运行，需准备[本地运行环境](../../docs/runtime.md)。完整恢复路径需要 Windows 能查询会话占用。脚本使用独立临时目录，退出时停掉本轮模拟模型并保留现场。

```powershell
& .\.runtime\node_modules\bun\bin\bun.exe experiments/acceptance-040/journey.mjs (Get-Command pwsh).Source
```

查看结尾的 `Busy overview` 和随后详情断言。退出码只反映自动断言，列表是否清楚仍需对照[独立报告及复现步骤](../../docs/releases/m4/independent/README.md)判断。
