param(
  [Parameter(Position=0)][ValidateSet('new','resume','router','worker','status','stop','cli')]
  [string]$Action = 'status',
  [string]$Run,
  [string]$Ticket,
  [string[]]$CommandArgs = @(),
  [Parameter(ValueFromPipeline=$true)][string]$InputJson,
  [switch]$NoWindow
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$bun = Join-Path (Split-Path -Parent $PSScriptRoot) '.runtime/node_modules/bun/bin/bun.exe'
if (!(Test-Path -LiteralPath $bun)) { throw 'Run .\scripts\setup-runtime.ps1 first.' }
$params = @($Action, ('run=' + $Run), ('ticket=' + $Ticket), ('quiet=' + [bool]$NoWindow)) + $CommandArgs
$OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($PSBoundParameters.ContainsKey('InputJson')) {
  $InputJson | & node (Join-Path $PSScriptRoot 'control.mjs') @params
} else {
  & node (Join-Path $PSScriptRoot 'control.mjs') @params
}
if ($LASTEXITCODE -ne 0) { throw "Demo command failed ($LASTEXITCODE)." }
