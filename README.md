# OMP Super Agent Extension

用原生 OMP 终端协调多张长期工单。Router 统一查看任务，每个 Worker 独立对话和恢复。你可以直接给 Worker 答复、要求返工并验收指定版本。

**本地 MVP 0.5.0 · 等待用户验收。** 适用于 Windows x64 上的可信本机环境。验证基线为 OMP 19.2.1。未发布到包注册表。

[产品 Backlog](docs/backlog.md) · [0.5.0 改动与验收](docs/releases/0.5.0/README.md) · [完整回归记录](docs/releases/0.5.0/verification.md)

默认在重要分歧前提问。想先记录决定、稍后再做时，用 `hold-answer`。人工等待需要当前编号明确放行，技术阻塞可按新线索只读复评。升级前先退出旧版本并备份状态。

## 先体验，再接入真实项目

1. [亲手验收，约 15 分钟](demo/README.md)。在仓库根目录用 PowerShell 7 运行 `.\demo\start.ps1 new -Run morning`。示例使用独立配置和本地脚本模型。可选[离线消息旅程](demo/channels.md)。
2. [核对 0.5.0 验收结果](docs/releases/0.5.0/README.md)和[可复跑证据](docs/releases/0.5.0/verification.md)。模型能力、真实平台认证和外发由使用环境另行验证。
3. [准备运行环境](docs/runtime.md)，再按[使用手册](docs/usage.md)登记可信项目。真实模型可能产生费用。

## 迭代验收

- [0.5.0 · 谨慎提问、人工等待、偏好与提醒](docs/releases/0.5.0/README.md)
- [0.4.1 · 验收后的跟进提示](docs/releases/0.4.1/README.md)
- [M1 · 本地双工单](docs/releases/m1/README.md)
- [M2 · 决策与实施](docs/releases/m2/README.md)
- [M3 · 恢复与交付](docs/releases/m3/README.md)
- [M4 · 分层偏好、Listener 和统一回归](docs/releases/m4/README.md)

## 阅读入口

| 想了解什么 | 从这里开始 |
| --- | --- |
| 下一步做什么，哪些已完成或暂缓 | [产品 Backlog](docs/backlog.md) |
| 首版做什么，按什么顺序交付，怎样验收 | [本地 MVP](docs/mvp.md) |
| 系统怎样工作，为什么这样设计，什么情况下重新考虑 | [总体技术方案与架构决策](docs/architecture.md) |
| Router、Worker、工单、会话和授权分别指什么 | [术语](GLOSSARY.md) |
| 用户偏好、项目流程、单次授权如何组合 | [协作策略与默认值](docs/policy.md) |
| 哪些决定要先问人，如何逐步减少打扰 | [DSH 提问机制研究与个人策略建议](docs/research/human-intervention.md) |
| 消息怎样收发、进程怎样恢复、哪些条件必须由程序检查 | [通信、状态与恢复](docs/reliability.md) |
| 怎么判断产品行为符合设计 | [长期验收场景](docs/verification.md) |
| 设计原则、双评审、每轮文档回写与独立复核 | [仓库协作](AGENTS.md) |

## 技术验证记录

- [PoC 004 · 从开单到跨重启验收](docs/poc/004-workflow/README.md) 在同一扩展中验证正常恢复、离线撤权、写入后结果不明三条路径。
- [PoC 003 · 人工决策、权限与验收](docs/poc/003-human-decisions/README.md) 覆盖多入口竞争答复、同一回合收紧写入权限与交付版本变化。
- [PoC 002 · 并发接管与故障接续](docs/poc/002-worker-recovery/README.md) 覆盖目录竞争、残留写者、损坏会话接续与临时助手重派。
- [PoC 001 · 独立持久 Worker](docs/poc/001-persistent-workers/README.md) 包含双评审、实测结果、复跑入口和未决问题。
