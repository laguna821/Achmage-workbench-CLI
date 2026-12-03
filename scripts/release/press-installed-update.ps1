param(
  [Parameter(Mandatory)][int]$WindowPid,
  [Parameter(Mandatory)][ValidateSet('check','install')][string]$Action,
  [Parameter(Mandatory)][string]$Evidence
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$clicks = New-Object 'System.Collections.Generic.List[string]'
function Get-WorkbenchWindow {
  $process = Get-Process -Id $WindowPid -ErrorAction Stop
  if ($process.MainWindowHandle -eq [IntPtr]::Zero) { return }
  [System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
}
function Press-NamedControl([string[]]$Names) {
  $until = [DateTime]::UtcNow.AddSeconds(45)
  do {
    $window = Get-WorkbenchWindow
    if ($null -ne $window) {
      foreach ($name in $Names) {
        $filter = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name)
        foreach ($control in $window.FindAll($descendants, $filter)) {
          if (!$control.Current.IsEnabled -or $control.Current.IsOffscreen) { continue }
          $invoke = $null
          if ($control.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
            $invoke.Invoke()
          } elseif ($control.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$invoke)) {
            $invoke.Select()
          } else { continue }
          $clicks.Add($name)
          return $name
        }
      }
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $until)
  throw "Cannot find an enabled control in the installed Workbench window: $($Names -join ' / ')"
}
try {
  if ($Action -eq 'check') {
    $first = Press-NamedControl @('나중에 설정','설정','설정, 새 버전이 나왔습니다')
    if ($first -eq '나중에 설정') { $null = Press-NamedControl @('설정','설정, 새 버전이 나왔습니다') }
    $null = Press-NamedControl @('정보')
    $null = Press-NamedControl @('업데이트 확인')
  } else {
    $null = Press-NamedControl @('업데이트')
  }
} catch {
  # This is an empty CI profile. Limit diagnostics to control types and known settings labels.
  $w = Get-WorkbenchWindow
  $types = @()
  $labels = @()
  if ($null -ne $w) {
    foreach ($node in $w.FindAll($descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
      $types += $node.Current.ControlType.ProgrammaticName
      if ($node.Current.Name -match '^(설정|정보|업데이트|나중에 설정)') { $labels += $node.Current.Name.Split([Environment]::NewLine)[0] }
    }
  }
  @{ title=if ($w) {$w.Current.Name} else {''}; types=@($types | Group-Object | ForEach-Object { "$($_.Name)=$($_.Count)" }); labels=@($labels | Select-Object -First 20) } |
    ConvertTo-Json -Depth 3 | Set-Content (Join-Path $Evidence 'window-diagnostics.json') -Encoding UTF8
  throw
} finally {
  @{ action=$Action; source='Windows UI Automation'; controls=@($clicks.ToArray()) } | ConvertTo-Json -Depth 3 |
    Set-Content (Join-Path $Evidence ("controls-" + $Action + ".json")) -Encoding UTF8
}
