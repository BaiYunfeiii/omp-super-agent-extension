# 真实终端验收 · 记录选择后等待，按新线索复评

2026-12-04，在 Windows 10.0.26200、Bun 1.4.4、OMP 19.2.1 上实测。正常 Windows 权限下五步通过。受限环境的占用查询返回 unknown，保留原进程完成其余检查。两次退出码均为 0。

从仓库根目录运行[验收脚本](../../../test/intervention.mjs)。先按[安装说明](../../runtime.md)准备运行时。

```powershell
& .\.runtime\node_modules\bun\bin\bun.exe test/intervention.mjs
```

脚本使用独立临时目录、真实 OMP 终端和本机回环脚本模型。由终端或公开 CLI 提交工单操作，不直接改数据库。退出后清理本次临时目录。若看到 `LIMIT`，表示此次环境不能可靠查询 Windows 会话锁，脚本会留在原进程继续验证其他步骤，不能据此宣称重开路径通过。

## 验收路径

1. 通过项目策略预览和应用，写入“沿用现有间距，导航变化先问”的独特标记。分别向 Router 和 Worker 发起模型请求，检查模型实际收到的当前指令。
2. 提前授权一个文件。Worker 正式提问，用户直接输入 `/osa hold-answer T1 Q编号 选择A`。核对选择、来源、保持等待和空队列。再问进度，让模型尝试写入同一文件，核对未生成文件。
3. 撤回项目提问偏好，不另行采纳工单策略。下一轮普通直聊核对当前系统指令已无该标记。历史消息仍可能保留原话，撤回不改写旧对话。
4. 退出再打开同一 Worker。核对会话 ID、人工等待编号均未变，未投递实施请求。用 `/osa resume T1 H编号` 明确放行。
5. Worker 报告缺少布局尺寸。用 `/osa clue T1 B编号 BASELINE_320` 提供具体线索。复评时第一次写入仍应被拒。Worker 登记解除依据后才可继续，在原授权范围写入并交付 V1。检查工单历史，仅有一次成功写入。

## 实际发现

首轮实测中，普通直聊携带了提问指引，但原自动派单入口没有在模型当前的 system 或 developer 指令中带上同一份指引。即使用户角色消息中的工单 JSON 已包含项目偏好，单看它也会漏掉这个差异。

改用带来源标记的消息入口后，脚本逐次检查 Router、Worker 直聊、自动投递以及工具续轮的实际请求。均包含 `ASK_GUIDANCE`。撤回项目偏好前含本次独特标记，撤回后的当前指令不再含它。另从原生会话日志核对，三次自动派单均为 `attribution=agent`，两次直接输入均为 `attribution=user`。仅看消息的 `role=user` 无法区分二者。

正常权限下的末尾记录如下。

```text
PASS reopening original session retained hold and issued no work
PASS transcript distinguishes three agent dispatches from two operator chat inputs
PASS explicit release, blocked diagnosis, read-only clue review, evidence-backed unblock, one write and review V1
```

## 证据边界

模型输出和操作顺序均由脚本指定。此测试可核实提问准则是否送到模型、已确认选择与人工放行能否分离，以及受控写入与技术复评的顺序。真实模型面对日常需求时，是否问得早、问得准、推荐是否有帮助，仍需独立观察。这里不会联系真实账号或外部渠道。
