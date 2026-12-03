# OMP Super Agent Extension

让一个人可以同时带着几张工单工作。你可以让 Router 统一协调，也可以直接进入某个 Worker，讨论方案、改变要求、验收结果。关闭终端后，下一次仍能找到原工单。

**当前阶段 M3 · 恢复与交付。** 先读[运行环境](docs/runtime.md)。本仓库使用 `main` 主干。下方 PoC 命令仅用于复查实验。

## 迭代验收

- [M1 · 本地双工单](docs/releases/m1/README.md)
- [M2 · 决策与实施](docs/releases/m2/README.md)
- [M3 · 恢复与交付](docs/releases/m3/README.md)

## 阅读入口

| 想了解什么 | 从这里开始 |
| --- | --- |
| 首版做什么，按什么顺序交付，怎样验收 | [本地 MVP](docs/mvp.md) |
| 系统怎样工作，为什么这样设计，什么情况下重新考虑 | [总体技术方案与架构决策](docs/architecture.md) |
| Router、Worker、工单、会话和授权分别指什么 | [术语](GLOSSARY.md) |
| 用户偏好、项目流程、单次授权如何组合 | [协作策略与默认值](docs/policy.md) |
| 消息怎样收发、进程怎样恢复、哪些条件必须由程序检查 | [通信、状态与恢复](docs/reliability.md) |
| 怎么判断产品行为符合设计 | [长期验收场景](docs/verification.md) |
| 设计原则、双评审、每轮文档回写与独立复核 | [仓库协作](AGENTS.md) |

## 技术验证记录

- [PoC 004 · 从开单到跨重启验收](docs/poc/004-workflow/README.md) 在同一扩展中验证正常恢复、离线撤权、写入后结果不明三条路径。
- [PoC 003 · 人工决策、权限与验收](docs/poc/003-human-decisions/README.md) 覆盖多入口竞争答复、同一回合收紧写入权限与交付版本变化。
- [PoC 002 · 并发接管与故障接续](docs/poc/002-worker-recovery/README.md) 覆盖目录竞争、残留写者、损坏会话接续与临时助手重派。
- [PoC 001 · 独立持久 Worker](docs/poc/001-persistent-workers/README.md) 包含双评审、实测结果、复跑入口和未决问题。

## 从本地开始

第一阶段的目标是用同一份扩展管理两张本地工单。即使关闭原 Router，用户仍可进入独立的 Worker 终端，并在另一条 Router 会话中找回工单、绑定和阻塞原因。无需连接 IM 或看板。

后续阶段逐步开放授权内写入、故障接续、按版本验收和外部消息接口。不同项目可以分别约定交付本地差异或按授权创建草稿 MR。
