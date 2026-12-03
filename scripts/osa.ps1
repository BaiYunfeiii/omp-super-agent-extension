$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$bun = Join-Path $root '.runtime/node_modules/bun/bin/bun.exe'
if (!(Test-Path -LiteralPath $bun)) { $bun = 'bun' }
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $OutputEncoding
if ($MyInvocation.ExpectingInput) {
    $input | & $bun (Join-Path $root 'bin/osa.mjs') @args
} else {
    & $bun (Join-Path $root 'bin/osa.mjs') @args
}
exit $LASTEXITCODE
