# 本地 MVP 统一回归记录

运行时间 2026/12/4 22:22:53（香港）

Windows 10.0.26200 · Node v22.20.0 · Bun 1.4.4 · git version 2.54.0.windows.1

产品、演示和检查脚本的 SHA-256 为 `b8647ee5677145be2c7cde1d4f9278f82dd563f50600d70fb6bd291bbb90e694`。计算范围见[运行器](../../../scripts/verify.mjs)。

测试使用合成数据、临时项目和本地脚本模型。LIMIT、SKIP 或命令失败均不算完整通过。

## 存储、工作区、策略和消息 · 通过

退出码 0

```text
bun test v1.4.4 (38afee6c8)


test\alerts.test.mjs:
(pass) B004 two equal texts with different IDs alert separately, never once per poll [0.49ms]
(pass) B004 coalesces eligible tickets, hides private text, skips handled items and does not mutate state [0.13ms]
(pass) B004 blocked is silent; enabling surfaces only previously unnotified outstanding feedback [0.04ms]
(pass) B004 ordinary deliveries, other withdrawals and reopened work are silent. Each new Router reminds once [0.04ms]

test\contention.test.mjs:
(pass) P4 / S6 separate processes compete for one directory and one answer [291.62ms]

test\delivery.test.mjs:
(pass) M3 local report after exit, feedback invalidation and exact version acceptance [108.71ms]
(pass) M3 Worker finishes only its current turn, binds a controlled write even if omitted from report [142.74ms]
(pass) M3 waiting and uncertain work both block reporting [85.84ms]
(pass) M3 a separate connection records feedback after the acceptance snapshot [109.85ms]
(pass) M3 another ticket occupying the same directory prevents acceptance [151.96ms]
(pass) M3 auto-readonly requires explicit investigation and no historical grant [136.41ms]
(pass) M3 legacy binding retained, new Git plan isolated, changed evidence prevents acceptance [5216.70ms]

test\guidance.test.mjs:
(pass) B010 guidance is scoped, replaceable, maskable and reversible for existing tickets [94.35ms]
(pass) B010 preview and live withdrawal preserve the open question, permissions and pinned acceptance [68.35ms]
(pass) B010 only explicit local preference changes can save bounded guidance [50.84ms]

test\intervention.test.mjs:
(pass) record a specific candidate, never apply a replaced one, require the latest hold to resume [93.14ms]
(pass) the original contradictory answer now pauses without guessing a choice [101.91ms]
(pass) pause wins during execution and reconciliation cannot lift it or replay the turn [89.34ms]
(pass) new feedback invalidates a technical reassessment before or after claim [161.65ms]
(pass) clues, permissions and status messages do not lift an independent human hold [113.20ms]
(pass) commands preserve the explicit hold and clue identifiers and the original text [0.38ms]
(pass) fixed-arity confirmations reject discarded trailing text in commands and JSON [81.30ms]
(pass) two releases before claim retain the restrictions accompanying both waits [78.14ms]
(pass) a conservative pause preserves mixed feedback for reassessment after release [78.61ms]

test\listener-hold.test.mjs:
(pass) B011 answer + hold records one decision without wake, even after restart and replay [93.62ms]
(pass) a late choice cannot replace the winner but still freezes queued work and retracts writes [90.04ms]
(pass) a late hold does not answer a replacement question or reopen the previous choice [85.00ms]
(pass) pause keeps the question, retracts its notice and cannot be released by an outside answer [87.38ms]
(pass) ambiguous holds await local targeting, preserve the actual sender and recheck the connection [89.61ms]
(pass) reject untrusted or malformed controls and never infer permission from text [81.40ms]
(pass) clarification cannot discard an explicit wait while creating or attaching [98.88ms]
(pass) long pause and restriction commit together without length expansion [72.96ms]
(pass) restriction can also carry a wait, and local clarification survives a held follow-up [79.94ms]
(pass) only matching human clues can queue reevaluation; human hold wins over clues [106.51ms]

test\listener-integration.test.mjs:
(pass) M4/S7 independent CLI adapter receives while OMP is closed; answer returns to the same ticket [861.57ms]
(pass) M4/S4 explicit requests work in off; observe records a match; auto only accepts an exact rule [76.35ms]
(pass) M4/S5 ambiguous thread keeps both tickets unchanged until the operator identifies the order [71.25ms]
(pass) M4/S8 report notices stay on the original thread; unknown delivery requires evidence [98.01ms]
(pass) M4/S3 policy withdrawal cancels a queued message even if later relaxed [66.26ms]
(pass) S6 post-acceptance feedback preserves history, withdraws notice and requires explicit reopen [106.40ms]
(pass) S6/S8 an accepted delivery withdrawn after a file change is not new feedback [94.49ms]
(pass) automatic acceptance and manual acceptance use the same label [93.89ms]
(pass) S8 pre-send check notices changes to a delivered file without ticket edits [105.80ms]
(pass) S3 revoking a sender freezes pending work; enabling again cannot restore it [57.61ms]
(pass) S3 restricting writes does not strand an unchanged review [72.48ms]
(pass) S8 an earlier reconciliation cannot requeue a later uncertain send [65.72ms]

test\listener.test.mjs:
(pass) S4 off/observe/auto gate inferred events only, including exact bot rules [2.37ms]
(pass) S5 ambiguous feedback waits for one explicit assignment or local dismissal [1.06ms]
(pass) S7 durable receipts, scoped IDs, identity checks, no new work from replays [1.14ms]
(pass) S3/S6 stale or failed answer cannot discard an independent valid restriction [0.88ms]
(pass) S8 only approved origin receives minimal notices; claim, check and settle are scoped [1.36ms]
(pass) S8 late receipts, unknown outcomes, explicit reconciliation and safe retry [1.14ms]
(pass) S8 withdrew pending question; revoked outbound grants cannot resurrect old sends [1.31ms]

test\m1.test.mjs:
(pass) same-title tickets retain distinct projects, sessions and decisions across Router connections [89.94ms]
(pass) overlapping roots exclude a second worker through stop and unknown exit [78.52ms]
(pass) resume requires original history, known free lease and exact identity [84.75ms]
(pass) project registration is stable and cannot direct a ticket outside its root [50.01ms]

test\m2.test.mjs:
(pass) P3/S6 candidate replacement, explicit answer, feedback and one wake [95.72ms]
(pass) S3 grant one file, reject undeclared paths and revoke during a turn [96.75ms]
(pass) revoking before claim cancels an old wake, regrant does not resurrect it [85.51ms]
(pass) old assignment cannot write, stopped ticket cannot resume by feedback [84.53ms]

test\operations.test.mjs:
(pass) operator text preserves internal spaces and line breaks; missing text stays empty [0.07ms]
(pass) project guidance is pinned, plan approval is revision-bound and new feedback retires it [106.79ms]

test\overview.test.mjs:
(pass) list, detail and widget show the same remaining count after reason changes [0.23ms]
(pass) withdrawn evidence is not feedback; retained acceptance displays its actual version [0.09ms]
(pass) nine rows keep urgent work first, surface archived decisions and preserve raw ordering [0.28ms]
(pass) overflow counts only hidden follow-ups and changes even if the six rows stay identical [0.28ms]
(pass) long project names and multiline goals retain visible labels and ownership warnings [0.15ms]

test\policy-live.test.mjs:
(pass) S2/S3 changing one ticket preference never adopts unrelated future defaults [82.90ms]
(pass) S3 whole adoption checks both revisions and leaves the prepared work directory unchanged [65.03ms]
(pass) S3 tightening freezes caps, cancels work and replies; relaxing and adopting never regrant [93.80ms]

test\policy.test.mjs:
(pass) S1 project workspaces differ; readonly caps survive a more specific preference [3.81ms]
(pass) S2 five layers, two users, one ticket, field inheritance and scope reset [1.10ms]
(pass) S3 preview identifies live restrictions and preserves the original ticket snapshot [0.62ms]
(pass) undo walks the selected layer only; no-op and failed writes preserve revisions [0.80ms]
(pass) preview races detect policy changes and newly affected tickets; outer rollback is atomic [0.51ms]

test\recovery.test.mjs:
(pass) P5 interrupted action needs separate release and evidence; retry has a fresh ID [78.61ms]
(pass) P6 new authority invalidates a candidate and old approval; original unanswered question survives [130.19ms]
(pass) P6 missing work directory is not recreated on recovery [79.21ms]

test\workspace.test.mjs:
(pass) personal trunk preserves old edits, detects staged, unstaged, untracked and committed changes [16297.65ms]
(pass) team worktree pins original SHA on retry and preserves main, uncommitted work and old branches [3299.68ms]
(pass) ambiguous baseline, invalid branch and worktree conflicts fail without modifying user files [2544.06ms]
(pass) research captures added and edited output, rejects directory replacement and missing results [30.10ms]
(pass) non-Git existing directory checks selected files only [11.60ms]
(pass) rejects links outside the delivery directory [6.73ms]
(pass) rejects real unresolved Git merge conflicts [2200.34ms]
(pass) existing Git subdirectory scopes file evidence but retains repository HEAD and branch [6765.26ms]

 87 pass
 0 fail
 614 expect() calls
Ran 87 tests across 16 files. [42.49s]
```

