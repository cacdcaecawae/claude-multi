# powershell -NoProfile -STA -File island.test.ps1
# Load only XAML and the layout helper, never the app's timers, processes, or user files.
$ErrorActionPreference = 'Stop'
$install = Join-Path $PSScriptRoot 'install.ps1'
if ([IO.File]::ReadAllBytes($install).Where({ $_ -ge 128 }, 'First').Count) { throw 'The one-line installer must survive code pages and BOM-less downloads' }
$tokens = $null; $errors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile($install, [ref]$tokens, [ref]$errors)
if ($errors) { throw ($errors | Out-String) }
$installer = [System.Management.Automation.Language.Parser]::ParseInput([IO.File]::ReadAllText($install), [ref]$tokens, [ref]$errors)
if ($errors) { throw ($errors | Out-String) }
$messages = $installer.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$msg' }, $true)
. ([scriptblock]::Create($messages.Extent.Text))
if (-not $msg.oldNode.Contains([char]0x8981) -or ($msg.oldNode -f 'v19') -notmatch 'v19$') { throw 'Installer prompt is garbled' }
Write-Output 'install from disk and decoded text ok'

Add-Type -AssemblyName PresentationFramework
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'island.ps1') -Raw -Encoding UTF8
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
if ($errors) { throw ($errors | Out-String) }
foreach ($name in 'X', 'Fit-Panel') {
  $node = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
  . ([scriptblock]::Create($node.Extent.Text))
}
foreach ($name in 'ns', 'styles', 'win') {
  $node = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq ('$' + $name) }, $true)
  . ([scriptblock]::Create($node.Extent.Text))
}
$Panel = $win.FindName('Panel'); $PanelScroll = $win.FindName('PanelScroll'); $Pill = $win.FindName('Pill')
$PillScroll = $win.FindName('PillScroll')
$Rows = $win.FindName('Rows'); $Alerts = $win.FindName('Alerts')
$win.Opacity = 0; $win.ShowActivated = $false
try {
  $Panel.Visibility = 'Visible'; $Alerts.Visibility = 'Visible'
  for ($i = 0; $i -lt 30; $i++) {
    $row = New-Object Windows.Controls.TextBlock; $row.Text = "Account $i"; $row.Height = 50
    [void]$Rows.Children.Add($row)
  }
  $PillAccts = $win.FindName('PillAccts'); $PillAccts.Visibility = 'Visible'; $win.FindName('PillName').Visibility = 'Collapsed'
  for ($i = 0; $i -lt 12; $i++) {
    $label = New-Object Windows.Controls.TextBlock; $label.Text = "Account $i"; $label.Width = 90
    [void]$PillAccts.Children.Add($label)
  }
  $win.Show(); $win.UpdateLayout()
  foreach ($size in @(@(800, 600), @(640, 360), @(360, 240))) {
    $wa = [pscustomobject]@{ Width = $size[0]; Height = $size[1] }
    Fit-Panel $wa; $win.UpdateLayout()
    # Notifications arriving after expansion share the same bounded scroll area.
    $note = New-Object Windows.Controls.TextBlock; $note.Text = 'Notification'; $note.Height = 100
    [void]$Alerts.Children.Add($note); $win.UpdateLayout()
    if ($win.ActualHeight -gt $wa.Height + 1 -or $win.ActualWidth -gt $wa.Width + 1) { throw "Window exceeds work area: $($win.ActualWidth)x$($win.ActualHeight) in $($wa.Width)x$($wa.Height)" }
    if ($PanelScroll.ScrollableHeight -le 0) { throw 'Overflow cannot scroll' }
    if ($PillScroll.ScrollableWidth -le 0) { throw 'Account strip overflow cannot scroll' }
    $PanelScroll.ScrollToBottom(); $win.UpdateLayout()
    if ([Math]::Abs($PanelScroll.VerticalOffset - $PanelScroll.ScrollableHeight) -gt 1) { throw 'Cannot reach bottom controls' }
    Write-Output "island layout $($wa.Width)x$($wa.Height) ok"
  }
  # The conversation window's XAML and size constraints parse independently of the running island.
  $node = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$script:cw' -and $n.Right.Extent.Text.StartsWith('X @') }, $true)
  . ([scriptblock]::Create($node.Extent.Text))
  $cw.Opacity = 0; $cw.ShowActivated = $false; $cw.Show()
  $sizes = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -in '$script:cw.Width', '$script:cw.Height' }, $true)
  foreach ($size in @(@(1280, 900), @(640, 360), @(360, 240))) {
    $wa = [pscustomobject]@{ Width = $size[0]; Height = $size[1] }
    foreach ($node in $sizes) { . ([scriptblock]::Create($node.Extent.Text)) }
    $cw.UpdateLayout()
    if ($cw.ActualWidth -gt $wa.Width -or $cw.ActualHeight -gt $wa.Height) { throw 'Conversation window exceeds work area' }
    $close = $cw.FindName('Close'); $point = $close.TranslatePoint((New-Object Windows.Point 0,0), $cw)
    if ($point.X -lt 0 -or $point.Y -lt 0 -or $point.X + $close.ActualWidth -gt $cw.ActualWidth -or $point.Y + $close.ActualHeight -gt $cw.ActualHeight) { throw 'Close button is clipped' }
    $scroll = $cw.FindName('ChatsScroll')
    if ($wa.Width -lt 520 -and $scroll.ScrollableWidth -le 0) { throw 'Narrow conversation content cannot scroll' }
    if ($wa.Height -lt 400 -and $scroll.ScrollableHeight -le 0) { throw 'Short conversation content cannot scroll' }
    $scroll.ScrollToBottom(); $scroll.ScrollToRightEnd(); $cw.UpdateLayout()
    if ([Math]::Abs($scroll.VerticalOffset - $scroll.ScrollableHeight) -gt 1 -or [Math]::Abs($scroll.HorizontalOffset - $scroll.ScrollableWidth) -gt 1) { throw 'Conversation content is unreachable' }
    Write-Output "island conversation $($wa.Width)x$($wa.Height) ok"
  }

  # Render the saved conversation rows and click them without opening a terminal, browser or modal dialog.
  foreach ($name in 'Esc', 'Bare', 'Ago', 'Chat-AccountName', 'Pick-Account', 'Start-AccountId', 'Add-Chat', 'Chip-Xaml', 'Paint-Chips', 'Pick-Switch', 'Switch-Chat', 'Open-WebChat', 'New-Alert') {
    $node = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    . ([scriptblock]::Create($node.Extent.Text.Replace('[void]$d.ShowDialog()', '$d.Tag.ok = $true')))
  }
  function Open-Terminal($dir, $cmd) { $script:called = "term $cmd" }
  function Run-Node($cmd, $callback) { $script:called = "node $cmd" }
  function Ask-Account($s, $own, $other) { $script:choice }
  function Say($msg) { $script:lastMessage = $msg }
  function Invoke-TestClick($button) { $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent)) }
  $script:folder = ''
  $script:data = @{ rec = 1; accounts = @(@{id='acct-1'; runway=0}, @{id='acct-2'; runway=4})
    gpt = @(@{id='gpt-1'}); gemini = @(@{id='gemini-1'; label='one'}, @{id='gemini-2'; label='two'}) }
  if ((Start-AccountId 'G1') -ne 'gpt-1' -or (Start-AccountId '2') -ne 'acct-2') { throw 'start lost account ID' }
  $cList = $cw.FindName('List')
  $script:choice = 2
  foreach ($kind in 'gem', 'sdk', 'gpt', 'claude') {
    $account = @{ gem='gemini-1'; sdk='acct-1'; gpt='gpt-1'; claude='acct-1' }[$kind]
    $s = @{id='x'; acct=0; cwd='C:\test'; title='chat'; at=1000; accountId=$account}
    $s[$kind] = $true
    $cList.Children.Clear(); Add-Chat $s
    $button = $cList.Children[0]; $sw = $button.Content.FindName('Sw')
    $script:called = $null; Invoke-TestClick $button
    $expect = @{ gem='term resume x'; sdk='node resume x'; gpt='term resume x'; claude='term resume x acct-2' }[$kind]
    if ($called -ne $expect) { throw "$kind clicked: $called, expected $expect" }
    if ($kind -in 'gpt','sdk') {
      if ($sw) { throw "$kind offers account switching" }
      Switch-Chat $s
      if ($called -ne $expect) { throw "$kind switched" }
    } else {
      if (-not $sw) { throw "$kind missing switch" }
      Invoke-TestClick $sw
      $target = if ($s.gem) { 'gemini-2' } else { 'acct-2' }
      if ($called -ne "term resume x $target") { throw "$kind switched to wrong account: $called" }
    }
    if ($s.gem -and ((Chat-AccountName $s) -ne 'Gemini A1' -or $button.ToolTip -notmatch 'one')) { throw 'Gemini label mismatch' }
  }
  $script:choice = 1; Invoke-TestClick $button
  if ($called -ne 'term resume x') { throw 'keep used a stale account number' }
  $s.pid = 55; Switch-Chat $s
  if ($called -ne 'node swap x acct-2') { throw 'swap lost account ID' }
  $s.gem = $true; $cList.Children.Clear(); Add-Chat $s
  if ($cList.Children[0].Content.FindName('Sw')) { throw 'Running agy offers a switch' }
  function Mark-Read($id) {}
  function Update-Badge {}
  function Log-Error($msg) { throw $msg }
  function Live-Pid($id) { throw 'Web alerts do not require a terminal PID' }
  function Get-CimInstance { throw 'A web agent has no attach process' }
  $failed = New-Alert @{kind='done'; failed=$true; msg='Unsent'} (Get-Date)
  $question = New-Alert @{kind='ask'; async=$true; msg='Question'} (Get-Date)
  if ($failed.Children[0].Child.Text -ne [char]0xE7BA -or $question.Children[0].Child.Text -ne [char]0xE897) { throw 'Wrong notification icon' }
  foreach ($kind in 'gpt','gem') {
    $s = @{ id="web-$kind"; web=$true; agent=$true; pid=55; cwd='C:\test'; title='web'; acct=0; at=1000 }
    $s[$kind] = $true
    $cList.Children.Clear(); Add-Chat $s
    $button = $cList.Children[0]
    if ($button.ToolTip -match '\u7ec8\u7aef' -or $button.ToolTip -notmatch '\u7f51\u9875') { throw "Wrong tooltip for $kind" }
    $script:called = $null; Invoke-TestClick $button
    if ($called -ne "node web open web-$kind") { throw "Web list clicked: $called" }
    $script:called = $null
    $alert = New-Alert @{id=$s.id; agent=$true; title='Web'; kind='ask'; msg='Confirm'} (Get-Date)
    [void]$Alerts.Children.Add($alert)
    $click = [Windows.Input.MouseButtonEventArgs]::new([Windows.Input.Mouse]::PrimaryDevice, 0, [Windows.Input.MouseButton]::Left)
    $click.RoutedEvent = [Windows.UIElement]::MouseLeftButtonUpEvent
    $alert.RaiseEvent($click)
    if ($called -ne "node web open web-$kind") { throw "Web alert clicked: $called" }
  }
  Write-Output 'island opens web agents from both list and notifications ok'
  Write-Output 'island conversation types and account IDs ok'
} finally { if ($cw) { $cw.Close() }; $win.Close() }
# A Mac card's mark: the MacBook's in Apple's old six colors (12 stops, hard bands), the others white; both parse as the card has them
foreach ($name in 'BANK_CARD', 'PAY', 'RAINBOW') {
  $node = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq ('$' + $name) }, $true)
  . ([scriptblock]::Create($node.Extent.Text))
}
$mark = X "<Path $ns Data='$($PAY.apple_subscription[1])' Width='14' Height='14' Stretch='Uniform'><Path.Fill>$RAINBOW</Path.Fill></Path>"
$st = $mark.Fill.GradientStops
if ($st.Count -ne 12 -or "$($st[0].Color)" -ne '#FF61BB46' -or "$($st[11].Color)" -ne '#FF009DDC' -or $st[1].Offset -ne $st[2].Offset) { throw 'The rainbow mark is not six hard bands' }
Write-Output 'island mac marks ok'
# the conversation list: the GPT API chats (oai) left out (nothing here opens them), a list whatever the count
function Run-Node($cmd, $cb) { & $cb $script:fakeOut }
function Render-Chats {}
$node = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Load-Chats' }, $true)
. ([scriptblock]::Create($node.Extent.Text))
$script:fakeOut = '[{"id":"a","cwd":"C:/x","acct":0},{"id":"oai-1","cwd":"","acct":-1,"oai":true}]'; Load-Chats
if (@($script:chats).Count -ne 1 -or @($script:chats)[0].id -ne 'a') { throw 'Load-Chats kept a GPT chat' }
$script:fakeOut = '[{"id":"oai-1","cwd":"","acct":-1,"oai":true}]'; Load-Chats
if (-not ($script:chats -is [array]) -or $script:chats.Count -ne 0) { throw 'Load-Chats left no list when none remained' }
Write-Output 'island chats without GPT chats ok'
