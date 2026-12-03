# M4 策略解析与变更验收

2026-12-04。实现见[偏好解析](../../../src/policy.mjs)和[在途工单适用规则](../../../src/preferences.mjs)，长期约定见[协作策略](../../policy.md)。下列 JSON 是共享操作的参数示例。CLI 可以用 `osa 操作名 -` 从标准输入读取一个 JSON 对象。

## 查看、预览、应用、撤销

普通偏好按 default、user、project、personal-project、ticket 依次细化。user 是本机偏好名，缺省为 default。它不能代替身份认证。

1. 调用 `policy.show`，传 `{"user":"alice","project":"practice"}` 或 `{"id":"工单号"}`。values、sources 和 layers 解释当前配置，choices 列出可选值。查看已有工单时，snapshot 是此前采纳的快照，effective 是该单适用的策略。实际权限还受明确授权、来源和工具限制。
2. 调用 `policy.preview`，传 `{"scope":"personal-project","user":"alice","project":"practice","patch":{"notify":"blocked"}}`。before 和 after 展示配置，affected 列出受影响的工单。逐单查看 effectiveBefore、effectiveAfter、adoptedFields、tightened 和 clearGrant。普通默认值改变时，已有工单可能列在影响范围内但继续使用旧偏好。预览不会唤醒 Worker 或修改数据。
3. 调用 `policy.apply`，传同样参数，加 `expectedVersion`（上一步 version，数字）。可再传 `expectedImpact`（上一步 impact），让工单集合或版本变化也使预览失效。冲突后重新预览。版本全库递增，其他范围的修改也会使旧版本过期。
4. 仅恢复某字段继承时传 `"patch":{"notify":null}`。清空该层时传 `"reset":true` 替代 patch。撤销最近一次修改时用 `"undo":true` 预览，再用 `policy.undo` 提交同范围和版本。撤销历史按各层分别回退，撤销操作也留下记录。

## 在途工单何时改变

- **只改一项。** 使用 `{"scope":"ticket","id":"T1","patch":{"notify":"blocked"}}` 时，仅更新该单的通知偏好。项目后来改成调查可自动验收，也不会随之套用。移除或撤销覆盖后，仅相关字段恢复当前继承值。readonly 同时影响可写限制。混合快照中的 versions 和 sources 逐项记录出处。
- **整套采纳。** 用 `policy.adopt.preview` 传 `{"id":"T1"}`。核对 effectiveAfter、clearGrant 和 actualWorkspace，再向 `policy.adopt` 提交 id、rev 和 expectedVersion。工单或配置任一版本变化均需重新预览。实际工作目录沿用原安排。
- **收紧后恢复。** 禁写或仅本地回写立即约束受影响工单。收紧写入会撤销文件授权，取消未执行待办，已开始的动作需要核对。原问题不会自动得到答复。重新放宽或撤销配置时，旧单仍保留限制。先检查各层是否都已允许，按上一步重新采纳。恢复文件修改还需重新 `grant` 和明确继续。恢复回写需核对连接发送许可，再用 `listener.allowReply` 传 `{"id":"T1","allow":true}`。旧待发动作不会自动重试。
- **审批方式改变。** 若工单明确切换是否需先审核方案，旧方案批准失效，已有文件授权也会清除。按新策略核对后重新授权。

## 取值

每行首项为默认值。解析器提供有效偏好，具体动作仍由执行入口核对权限和实现支持范围。

| 字段 | 取值与含义 |
| --- | --- |
| notify | important 重要节点、blocked 阻塞提醒、progress 阶段摘要 |
| acceptance | manual 人工验收、auto-readonly 仅允许适用的低风险只读报告自动结单 |
| proactive | observe 记录推断、off 跳过推断、auto 允许按已授权规则处理推断。显式交办另行判断 |
| reply | local 仅本地、origin 允许按来源权限回原线程 |
| workspace | auto 由项目决定、worktree 独立工作树、current 现有目录、readonly 只读、research 调研工作区 |
| autonomy | authorized 在授权内推进、plan 先看方案 |
| split | independent 按独立验收拆分、together 倾向同一工单 |
| wake | manual 手动启动、explicit 允许已配置的启动者处理明确请求 |
| writable | true 仍需实际授权、false 禁止写入 |

任一适用层显式禁止写入或指定 readonly 时，有效 writable 为 false。调研目录本身不授予权限。任一层显式 local 时，其他层不能开放外发。解除限制须调整原层。偏好放宽不会自动放行在途动作，项目目录变更也不自动搬迁当前工单。

## 复跑和边界

在仓库根目录运行 `bun test ./test/policy.test.mjs ./test/policy-live.test.mjs`。Windows、Bun 1.4.4 实测 8 项通过，共 73 个断言。

- [策略解析测试](../../../test/policy.test.mjs)使用内存 SQLite 和合成工单，覆盖 S1 的项目差异、S2 的用户隔离和继承、S3 的预览与收紧识别，另测错误输入、过期版本、影响范围变化和外层事务回滚。
- [在途集成测试](../../../test/policy-live.test.mjs)通过真实工单操作核对单字段变更、继承与撤销、整套采纳的双版本校验、目录不迁移、权限收紧及放宽后不恢复旧待办与回写许可。回归场景特别验证仅改变通知不会让原本人工验收的调查单自动结单。

上述测试不检查终端通知的呈现方式、模型是否遵循拆单偏好或真实平台行为。