## PowerShell 中文输入与人工报告 · 通过

退出码 0

```text
PASS PowerShell entry, Unicode path, multiline JSON, project guidance and local review
```

## M1 独立终端 · 通过

退出码 0

```text
PASS clean archive 0.5.0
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
Upgrade bdedc79 -> working tree 0.5.0 Bun 1.4.4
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

## 谨慎提示、人工放行与技术复评 · 通过

退出码 0

```text
PASS both roles received ASK_GUIDANCE, held choice persisted without wake, direct chat could not write
PASS project guidance present in Worker chat and absent in next active instructions immediately after withdrawal
PASS reopening original session retained hold and issued no work
PASS transcript distinguishes three agent dispatches from two operator chat inputs
PASS explicit release, blocked diagnosis, read-only clue review, evidence-backed unblock, one write and review V1
```

## 升级时保留旧人工暂停 · 通过

退出码 0

```text
Prepared cf5b5cc 0.4.1 through the original CLI, six distinct histories
PASS list/show agree after restart, original and overwritten pauses survive; no run, answer or manual delivery
PASS prior run, restored question, restriction-only pause and later rework get no false hold
PASS matching local resume works once; old write grant stays withdrawn and unresolved question gets a fresh ID
```

## 验收后反馈提醒 · 通过

退出码 0

```text
PASS blocked stayed silent; two equal-text events notified once each; new Router summarized both once; no private text or queue changes
```

## 双工单人工旅程的自动复跑 · 通过

退出码 0

```text
Isolated demo check-5525df7f
PASS choice recorded while Router offline, no wake or file until release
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

