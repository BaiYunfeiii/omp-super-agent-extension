# Windows 本地运行环境

首次验收建议使用仓库自己的 OMP 19.2.1、Bun 1.4.4 和原生终端模块。这样可以复跑同一组检查，也无需替换日常使用的全局版本。准备 Windows x64、PowerShell、Node.js 22 和 npm。已验证的 Node 版本为 22.20.0，npm 为 10.9.3。

## 首次安装

在仓库根目录运行以下命令。首次安装需要访问 npm，或已有完整的本机 npm 缓存。

```powershell
.\scripts\setup-runtime.ps1
```

[安装脚本](../scripts/setup-runtime.ps1)使用[依赖清单](../scripts/runtime/package.json)和[锁文件](../scripts/runtime/package-lock.json)执行 `npm ci`。安装目录为本仓库的 `.runtime/`，Git 忽略该目录。验证阶段使用单独的检查目录，核对 Bun、OMP 和原生 PTY 模块，无需模型账号。看到 `Runtime ready` 后即可使用。

- 再次运行时，锁文件未变且已有成功标记就只复查环境。
- 仅允许从本机 npm 缓存安装时追加 `-Offline`。缓存不完整时会失败。
- 锁文件变更或传入 `-Reinstall` 时会重建 `.runtime/node_modules`。先退出使用这份运行时的终端。安装目录不要放个人配置或工作成果。

## 使用本仓库的运行时

```powershell
$modules = '.runtime/node_modules'
$bun = Join-Path $modules 'bun/bin/bun.exe'
$omp = Join-Path $modules '@oh-my-pi/pi-coding-agent/dist/cli.js'
& $bun --version
& $bun $omp --version
```

早期 PoC 的复跑命令若引用同级旧仓库，将其中的 `$modules` 改为上面的路径即可。运行时安装和扩展加载是两个步骤。直接启动交互式 OMP 时会使用当前用户配置，个人验收请按[项目首页](../README.md)的引导进入隔离示例。
