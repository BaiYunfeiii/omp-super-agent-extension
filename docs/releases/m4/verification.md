# 本地 MVP 统一回归记录

运行时间 2026/12/4 03:09:22（香港）

Windows 10.0.26200 · Node v22.20.0 · Bun 1.4.4 · git version 2.54.0.windows.1

产品、演示和检查脚本的 SHA-256 为 `2d51caeec5b23f9dd23171a6d6e79d5632395c996fd66294ecf9aff7cd4ae763`。计算范围见[运行器](../../../scripts/verify.mjs)。

测试使用合成数据、临时项目和本地脚本模型。LIMIT、SKIP 或命令失败均不算完整通过。

## 存储、工作区、策略和消息 · 通过

退出码 0

```text
bun test v1.4.4 (38afee6c8)


test\contention.test.mjs:
(pass) P4 / S6 separate processes compete for one directory and one answer [273.50ms]

test\delivery.test.mjs:
(pass) M3 local report after exit, feedback invalidation and exact version acceptance [97.65ms]
(pass) M3 Worker finishes only its current turn, binds a controlled write even if omitted from report [126.35ms]
(pass) M3 waiting and uncertain work both block reporting [78.50ms]
(pass) M3 a separate connection records feedback after the acceptance snapshot [73.64ms]
(pass) M3 another ticket occupying the same directory prevents acceptance [89.44ms]
(pass) M3 auto-readonly requires explicit investigation and no historical grant [102.88ms]
(pass) M3 legacy binding retained, new Git plan isolated, changed evidence prevents acceptance [4973.41ms]

test\listener-integration.test.mjs:
(pass) M4/S7 independent CLI adapter receives while OMP is closed; answer returns to the same ticket [782.97ms]
(pass) M4/S4 explicit requests work in off; observe records a match; auto only accepts an exact rule [71.93ms]
(pass) M4/S5 ambiguous thread keeps both tickets unchanged until the operator identifies the order [66.51ms]
(pass) M4/S8 report notices stay on the original thread; unknown delivery requires evidence [86.77ms]
(pass) M4/S3 policy withdrawal cancels a queued message even if later relaxed [64.23ms]
(pass) S6 post-acceptance feedback preserves history, withdraws notice and requires explicit reopen [81.86ms]
(pass) S8 pre-send check notices changes to a delivered file without ticket edits [79.90ms]
(pass) S3 revoking a sender freezes pending work; enabling again cannot restore it [58.38ms]
(pass) S3 restricting writes does not strand an unchanged review [74.95ms]
(pass) S8 an earlier reconciliation cannot requeue a later uncertain send [69.84ms]

test\listener.test.mjs:
(pass) S4 off/observe/auto gate inferred events only, including exact bot rules [2.89ms]
(pass) S5 ambiguous feedback waits for one explicit assignment or local dismissal [1.23ms]
(pass) S7 durable receipts, scoped IDs, identity checks, no new work from replays [1.26ms]
(pass) S3/S6 stale or failed answer cannot discard an independent valid restriction [1.03ms]
(pass) S8 only approved origin receives minimal notices; claim, check and settle are scoped [1.59ms]
(pass) S8 late receipts, unknown outcomes, explicit reconciliation and safe retry [1.33ms]
(pass) S8 withdrew pending question; revoked outbound grants cannot resurrect old sends [1.85ms]

test\m1.test.mjs:
(pass) same-title tickets retain distinct projects, sessions and decisions across Router connections [97.00ms]
(pass) overlapping roots exclude a second worker through stop and unknown exit [79.89ms]
(pass) resume requires original history, known free lease and exact identity [81.84ms]
(pass) project registration is stable and cannot direct a ticket outside its root [48.64ms]

test\m2.test.mjs:
(pass) P3/S6 candidate replacement, explicit answer, feedback and one wake [97.97ms]
(pass) S3 grant one file, reject undeclared paths and revoke during a turn [94.61ms]
(pass) revoking before claim cancels an old wake, regrant does not resurrect it [90.83ms]
(pass) old assignment cannot write, stopped ticket cannot resume by feedback [77.09ms]

test\operations.test.mjs:
(pass) operator text preserves internal spaces and line breaks; missing text stays empty [0.27ms]
(pass) project guidance is pinned, plan approval is revision-bound and new feedback retires it [109.22ms]

test\policy-live.test.mjs:
(pass) S2/S3 changing one ticket preference never adopts unrelated future defaults [87.48ms]
(pass) S3 whole adoption checks both revisions and leaves the prepared work directory unchanged [71.85ms]
(pass) S3 tightening freezes caps, cancels work and replies; relaxing and adopting never regrant [116.24ms]

test\policy.test.mjs:
(pass) S1 project workspaces differ; readonly caps survive a more specific preference [1.53ms]
(pass) S2 five layers, two users, one ticket, field inheritance and scope reset [1.23ms]
(pass) S3 preview identifies live restrictions and preserves the original ticket snapshot [0.65ms]
(pass) undo walks the selected layer only; no-op and failed writes preserve revisions [0.88ms]
(pass) preview races detect policy changes and newly affected tickets; outer rollback is atomic [0.63ms]

test\recovery.test.mjs:
(pass) P5 interrupted action needs separate release and evidence; retry has a fresh ID [84.12ms]
(pass) P6 new authority invalidates a candidate and old approval; original unanswered question survives [110.50ms]
(pass) P6 missing work directory is not recreated on recovery [71.79ms]

test\workspace.test.mjs:
(pass) personal trunk preserves old edits, detects staged, unstaged, untracked and committed changes [15360.29ms]
(pass) team worktree pins original SHA on retry and preserves main, uncommitted work and old branches [3249.56ms]
(pass) ambiguous baseline, invalid branch and worktree conflicts fail without modifying user files [2578.35ms]
(pass) research captures added and edited output, rejects directory replacement and missing results [25.34ms]
(pass) non-Git existing directory checks selected files only [13.22ms]
(pass) rejects links outside the delivery directory [7.28ms]
(pass) rejects real unresolved Git merge conflicts [2250.05ms]
(pass) existing Git subdirectory scopes file evidence but retains repository HEAD and branch [6978.65ms]

 54 pass
 0 fail
 371 expect() calls
Ran 54 tests across 11 files. [39.09s]
```

