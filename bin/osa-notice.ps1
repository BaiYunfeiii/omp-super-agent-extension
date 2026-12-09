$ErrorActionPreference = 'Stop'

function Open-Worker {
    param($Job)

    # Keep file names and environment values as data when starting the new console.
    $json = ConvertTo-Json -InputObject $Job -Compress
    $data = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
    $command = @'
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$job = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PAYLOAD__')) | ConvertFrom-Json
$env:OSA_HOME = $job.home
if ($job.omp) { $env:OSA_OMP_CLI = $job.omp }
else { Remove-Item Env:OSA_OMP_CLI -ErrorAction SilentlyContinue }
try {
    & $job.executable $job.entry 'worker' $job.id
    if ($LASTEXITCODE -ne 0) { [void](Read-Host 'Could not open this worker. Press Enter to close') }
} catch {
    Write-Host $_.Exception.Message
    [void](Read-Host 'Press Enter to close')
}
'@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command.Replace('__PAYLOAD__', $data)))
    Start-Process -FilePath (Join-Path $PSHOME 'pwsh.exe') -WindowStyle Normal -ArgumentList @(
        '-NoLogo', '-NoProfile', '-EncodedCommand', $encoded
    )
}

$job = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:OSA_DESKTOP_PAYLOAD)) | ConvertFrom-Json
Remove-Item Env:OSA_DESKTOP_PAYLOAD
if ($job.id -cnotmatch '^T[1-9]\d*$') { throw 'Invalid ticket ID.' }
if (!(Test-Path -LiteralPath $job.executable -PathType Leaf) -or !(Test-Path -LiteralPath $job.entry -PathType Leaf)) {
    throw 'The worker launcher is unavailable.'
}
if (!(Test-Path -LiteralPath $job.home -PathType Container)) { throw 'The ticket store is unavailable.' }

if ($job.action -ceq 'open') {
    Open-Worker $job
    [Console]::WriteLine('OSA_DESKTOP_READY')
    return
}
if ($job.action -cne 'notify') { throw 'Invalid desktop action.' }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$tray = [Windows.Forms.NotifyIcon]::new()
$timer = [Windows.Forms.Timer]::new()
try {
    $open = {
        try {
            Open-Worker $job
        } catch {
            [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, 'OMP Super Agent')
        } finally {
            [Windows.Forms.Application]::ExitThread()
        }
    }
    $tray.add_BalloonTipClicked($open)
    $tray.add_MouseClick({
        param($sender, $eventArgs)
        if ($eventArgs.Button -eq [Windows.Forms.MouseButtons]::Left) { & $open }
    })
    $tray.Icon = [Drawing.SystemIcons]::Information
    $tray.Text = $job.title
    $tray.Visible = $true
    $tray.ShowBalloonTip(10000, $job.title, $job.body, [Windows.Forms.ToolTipIcon]::Info)
    $timer.Interval = 300000
    $timer.add_Tick({ [Windows.Forms.Application]::ExitThread() })
    $timer.Start()
    [Console]::WriteLine('OSA_DESKTOP_READY')
    [Windows.Forms.Application]::Run()
} finally {
    $timer.Dispose()
    $tray.Visible = $false
    $tray.Dispose()
}
