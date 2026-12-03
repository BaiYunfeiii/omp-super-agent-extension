#requires -Version 7.0
$ErrorActionPreference='Stop'
$osa=Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/osa.ps1'
$base=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$tmp=Join-Path $base ('osa-cli-'+[guid]::NewGuid().ToString('N'))
$env:OSA_HOME=Join-Path $tmp 'state'
$project=Join-Path $tmp '临时 项目'
New-Item -Type Directory -Path $project | Out-Null
try {
    $null=& $osa project music $project
    $guide=@{project='music';guide='只交付本地报告'} | ConvertTo-Json -Compress
    $null=$guide | & $osa project.settings -
    $goal="第一行  保留双空格`n第二行"
    $json=@{project='music';goal=$goal;investigation=$true} | ConvertTo-Json -Compress
    $ticket=($json | & $osa create - | Out-String) | ConvertFrom-Json
    if ($ticket.goal -cne $goal -or $ticket.guide -cne '只交付本地报告') {throw 'Input or output changed'}
    $report=@{id=$ticket.id;summary='人工补录';checks='已核对本机样例'} | ConvertTo-Json -Compress
    $null=$report | & $osa report -
    $done=(& $osa accept $ticket.id V1 | Out-String) | ConvertFrom-Json
    if ($done.phase -ne 'accepted') {throw 'Acceptance failed'}
    'PASS PowerShell entry, Unicode path, multiline JSON, project guidance and local review'
} finally {
    if ((Split-Path -Parent $tmp) -eq $base.TrimEnd('\','/') -and (Split-Path -Leaf $tmp) -match '^osa-cli-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $tmp -Recurse -Force
    }
}
