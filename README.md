# OMP Super Agent Extension

让一个人可以同时带着几张工单工作。你可以让 Router 统一协调，也可以直接进入某个 Worker，讨论方案、改变要求、验收结果。关闭终端后，下一次仍能找到原工单。

**当前处于技术验证阶段，尚无可安装的产品扩展。** 本仓库从 2026-12-03 起使用 `main` 主干，集中维护新版产物。默认策略可随使用反馈修订。拟议产品接口与实验命令分开维护。

首轮已验证[独立交互终端](experiments/terminal/README.md)和[跨会话答复、离线收件与中断恢复](experiments/session/README.md)的部分行为。参见[第一次双评审与取舍](docs/review-01.md)。实际窗口管理、并发接管和会话损坏后的接续仍待验证。

## 已确定的方向

- 只面向 Oh My Pi（OMP）。Router 和 Worker 各用独立、持久的顶层会话，共用一个 Extension。用户可直接操作任一会话。
- 临时 Subagent 用于可低成本重做的工作。需要长期等待、独立验收或跨重启接续的工作交给 Worker。
- Listener 是独立的普通程序。首版预留双向消息接口，具体 IM、看板和代码平台可单独接入。
- 借鉴 [DeepSeek Superagent 原型](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4) 的协作经验，无 DSH 运行依赖。暂缓跨 Agent 兼容层、独立 Web 面板和常驻调度服务。

## 上一版留下的经验

上一版用脚本模型验证过重复收件、提问、明确答复、重启后读取工单与回执。保留这些可观察的行为作为回归目标。用户直接与 Worker 对话后，Router 需要及时知道决定和结果。完整对话由 OMP 保存。

原生隔离 Subagent 的目录可能被清理，OMP 19.2.1 的[恢复逻辑](https://github.com/can1357/oh-my-pi/blob/v19.2.1/packages/coding-agent/src/task/persisted-revive.ts#L163-L184)也排除了这种会话。因此长期工单独立绑定顶层会话与项目选定的工作目录。代价是需要解决跨会话投递、占用检查和恢复。

## 从哪里开始

| 想了解的问题 | 文档 |
| --- | --- |
| 哪些行为沿用 DSH？个人偏好、项目约定和单次要求怎么组合？ | [协作策略与默认值](docs/policy.md) |
| 关闭 Router 后如何收件？Worker 崩溃或迟到怎么办？ | [通信、状态与恢复](docs/reliability.md) |
| 哪些结论必须先做实验？怎样判定通过？ | [验证顺序与验收场景](docs/verification.md) |
| 工单、派工、会话和授权分别指什么？ | [术语](GLOSSARY.md) |

## 一条典型路径

你在 IM 里说“调查订单取消后仍能打开的问题，只查原因”。Listener 验明来源并投递。Router 确认项目和归属，Worker 保存证据。你直接进入 Worker 说“可以修，先给我看差异”。新的授权和暂停条件同步到工单。此时即使 Router 已退出，Worker 仍可在原终端工作。下次打开任一 Router 都能看到待验收的具体版本。

同样的请求在个人项目可以交付本地差异，在团队项目可以按授权交付草稿 MR。二者共用同一套消息确认、问题校验和故障恢复机制。