## PowerShell 中文输入与人工报告 · 通过

退出码 0

```text
PASS PowerShell entry, Unicode path, multiline JSON, project guidance and local review
```

## M1 独立终端 · 通过

退出码 0

```text
PASS clean archive 0.4.0
PASS ordinary session requires explicit Router opt-in
PASS distinct bindings for same goal in two projects; duplicate refused
PASS ordinary session switch clears opt-in; dedicated Worker refuses switch and stays bound
PASS both Workers answer after Router exits
PASS fresh Router sees both original session IDs, stops only T2
PASS exact T1 session and transcript resumed
PASS Router model tool creates a read-only ticket in the named project
```

## M2 决策与文件授权 · 通过

退出码 0

```text
PASS ordinary chat preserves pending question and blocks premature write
PASS terminal proposes twice, refuses superseded confirmation and remains waiting
PASS one answer wakes Worker, ungranted file denied, one permitted write and one report
{"phase":"review","presence":"offline","question":"Q7","answer":"fullscreen","steps":["ask","waiting","held","still-waiting","ungranted","granted","report","done"]}
```

## M3 损坏接续 · 通过

退出码 0

```text
PASS journal begins [ "title", "session" ] with matching session, directory and message history
PASS damaged history refused, original binding retained
PASS journal begins [ "title", "session" ] with matching session, directory and message history
PASS stale approval refused, approved handoff saved one new session and preserved Q, scope and history
PASS exact replacement session resumes without replay; model calls=2, pending question retained
```

## 临时助手隔离与重派 · 通过

退出码 0

```text
PASS ordinary top-level session remained unbound and could chat
child tools [ "read" ]
child tools [ "read" ]
child tools [ "read" ]
PASS ordinary -> first -> failed -> second -> read -> found -> report -> done
PASS two distinct temporary sessions, one persistent Worker assignment and report, other ticket untouched
```

## 中断后人工核对 · 通过

退出码 0

```text
PASS offline queued work withdrawn before launch, no work turn or write; OMP skill hints: 0
PASS Worker terminated after one verified write, orphan claim blocks second launch
PASS reopening the unresolved turn preserves check without replay
PASS release marks unfinished turn for inspection, stale and duplicate confirmations refused
PASS original session reopened, no replay, one write total, manual report and acceptance
```

## M1 数据升级 · 通过

退出码 0

