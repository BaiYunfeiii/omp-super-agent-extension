#requires -Version 7.0
param([string]$Run='morning', [switch]$Save)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$start = Join-Path $PSScriptRoot 'start.ps1'
$info = (& $start status -Run $Run | Out-String) | ConvertFrom-Json
function Read-Osa([string[]]$Params) {
    return ((& $start cli -Run $Run -CommandArgs $Params | Out-String) | ConvertFrom-Json)
}
$tickets = @(Read-Osa @('list'))
$a = $tickets | Where-Object project -eq 'layout' | Select-Object -First 1
$b = $tickets | Where-Object project -eq 'research' | Select-Object -First 1
$c = $tickets | Where-Object project -eq 'm4-local-demo' | Select-Object -First 1
$art = Join-Path $info.home 'layout/layout.txt'
$checks = [ordered]@{}
$checks['两张主工单使用独立的会话和目录'] = $a.session.id -and $b.session.id -and $a.session.id -ne $b.session.id -and $a.dir -ne $b.dir
$checks['布局选择由 Worker 终端直接记录'] = @($a.decisions | Where-Object source -eq 'worker-terminal').Count -gt 0
$checks['布局工单已返工并验收新版'] = $a.phase -eq 'accepted' -and $a.deliverySerial -ge 2 -and $a.delivery.acceptedAt
$checks['只读调查单已验收，仍无写入授权'] = $b.phase -eq 'accepted' -and $b.delivery.acceptedAt -and !$b.writable
$writes = if ($a) { @(Read-Osa @('history',$a.id)) | Where-Object action -eq 'write' | Select-Object -Last 1 }
$checks['样稿仍与最后一次受控写入的摘要一致'] = (Test-Path -LiteralPath $art -PathType Leaf) -and
    ((Get-FileHash -LiteralPath $art -Algorithm SHA256).Hash -eq $writes.detail.after)
$bound = @($a.assignments | ForEach-Object { $_.session.id } | Where-Object { $_ })
$checks['布局 Worker 至少打开两次，沿用原会话'] = $bound.Count -ge 2 -and @($bound | Select-Object -Unique).Count -eq 1
if ($c) {
    $out = @((@{source='m4-local-im'} | ConvertTo-Json -Compress) |
        & $start cli -Run $Run -CommandArgs @('listener.outbox','-') | Out-String | ConvertFrom-Json | ForEach-Object { $_ })
    $checks['可选渠道只有一条已核对回帖和一次有效决定'] = $out.Count -eq 1 -and
        $out[0].status -eq 'done' -and $c.decisions.Count -eq 1 -and !$c.writable
}
$checks['演示模型已停止'] = !$info.online
$lines = @('# 我的 OMP Super Agent 验收记录', '', ("轮次 " + $info.name + " · " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')), '',
    '以下项目由当前本机状态计算。未勾选表示还需核对，可能是步骤尚未执行。', '')
foreach ($key in $checks.Keys) {
    $tick = if ($checks[$key]) {'x'} else {' '}
    $lines += "- [$tick] $key"
}
if (!$c) { $lines += '- 可选渠道旅程未执行' }
$lines += @('', '## 交付证据', '')
foreach ($t in @($a,$b,$c)) {
    if ($t) { $lines += "- $($t.id) · $($t.project) · $($t.phase) · $($t.delivery.version) · $($t.delivery.digest)" }
}
$lines += @('', '## 我的判断', '', '- [ ] 能看清哪张工单在等我，以及下一步该做什么',
    '- [ ] 直接进入 Worker、返回 Router、恢复旧会话的操作符合预期',
    '- [ ] 返工后可以辨认验收的是哪一版', '', '最想改进的地方：', '', '验收结论：')
$lines
if ($Save) {
    $file = Join-Path $info.home ('acceptance-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.md')
    [IO.File]::WriteAllLines($file,[string[]]$lines)
    Write-Host "个人报告已保存到 $file"
}
