// The notification-area icon. Node has no window toolkit, so the daemon runs this PowerShell script hidden and talks to
// it in JSON lines (daemon -> script on stdin, script -> daemon on stdout). Windows PowerShell ships with Windows and
// WinForms ships with it, so the executable stays one file with no native add-ons.
//
//   daemon -> script   {"type":"state","status","tooltip","pending","updateLabel","updateId","updateEnabled"}
//                      {"type":"balloon","title","text"}
//                      {"type":"click","id"}   (test hook: press a menu item)   {"type":"dump"}   (test hook: describe the menu)
//   script -> daemon   {"type":"ready"}   {"type":"click","id":"open|restart|check|quit"}   {"type":"menu",...}
//
// When stdin closes (the daemon is gone) the icon removes itself, so a crashed daemon leaves no ghost icon behind.
// Keep this file ASCII: everything shown to the user arrives over stdin.
export const TRAY_SCRIPT = String.raw`
param([string]$IconForDark, [string]$IconForLight)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
# A tray icon must never pop up a dialog: errors in event handlers go to stderr (the daemon logs them) and the icon carries on.
[System.Windows.Forms.Application]::SetUnhandledExceptionMode([System.Windows.Forms.UnhandledExceptionMode]::CatchException)
[System.Windows.Forms.Application]::add_ThreadException({ param($sender, $e) $where = ''; if ($e.Exception.ErrorRecord) { $where = ' at ' + ($e.Exception.ErrorRecord.InvocationInfo.PositionMessage -replace '\s+', ' ') }; [Console]::Error.WriteLine('Tray: ' + $e.Exception.Message + $where) })
[System.Windows.Forms.Application]::EnableVisualStyles()

function Send($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 5
  $sb = New-Object System.Text.StringBuilder
  foreach ($c in $json.ToCharArray()) {
    if ([int]$c -gt 127) { [void]$sb.AppendFormat('\u{0:x4}', [int]$c) } else { [void]$sb.Append($c) }
  }
  [Console]::Out.WriteLine($sb.ToString())
  [Console]::Out.Flush()
}

$script:updateId = 'check'
$script:pending = 0

$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Text = 'Review hub'

# The mark is white on a dark taskbar and black on a light one; Windows says which in this registry value.
$script:iconPath = ''
function Get-ThemeIcon {
  $light = 0
  try { $light = [int](Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name 'SystemUsesLightTheme' -ErrorAction Stop).SystemUsesLightTheme } catch { }
  if ($light -eq 1) { $IconForLight } else { $IconForDark }
}
function Set-TrayIcon {
  $path = Get-ThemeIcon
  if ($path -eq $script:iconPath) { return }
  $fresh = New-Object System.Drawing.Icon($path, [System.Windows.Forms.SystemInformation]::SmallIconSize)
  $old = $icon.Icon
  $icon.Icon = $fresh
  $script:iconPath = $path
  if ($old) { $old.Dispose() }
}
Set-TrayIcon

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$header = $menu.Items.Add('Review hub')
$header.Enabled = $false
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$open = $menu.Items.Add('Open dashboard')
$open.Font = New-Object System.Drawing.Font($open.Font, [System.Drawing.FontStyle]::Bold)
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$restart = $menu.Items.Add('Restart')
$update = $menu.Items.Add('Check for updates')
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$quit = $menu.Items.Add('Quit')
$icon.ContextMenuStrip = $menu

$open.add_Click({ Send @{ type = 'click'; id = 'open' } })
$restart.add_Click({ Send @{ type = 'click'; id = 'restart' } })
$update.add_Click({ Send @{ type = 'click'; id = $script:updateId } })
$quit.add_Click({
  if ($script:pending -gt 0) {
    $answer = [System.Windows.Forms.MessageBox]::Show("$($script:pending) review(s) are still waiting for you. Quit anyway?" + [Environment]::NewLine + 'Your reviews are kept; the hub starts again when an agent next asks for one.', 'Review hub', 'YesNo', 'Question')
    if ($answer -ne 'Yes') { return }
  }
  Send @{ type = 'click'; id = 'quit' }
})
$icon.add_MouseClick({
  param($sender, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Send @{ type = 'click'; id = 'open' } }
})

# stdin is read on another thread and handed over through a queue the UI thread drains.
$queue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
$reader = [powershell]::Create()
$reader.Runspace = [runspacefactory]::CreateRunspace()
$reader.Runspace.Open()
[void]$reader.AddScript({
  param($queue)
  while ($null -ne ($line = [Console]::In.ReadLine())) { $queue.Enqueue($line) }
  $queue.Enqueue('__eof__')
}).AddArgument($queue)
[void]$reader.BeginInvoke()

function Handle($line) {
  $m = $line | ConvertFrom-Json
  switch ($m.type) {
    'state' {
      # Convert everything first: a message that cannot be read applies nothing.
      $status = [string]$m.status
      $tooltip = [string]$m.tooltip
      if ($tooltip.Length -gt 63) { $tooltip = $tooltip.Substring(0, 63) }
      $label = [string]$m.updateLabel
      $enabled = [bool]$m.updateEnabled
      $id = [string]$m.updateId
      $pending = [int]$m.pending
      $header.Text = $status
      $icon.Text = $tooltip
      $update.Text = $label
      $update.Enabled = $enabled
      $script:updateId = $id
      $script:pending = $pending
    }
    'balloon' {
      $icon.BalloonTipTitle = [string]$m.title
      $icon.BalloonTipText = [string]$m.text
      $icon.ShowBalloonTip(6000)
    }
    'click' {
      $item = @{ open = $open; restart = $restart; check = $update; quit = $quit }[[string]$m.id]
      if ($item) { $item.PerformClick() }
    }
    'dump' {
      Send @{ type = 'menu'; icon = $script:iconPath; header = $header.Text; tooltip = $icon.Text; update = $update.Text; updateEnabled = $update.Enabled; items = @($menu.Items | ForEach-Object { $_.Text }) }
    }
  }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 120
$timer.add_Tick({
  $line = $null
  while ($queue.TryDequeue([ref]$line)) {
    if ($line -eq '__eof__') {
      $timer.Stop()
      [System.Windows.Forms.Application]::Exit()
      return
    }
    try { Handle $line } catch { [Console]::Error.WriteLine($_.Exception.Message) }
  }
})

$themeTimer = New-Object System.Windows.Forms.Timer
$themeTimer.Interval = 3000
$themeTimer.add_Tick({ try { Set-TrayIcon } catch { } })

try {
  $icon.Visible = $true
  $timer.Start()
  $themeTimer.Start()
  Send @{ type = 'ready' }
  [System.Windows.Forms.Application]::Run()
} finally {
  $icon.Visible = $false
  $icon.Dispose()
}
`;
