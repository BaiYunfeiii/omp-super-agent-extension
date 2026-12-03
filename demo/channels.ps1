#requires -Version 7.0
param(
  [Parameter(Position=0)][ValidateSet('preview','apply','receive','timeout','reconcile','answer','status','all')]
  [string]$Step = 'status',
  [string]$Run
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$start = Join-Path $PSScriptRoot 'start.ps1'
$demo = (& $start status -Run $Run | Out-String) | ConvertFrom-Json
$project = 'm4-local-demo'
$im = 'm4-local-im'
$board = 'm4-local-board'
$folder = Join-Path $demo.home $project
$preview = Join-Path $demo.home 'm4-preview.json'
$post = Join-Path $demo.home 'm4-simulated-post.json'
$change = @{project=$project;scope='project';patch=@{reply='origin'}}
$request = @{
  version=1;source=$im;space='group';thread='order-12';eventId='request-1'
  actor=@{id='me';kind='person'};kind='request';text='调查订单取消后仍能打开的问题，只查原因。'
}

function Osa([string]$Op,[hashtable]$Body) {
  $json = ConvertTo-Json -InputObject $Body -Depth 20 -Compress
  $out = $json | & $start cli -Run $demo.name -CommandArgs @($Op,'-') | Out-String
  return ,(ConvertFrom-Json -InputObject $out -NoEnumerate)
}
function Require($Ok,[string]$Why) { if (!$Ok) { throw $Why } }
function OnlyReply {
  $rows = Osa listener.outbox @{source=$im}
  Require ($rows.Count -eq 1) '应只有一条模拟回帖。先运行 receive，若手动改变了演示数据，请另开一轮。'
  $row = $rows[0]
  Require ($row.to.source -eq $im -and $row.to.space -eq 'group' -and $row.to.thread -eq 'order-12') '回写目标不符。'
  return $row
}
function Evidence($Row) {
  Require (Test-Path -LiteralPath $post -PathType Leaf) '没有本地模拟回帖，不能确认已发。'
  $saved = Get-Content -Raw -LiteralPath $post | ConvertFrom-Json
  Require ($saved.operationId -eq $Row.operationId -and $saved.id -eq $Row.id -and
    $saved.target -eq 'm4-local-im/group/order-12' -and $saved.text -ceq $Row.text -and
    $saved.externalId -eq 'local-post-1') '模拟回帖与工单记录不符，保留待核对。'
  return $saved
}

Write-Host "本地模拟 · $($demo.name) · 不连接平台，不调用模型"
$steps = if ($Step -eq 'all') { 'preview','apply','receive','timeout','reconcile','answer','status' } else { $Step }
foreach ($s in $steps) {
  Write-Host "`n[$s]" -ForegroundColor Cyan
  switch ($s) {
    'preview' {
      [IO.Directory]::CreateDirectory($folder) | Out-Null
      $null = Osa project @{name=$project;root=$folder}
      $p = Osa policy.preview $change
      @{expectedVersion=$p.version;expectedImpact=$p.impact} | ConvertTo-Json |
        Set-Content -LiteralPath $preview -Encoding utf8
      Write-Host "项目 $project 的回复偏好  $($p.before.values.reply) → $($p.after.values.reply)"
      Write-Host "当前版本 $($p.version)，预览涉及 $($p.affected.Count) 张工单。本步仅预览。"
    }
    'apply' {
      Require (Test-Path -LiteralPath $preview) '先用 preview 查看变更。'
      $current = Osa policy.show @{project=$project}
      if ($current.values.reply -ne 'origin') {
        $expected = Get-Content -Raw -LiteralPath $preview | ConvertFrom-Json -AsHashtable
        $null = Osa policy.apply ($change + $expected)
      }
      $current = Osa policy.show @{project=$project}
      Require ($current.values.reply -eq 'origin') '请核对策略。'
      Write-Host "当前策略版本 $($current.version)，允许已获准的连接回复原话题。"
    }
    'receive' {
      Require ((Osa policy.show @{project=$project}).values.reply -eq 'origin') '请先 preview 和 apply。'
      $null = Osa listener.register @{source=$im;project=$project;spaces=@('group');actors=@('me');send=$true}
      $null = Osa listener.register @{source=$board;project=$project;spaces=@('cards');actors=@('me');send=$false}
      $first = Osa listener.ingest $request
      $again = Osa listener.ingest $request
      Require ($first.status -eq 'created' -and $again.duplicate -and $first.id -eq $again.id -and
        $first.receiptId -eq $again.receiptId) '重复事件没有返回相同工单和回执。'
      $id = $first.id
      Write-Host "同一条 IM 请求投递两次，均指向 $id。第二次 duplicate=$($again.duplicate)。"
      $null = Osa listener.bind @{source=$board;space='cards';thread='card-38';id=$id}
      $context = Osa listener.ingest @{
        version=1;source=$board;space='cards';thread='card-38';eventId='board-1'
        actor=@{id='board-bot';kind='bot'};kind='event';type='card.updated';text='QA 已重现'
      }
      Require ($context.status -eq 'context' -and $context.candidates -contains $id) '看板事件归属不符。'
      $existing = Osa listener.outbox @{source=$im}
      if ($existing.Count -eq 0) {
        $t = Osa show @{id=$id}
        if ($t.phase -eq 'open') { $t = Osa run @{id=$id} }
        Require ($t.phase -eq 'working' -and !$t.owner) '演示工单不在预期阶段，请检查状态。'
        $null = Osa ask @{id=$id;text='继续只读调查，还是准备修改？'}
      }
      $row = OnlyReply
      Require ($row.id -eq $id -and $row.question) '待发消息未绑定当前问题。'
      Require ((Osa listener.outbox @{source=$board}).Count -eq 0) '只收看板不应存在待发消息。'
      Write-Host "看板 card-38 的更新仅提供上下文，待发 0 条。唯一回复指向 IM 原话题 order-12。"
      Write-Host "$($row.question) · $($row.status) · $($row.text)"
    }
    'timeout' {
      $row = OnlyReply
      if ($row.status -eq 'queued') {
        Require (!(Test-Path -LiteralPath $post)) '已有模拟回帖，暂停以免重复。'
        $m = (Osa listener.pull @{source=$im}).messages[0]
        Require ($m.operationId -eq $row.operationId) '领取结果不匹配。'
        $ref = @{source=$im;operationId=$m.operationId;claim=$m.claim}
        Require ((Osa listener.check $ref).allowed) '回写资格已变化。'
        $saved = @{id=$m.id;operationId=$m.operationId;target='m4-local-im/group/order-12';text=$m.text;externalId='local-post-1'}
        New-Item -ItemType File -Path $post -Value ($saved | ConvertTo-Json) | Out-Null
        $null = Osa listener.settle ($ref + @{status='unknown';reason='模拟回帖已写入，但发送端没有收到平台确认'})
        $row = OnlyReply
        Require ($row.status -eq 'unknown') '未知结果没有保留为待核对。'
      }
      Require ($row.status -in 'unknown','done') '若中途退出且仍为 claimed，等待领取到期后重试。'
      $null = Evidence $row
      Require ((Osa listener.pull @{source=$im}).messages.Count -eq 0) '结果未知或已确认的回帖不应再次投递。'
      Write-Host "回执 $($row.status)，再次领取为 0。模拟平台仅有一条记录，请查看文件。"
      Write-Host $post
    }
    'reconcile' {
      $row = OnlyReply
      $proof = Evidence $row
      if ($row.status -eq 'unknown') {
        $null = Osa listener.reconcile @{source=$im;operationId=$row.operationId;claim=$row.claim;status='done'
          externalId=$proof.externalId;evidence='已对照本地模拟回帖的工单、操作 ID、目标、正文和回帖编号'}
      }
      $row = OnlyReply
      Require ($row.status -eq 'done' -and $row.receipt.externalId -eq $proof.externalId) '核对未完成。'
      Write-Host "已采纳原回帖 $($proof.externalId)，状态 done，未重复发帖。"
    }
    'answer' {
      $row = OnlyReply
      Require ($row.status -eq 'done') '先完成 timeout 和 reconcile。'
      $reply = $request.Clone()
      $reply.eventId='answer-1'; $reply.kind='answer'; $reply.question=$row.question; $reply.text='继续只读调查'
      $result = Osa listener.ingest $reply
      $t = Osa show @{id=$row.id}
      Require ($result.status -eq 'answered' -and $result.id -eq $t.id -and !$t.question -and !$t.writable -and
        $t.decisions.Count -eq 1 -and $t.pending.Count -eq 1) '答复、待办数量或授权状态不符。'
      Write-Host "$($t.id) 接收原线程答复，待答已解除，仍只读。待处理 $($t.pending.Count) 条，重复事件=$($result.duplicate)。"
    }
    'status' {
      $tickets = Osa list @{}
      $mine = @($tickets | Where-Object project -eq $project)
      Require ($mine.Count -le 1) '模拟项目出现了多张工单，请核对是否手动新增了任务。'
      Write-Host "本演示项目有 $($mine.Count) 张工单。模型在线=$($demo.online)。"
      foreach ($t in $mine) {
        Write-Host "$($t.id) · $($t.phase) · 写权限=$($t.writable) · $($t.goal)"
      }
      if ($mine.Count) {
        foreach ($m in (Osa listener.outbox @{source=$im})) {
          Write-Host "原话题 $($m.to.thread) · 问题 $($m.question) · 回帖 $($m.status) $($m.receipt.externalId)"
        }
      }
      Write-Host "演示目录 $($demo.home)"
    }
  }
}
