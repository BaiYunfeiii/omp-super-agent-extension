# M1 · 本地双工单

2026-12-04。Windows x64、Bun 1.4.4、OMP 19.2.1。此页记录本阶段版本，后续操作以[首页](../../../README.md)为准。

## 安装与走查

先按[运行环境](../../runtime.md)安装独立依赖。在仓库根目录用 PowerShell 定义 `function osa { & .\scripts\osa.ps1 @args }`。每个终端都需要同样的入口和状态目录。也可直接调用该脚本。日常模式沿用本机 OMP 配置，模型调用可能计费。自动验收使用隔离配置与回环模型。

1. 用 `osa project alpha E:\path\a` 和 `osa project beta E:\path\b` 登记两个已有的可信目录。默认索引在用户目录的 `.omp-super-agent`，可用 `OSA_HOME` 指定本地独立目录。
2. 运行 `osa router`。在终端输入 `/osa new alpha 调查布局` 和 `/osa new beta 调查布局`。用 `/osa list` 核对两个独立编号。普通 OMP 可以用 `--extension` 指向根目录的 `index.ts`，再通过 `/osa router` 启用。
3. 在两个独立终端分别运行 `osa worker T1` 和 `osa worker T2`，按实际编号替换。M1 只允许受控的原生 read，直接发消息可与各自模型对话。至少完成一轮后核对会话落盘。
4. 退出 Router，继续使用任一 Worker。重开 Router，通过 `/osa show T1` 查看原绑定。在线时切回原窗口，正常退出后可再次运行 Worker 命令恢复。会话占用未知时停止接管。
5. `/osa stop T2` 冻结该单，退出原 Worker。若异常退出，先核对所有写者，使用 CLI `osa release T2 当前版本 已核实的退出依据`。无法核实则保持暂停。

## 验收与证据

- [存储测试](../../../test/m1.test.mjs)覆盖同名目标、重开索引、串单拒绝、停止、目录重叠、未知占用、缺失历史、意外换号与旧释放。初版 4 项、16 个断言通过。
- [独立终端报告](terminal.md)与[驱动](../../../test/terminal-m1.mjs)验证从包加载。测试由终端宿主持有独立进程，未验证按标题自动定位窗口。
- 从根目录用 `.\.runtime\node_modules\bun\bin\bun.exe test test/m1.test.mjs` 和 `.\.runtime\node_modules\bun\bin\bun.exe test/terminal-m1.mjs` 复跑。后者在 Windows 上运行，需要 tar.exe。锁查询被限制时只验证拒绝接管，正常权限下另验成功恢复。

## 双评审与取舍

本次 M1–M4 共同评审批次以 `b9e0e43` 的设计为输入。Minimalist 建议优先用原生终端、小事务和显式操作，按需手动切换。Visionary 要求持久身份、原话、历史派工和动作凭据能跨版本解释，增加 M1 到 M4 的旧单复验。采用本机 SQLite、同包命令和扩展，人工核对无法证明的退出。若需要跨机、无人值守或更强的进程隔离再评估独立宿主。

M1 以本机可信操作者和受控工具演练为限。目录检查不能替代操作系统隔离。没有覆盖任意第三方扩展、手动在别处写入、整机断电或自动窗口切换。后续迭代补充授权执行、损坏接续、验收与外部消息。
