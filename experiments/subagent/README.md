# 临时助手的扩展身份和失败重派

[所属 PoC 002](../../docs/poc/002-worker-recovery/README.md) · P2、P6 的局部验证

2026-12-03 在 Windows、Node 22.20.0、Bun 1.4.4、OMP 19.2.1 上实测通过。用真实 OMP 的 `--print` 模式和同步 `task` 工具。模型是本机回环脚本，父会话收到第一次失败报告后按预设再次派工。

| 观察 | 实际结果 |
| --- | --- |
| 哪些会话执行了同一个扩展 | 父会话和两次临时助手都触发了 `session_start` 与 `before_agent_start`，三个 Session ID 不同 |
| 怎样区分角色 | `ctx.agent.kind` 依次为 `main / sub / sub`。两次子任务均指向同一父 Agent |
| 限制谁能注册收件处理 | [实验扩展](probe.ts)用写标记代替注册消费者。加上 `kind === "main"` 条件后只有父会话写入标记 |
| 失败是否阻止继续派工 | 第一位助手遇到模拟 HTTP 400，父会话收到 failed。重派同样的小任务给另一位助手后收到 completed 和预期结果 |

因此，扩展可以在注册收件处理前先排除临时助手。Router 和长期 Worker 都是顶层会话，仍需核对工单绑定、实际 Session ID 和派工代次。标记实验没有运行真实收件箱，也没有验证切换瞬间的在途投递。角色筛选本身不提供文件或工具权限隔离。

重派只验证了机制。真实 Worker 应先检查临时助手是否留下文件或结果未知的外部操作，再判断是否适合重做。这里没有恢复失败助手，也未测试模型自主判断。

## 复跑

在新仓库根目录运行。示例只借用同级已安装的运行时和 OMP 包。运行器使用独立临时目录、合成输入和本地模型，无需个人账号。退出时清理本次临时目录。

```powershell
$modules = '../omp-super-agent/node_modules'
node experiments/subagent/run.mjs "$modules/bun/bin/bun.exe" "$modules/@oh-my-pi/pi-coding-agent/dist/cli.js"
```

[运行器](run.mjs)断言三份会话身份、唯一注册标记、失败和成功回执。通过时打印 `PASS`。末尾可传 `0` 或 `1` 设置 `task.workerThreads` 上限。两种设置均通过，线程 ID 都是 `0/0/0`，本实验只覆盖同线程顺序派工。
