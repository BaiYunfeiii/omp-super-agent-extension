# M4 · 本机 Listener 接入与验收

> 本文保留 M4 时的同步收件示例。当前主干默认将新请求交给主 Router，可能调用模型并先返回排队回执。迁移旧适配器、指定专属 Router 或保留同步直建，请先看[当前收件说明](../../workbench.md#本机-http-收件)。

Listener 是普通程序，负责平台登录、核实事件和操作者、过滤自身回声、保存补读游标及真正的外发。它可以调用 CLI，也可以参考 [Bun 示例](../../../examples/listener.mjs)。OMP 全部退出时仍可收件。命令成功表示本机状态已提交，实际执行要等 Worker 运行。

**信任范围**　同一台机器、同一可信系统账号。不要直接把 CLI 暴露到网络。只允许经过平台验证的数据进入适配器。连接实例、身份和操作类别应来自可信配置与平台元数据，不能由消息正文指定。本机偏好名用于区分设置，无法隔离同账号的其他程序。平台重试与补读应复用稳定事件标识，编辑事件使用新修订标识。

## 最小接入示例

从仓库根目录在**独立演练环境**运行。先将 `OSA_HOME` 指向演练状态，登记名为 `shop` 的项目。默认只收不发。所有操作均可用 `osa listener.<操作> -` 从标准输入读一个 JSON 对象，标准输出为 JSON。以下 PowerShell 示例仅含 ASCII，避免终端编码差异。

```powershell
'{"source":"demo-im","project":"shop","spaces":["group"],"actors":["me"]}' | bun bin/osa.mjs listener.register -
'{"version":1,"source":"demo-im","space":"group","thread":"returns","eventId":"m1","actor":{"id":"me","kind":"person"},"kind":"request","text":"Investigate only"}' | bun examples/listener.mjs ingest
'{"source":"demo-im"}' | bun bin/osa.mjs listener.events -
bun examples/listener.mjs outbox demo-im
```

重复投入相同事件应返回同一 receiptId 和 `duplicate:true`。同实例、同空间、同事件标识而内容不同会被拒绝。收件结果中的 status 说明此次处置。首次明确交办或有效答复符合 explicit 唤醒偏好时可返回 wakeCandidate。它只是提示，本机启动者仍须核对当前权限和占用。示例不自动拉起会话。

## 登记、绑定与路由

- **register** 按 source 全量替换配置。需要 project、spaces 和 actors。enabled 默认 true，collectOnly 和 send 默认 false。停用后拒绝收件；只收集时保留事件待人工处置。连接实例固定项目和偏好用户，另接项目时新建实例。用 **sources** 查看配置。
- **ingest** 使用上例的事件格式。thread 可以是 IM 线程、看板卡片或 MR 讨论的稳定引用，把资源类型编码进平台 ID 以避免同号碰撞。actor.kind 可为 person、bot 或 system。只有获准的人类操作者可以交办、答复、收紧权限。未登记的空间被拒绝。每条事件最多 64 Ki 个 JSON 字符。
- **request** 在未绑定线程创建只读工单，原线程作为唯一可选回复地址。已绑定时作为反馈。**feedback** 需要明确归属。**answer** 还需 question 字段指向当前问题。**restrict** 要求收紧写入；可用独立的 `restrict:true` 与答复同时投递，使迟到的选择不妨碍收紧。外部消息不能扩大授权。
- **event** 表达普通看板、CI 等事实，需要 type，可带 text 和 data。已有绑定时只记录上下文。新事件按[项目主动策略](policy.md)决定是否评估。off 跳过，observe 对匹配事件记录 wouldAccept，auto 只为匹配项创建只读工单。规则例为 `"autoRules":[{"type":"ci.failed","actorKind":"bot","actor":"build","contains":"main"}]`。未指定账号的规则仅匹配获准的人类；机器人或系统必须显式匹配类别和账号。contains 是可选的区分大小写的文字子串。显式交办不受主动模式影响。
- **bind** 需要 source、space、thread 和 id（工单号）。同一话题可以绑定多单，同一工单可以绑定多个输入。已有本地工单首次关联时，可显式传 `origin:true` 选定唯一回复话题。**links** 按 id 查询。没有选为原话题的关联只能收件。
- 多个候选时，可在已绑定的范围内用 id 指定目标。归属不明或传 `clarify:true` 时先保持待处理。无绑定且可能涉及旧单时，适配器应明确请求澄清。首版按结构化关联路由，不自动判断两个不同话题是否语义相近。
- **events** 按 source 查询原始事件、receiptId 和处置结果。本机操作者可用 **resolve** 处置待澄清、仅收集、观察等记录，传 receiptId、text（原话之外的澄清或理由），并选择 id、`create:true` 或 `ignore:true` 之一。新授权仍需本地明确操作。例为 `{"receiptId":"…","id":"T1","text":"订单，只查原因"}`。

## 回写与未知结果

1. 联调时先把项目 reply 偏好设为 origin，再登记 `send:true`。只有获准回写的原话题可以收到通知。未获得原话题许可的已有关联可用 **allowReply** 传 id 和布尔 allow 单独控制，还要满足项目与工单限制。换配置或收紧权限不会复活已撤销的发送。
2. 问题和报告自动通知只包含工单号及必要提示，消息信封保留问题或版本引用，供回复匹配。不会自动复制私聊正文、问题全文或报告内容。本机操作者可用 **reply** 提交已审阅的 id 和 text 到原话题。该操作每次调用都新建一条消息，调用结果不明时先查 **outbox**。
3. **pull** 按 source 一次领取至多一条，返回 `messages` 数组。发送前立即用 **check** 复核 source、operationId 和 claim，只有 allowed 为 true 才能发送。领取期限 60 秒。向平台传稳定的 operationId 作为幂等键。检查与真正发帖之间仍可能发生变化。
4. **settle** 带同一组引用和 status。done 需 externalId，retry 仅用于已知没有发送的情况，rejected 表示明确拒绝，unknown 表示可能已发。可加 reason。重复提交相同领取的相同结果不会重复发帖，旧领取不能覆盖新领取。
5. 已领取但到期或被撤回时保守转为 unknown。**outbox** 按 source 查询。先在平台核对，再用 **reconcile** 提交 source、operationId、当前 unknown 记录的 claim、evidence 和 done、retry 或 rejected 之一。done 同样需要 externalId。无法核实就保留 unknown。确认未发且当前仍允许回复时，retry 才会重新排队。

`bun examples/listener.mjs simulate-send demo-im` 仅用于独立演练环境。它会打印一条待发消息并用模拟平台 ID 将该条目标记为已发送。不会真的联系外部平台。

## 验证证据

[独立测试](../../../test/listener.test.mjs)使用真实 SQLite、策略与 Listener 实现，工单动作使用替身。Windows、Bun 1.4.4 运行 `bun test ./test/listener.test.mjs`，用例已通过，准确计数见[统一回归](verification.md)。覆盖推断规则、澄清、身份校验、重放、迟到撤权、私聊隔离、领取失效、未知核对和权限收紧。

[集成测试](../../../test/listener-integration.test.mjs)使用独立临时状态、真实 Store 和 CLI，运行 `bun test ./test/listener-integration.test.mjs`。最终验收结果以 M4 交付报告为准。平台身份验证、消息补读和真实外部发送仍由各自适配器联调。