## 验收后反馈与九单总览 · 通过

退出码 0

```text
2026-12-04T14:25:55.783Z
R /osa new layout 练习页面布局
R /osa new research 调查音高抖动
R /osa grant T1 layout.txt
R /osa list
R /osa run T1
R /osa run T2
R /osa list
T1 /osa show T1
T1 我想选侧栏，可以吗？
T1 /osa answer T1 Q9999 侧栏
PASS waiting + review, no draft, chat and mistyped answer leave question open
T1 /osa answer T1 Q7 全屏
R /osa show T1
R /osa show T2
PASS Router offline decision, actual draft and both V1 prompts
R /osa feedback T1 请保留暂停按钮
R /osa run T1
R /osa show T1
R /osa accept T1 V1
T1 /osa show T1
PASS obsolete V1 refused, A offline while B online, same A session and V2 on reopening
R /osa accept T1 V2
R /osa accept T2 V1
R /osa list
PASS offline replay, unchanged post, 3 tickets, saved report
- [x] 两张主工单使用独立的会话和目录
- [x] 布局选择由 Worker 终端直接记录
- [x] 布局工单已返工并验收新版
- [x] 只读调查单已验收，仍无写入授权
- [x] 样稿仍与最后一次受控写入的摘要一致
- [x] 布局 Worker 至少打开两次，沿用原会话
- [x] 可选渠道只有一条已核对回帖和一次有效决定
- [x] 演示模型已停止
After late feedback: accepted delivery null reason 验收后收到新反馈。历史验收保留，已撤下当前交付。继续工作请明确 reopen
R /osa list
PASS 3 tickets: T1  历史已验收 · 1 条反馈待处理  layout / offline  练习页面布局  查看 /osa show T1，如需继续请在 Router 用 /osa reopen T1
R /osa show T1
PASS V2 acceptance retained in history, explicit reopen paused with no write grant, T2 still accepted
T1 /osa show T1
PASS offline queue resumed on Worker open, V3 contains new feedback, distinct V2/V3 acceptances
R /osa list
PASS 9 tickets: T1  历史已验收 · 1 条反馈待处理  layout / offline  练习页面布局  查看 /osa show T1，如需继续请在 Router 用 /osa reopen T1
R /osa show T1
PASS details retain late feedback on the busy dashboard

Local evidence directory (retained): <demo>\osa-review-oLiJA8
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
