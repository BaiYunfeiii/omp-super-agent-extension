param([switch]$Reinstall, [switch]$Offline)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $root '.runtime'
$manifest = Join-Path $PSScriptRoot 'runtime'
$stamp = Join-Path $target '.installed-lock'
$hash = (Get-FileHash -LiteralPath (Join-Path $manifest 'package-lock.json') -Algorithm SHA256).Hash

if (!(Test-Path -LiteralPath $target)) {
    New-Item -ItemType Directory -Path $target | Out-Null
}
if ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw '.runtime must be a local directory, not a link.'
}

Push-Location -LiteralPath $target
try {
    $installed = (Test-Path -LiteralPath $stamp) -and ((Get-Content -LiteralPath $stamp -Raw).Trim() -eq $hash)
    if ($Reinstall -or !$installed) {
        Set-Content -LiteralPath $stamp -Value 'installing' -Encoding ascii
        Copy-Item -LiteralPath (Join-Path $manifest 'package.json'), (Join-Path $manifest 'package-lock.json') -Destination $target
        $mode = if ($Offline) { '--offline' } else { '--prefer-offline' }
        & npm.cmd ci --workspaces=false --include=optional --ignore-scripts=false --no-audit --no-fund --update-notifier=false $mode
        if ($LASTEXITCODE -ne 0) { throw 'npm ci failed. Check registry access or the local npm cache.' }
    }

    # Verify with an isolated profile under .runtime, without reading personal OMP settings.
    @'
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { mkdirSync } = require('node:fs');
const home = join(process.cwd(), 'check-home');
mkdirSync(home, {recursive:true});
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(path|pathext|systemroot|systemdrive|windir|comspec|temp|tmp)$/i.test(k)));
Object.assign(env, {
  HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
  PI_CODING_AGENT_DIR: join(home,'agent'), OMP_DAEMON_DIR: join(home,'daemon'),
});
function check(args) {
  const result = spawnSync(join(process.cwd(),'node_modules/bun/bin/bun.exe'), args,
    {env, encoding:'utf8', windowsHide:true, timeout:30000});
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(result.stderr || 'Runtime check failed');
  return result.stdout.trim();
}
const versions = require('./package.json').dependencies;
const bun = check(['--version']);
const omp = check(['node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js','--version']);
if (bun !== versions.bun || omp !== 'omp/'+versions['@oh-my-pi/pi-coding-agent'])
  throw Error('Runtime version mismatch: '+bun+' / '+omp);
check(['-e', 'import {PtySession} from "./node_modules/@oh-my-pi/pi-natives/native/index.js"; if(typeof PtySession!=="function") throw Error("Missing native PTY");']);
console.log('Verified Bun '+bun+', OMP '+omp+', native PTY.');
'@ | node
    if ($LASTEXITCODE -ne 0) { throw 'Runtime verification failed. Close local sessions and retry with -Reinstall.' }
    Set-Content -LiteralPath $stamp -Value $hash -Encoding ascii
    Write-Output "Runtime ready: $target"
} finally {
    Pop-Location
}
