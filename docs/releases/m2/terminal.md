# M2 · 原生 Worker 终端验收

2026-12-04，Windows 10.0.26200、Bun 1.4.4、OMP 19.2.1。通过 [ConPTY 驱动](../../../test/terminal-m2.mjs)运行本仓库的 `bin/osa.mjs worker T1`。使用独立临时配置、非 Git 目录、单个本机脚本模型。工单操作都经产品 CLI、终端命令或模型工具完成。驱动不写数据库。

## 复跑

先按仓库说明准备本地运行时。在仓库根目录运行：

```powershell
.\.runtime\node_modules\bun\bin\bun.exe test/terminal-m2.mjs
```

探针只授权写入临时项目中的 `layout.txt`，结束后清理本次目录。关闭临时配置的输入预测和自动标题，以免额外模型请求干扰步骤计数。

## 实测证据

| 步骤 | M2 观察 |
| --- | --- |
| 登记项目、建 T1、授权一个文件、启动独立 Worker、执行 `run` | 脚本模型收到工单上下文，通过 `osa_work` 提问，进入 waiting |
| 用户在原 Worker 终端询问进度，模型尝试写已授权文件 | 写入被拒，文件未出现，问题仍是 Q6 |
| 先提议 compact，再改为 fullscreen，确认旧候选 | 终端提示版本失效。仍待答，尚无有效决定 |
| 确认当前候选 | 只登记一份选择。来源是 worker-terminal，操作者为 operator，会话 ID 与 Worker 匹配。无需再发 run，模型收到包含 fullscreen 的后续输入 |
| 依次请求写入 other.txt 和 layout.txt | 前者拒绝且未创建，后者写入成功且内容为 fullscreen |
| 报告并退出 | 历史中 ask、answer、write 和 report 各一次。报告包含 M2_LAYOUT_READY，退出后 offline |

该轮最终输出如下。问题编号由实际工单版本产生，驱动动态读取。

```json
{"phase":"paused","presence":"offline","question":"Q6","answer":"fullscreen","steps":["ask","waiting","held","still-waiting","ungranted","granted","report","done"]}
```

M2 将报告记为接续摘要并暂停等待人工核对。自 M3 起，复跑驱动要求进入 review 并形成 V1 交付。该运行未测试用户验收或 Git 交付。终端为真实 OMP 交互会话，按键和模型回复由脚本控制，假设本机操作者可信。结果只适用于受控工具路径，无法据此宣称操作系统级隔离。
