# P1 实验 · Router 退出后还能操作 Worker 吗？

[所属 PoC 001](../../docs/poc/001-persistent-workers/README.md) · [共享终端环境](fixture.mjs)也供[多入口答复实验](../decisions/README.md)复用。

2026-12-03 在 Windows 10.0.26200、Bun 1.4.4、OMP 19.2.1 上，两种退出方式均通过。结论仅适用于独立终端宿主持有两个进程的情形。

| Router 如何退出 | 退出后向 Worker 输入新命令 | Worker 身份 | Worker 最后退出 |
| --- | --- | --- | --- |
| 输入 `/quit` | 执行成功 | PID 和 Session ID 均保持 | `/quit` 返回 0 |
| 强制结束实验 Router 的伪终端进程 | 执行成功 | PID 和 Session ID 均保持 | `/quit` 返回 0 |

[探针](probe.mjs)用随 OMP 安装的 `pi-natives` 建立两个 Windows ConPTY，无需打开可见窗口。两个真实 OMP 进程都必须报告交互界面可用，且标准输入、输出连接终端。Router 收到测试命令后写下启动标记，由仍然存活的实验宿主启动 Worker。探针在 Router 退出前后分别向 Worker 输入不同的斜杠命令，以实际写出的两份标记核对身份。只检查 PID 存在无法证明终端还能处理输入。

实验使用独立临时目录和本地空模型配置，关闭首次向导、更新检查与跨实例消息，拦截 OMP 主进程的 fetch。全程无需模型请求或个人账号。首次试跑发现会话启动事件早于新用户向导完成，因此产品不能单凭该事件宣称终端已可交互。

## 复跑

在本仓库根目录运行。示例借用同级旧实验已安装的依赖，也可将两个路径改为任何相同版本的 Bun 和模块目录。模块目录需包含 `@oh-my-pi/pi-coding-agent`、`@oh-my-pi/pi-natives` 及对应平台依赖。

```powershell
$modules = '../omp-super-agent/node_modules'
$bun = Join-Path $modules 'bun/bin/bun.exe'
& $bun experiments/terminal/probe.mjs $modules
& $bun experiments/terminal/probe.mjs $modules --crash
```

两次都应打印 `PASS` 并返回 0。探针结束后清理自己的临时目录。

## 仍需验证

本实验只覆盖 [P1](../../docs/verification.md) 的进程隔离与交互部分。两个进程是同一实验宿主下的同级进程，不能据此推断由 Router 直接派生的子进程也会存活。尚未验证实际 Windows Terminal 的窗口启动和定位、终端宿主整体关闭、在途模型执行、工单离线判定或跨重启恢复。