```text
Upgrade bdedc79 -> working tree 0.4.0 Bun 1.4.4
PASS M1 T1 left open with persisted conversation, one assignment and four history events
PASS legacy ticket readable under M4 policy defaults, no new write or reply authority
PASS original goal, mandate, existing dirty directory, session and event prefix preserved
PASS original Session ID and both turns on disk, model received M1 context; two assignments, two model calls
```

## 单任务助手隔离 · 通过

退出码 0

```text
PASS ordinary top-level session remained unbound and could chat
child tools [ "read" ]
child tools [ "read" ]
child tools [ "read" ]
PASS ordinary -> first -> failed -> second -> read -> found -> report -> done
PASS two distinct temporary sessions, one persistent Worker assignment and report, other ticket untouched
```

## 双工单人工旅程的自动复跑 · 通过

退出码 0

```text
Isolated demo check-30692631
PASS two real Workers, Router offline during direct decision, controlled file and read-only report
PASS rework changes V1 to V2, obsolete acceptance refused
PASS stop/resume keeps both tickets and the original Worker reference
PASS reopened the original Worker in an interactive terminal
PASS both versions accepted
- [x] 两张主工单使用独立的会话和目录
- [x] 布局选择由 Worker 终端直接记录
- [x] 布局工单已返工并验收新版
- [x] 只读调查单已验收，仍无写入授权
- [x] 样稿仍与最后一次受控写入的摘要一致
- [x] 布局 Worker 至少打开两次，沿用原会话
- [x] 可选渠道只有一条已核对回帖和一次有效决定
- [x] 演示模型已停止
PASS personal acceptance record generated
```

## 准备独立渠道演示 · 通过

退出码 0

```text
已登记 layout 和 research 两个演示项目。
演示 verify · <demo>\verify
使用本地脚本模型。结束后运行 .\demo\start.ps1 -Action stop -Run verify
```

## 停止模型并保留状态 · 通过

退出码 0

```text
已停止本轮模拟模型，工单和会话已保留。
```

## 离线渠道收发和回执核对 · 通过

退出码 0

```text
本地模拟 · verify · 不连接平台，不调用模型

[preview]
项目 m4-local-demo 的回复偏好  local → origin
当前版本 0，预览涉及 0 张工单。本步仅预览。

[apply]
当前策略版本 1，允许已获准的连接回复原话题。

[receive]
同一条 IM 请求投递两次，均指向 T1。第二次 duplicate=True。
看板 card-38 的更新仅提供上下文，待发 0 条。唯一回复指向 IM 原话题 order-12。
Q3 · queued · T1 有待答问题 Q3，请在原工单核对内容。

[timeout]
回执 unknown，再次领取为 0。模拟平台仅有一条记录，请查看文件。
<demo>\verify\m4-simulated-post.json

[reconcile]
已采纳原回帖 local-post-1，状态 done，未重复发帖。

[answer]
T1 接收原线程答复，待答已解除，仍只读。待处理 1 条，重复事件=False。

[status]
本演示项目有 1 张工单。模型在线=False。
T1 · working · 写权限=False · 调查订单取消后仍能打开的问题，只查原因。
原话题 order-12 · 问题 Q3 · 回帖 done local-post-1
演示目录 <demo>\verify
```

## 重放渠道旅程 · 通过

退出码 0

```text
本地模拟 · verify · 不连接平台，不调用模型

[preview]
项目 m4-local-demo 的回复偏好  origin → origin
当前版本 1，预览涉及 0 张工单。本步仅预览。

[apply]
当前策略版本 1，允许已获准的连接回复原话题。

[receive]
同一条 IM 请求投递两次，均指向 T1。第二次 duplicate=True。
看板 card-38 的更新仅提供上下文，待发 0 条。唯一回复指向 IM 原话题 order-12。
Q3 · done · T1 有待答问题 Q3，请在原工单核对内容。

[timeout]
回执 done，再次领取为 0。模拟平台仅有一条记录，请查看文件。
<demo>\verify\m4-simulated-post.json

[reconcile]
已采纳原回帖 local-post-1，状态 done，未重复发帖。

[answer]
T1 接收原线程答复，待答已解除，仍只读。待处理 1 条，重复事件=True。

[status]
本演示项目有 1 张工单。模型在线=False。
T1 · working · 写权限=False · 调查订单取消后仍能打开的问题，只查原因。
原话题 order-12 · 问题 Q3 · 回帖 done local-post-1
演示目录 <demo>\verify
```

全部命令通过，没有跳过上述检查。
