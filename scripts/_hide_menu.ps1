# Hide or show the Helix menu window so the pet bubble can be observed live.
# Acceptance evidence for "closing the menu re-shows the bubble" outside the harness.
param([string]$Action = 'hide')

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class HelixWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
}
'@

$handles = New-Object System.Collections.ArrayList
$sb = New-Object System.Text.StringBuilder 256
$cb = [HelixWin+EnumProc] {
  param($h, $l)
  $null = [HelixWin]::GetWindowText($h, $sb, 256)
  $t = $sb.ToString()
  # The menu window is titled "Helix". The pet window has no title (focusable:false).
  if ($t -eq 'Helix') { $null = $handles.Add($h) }
  return $true
}
$null = [HelixWin]::EnumWindows($cb, [IntPtr]::Zero)

if ($handles.Count -eq 0) {
  Write-Output 'No window titled Helix found'
  exit 1
}

foreach ($h in $handles) {
  $before = [HelixWin]::IsWindowVisible($h)
  if ($Action -eq 'hide') {
    $null = [HelixWin]::ShowWindow($h, 0)   # SW_HIDE
  } else {
    $null = [HelixWin]::ShowWindow($h, 5)   # SW_SHOW
  }
  $after = [HelixWin]::IsWindowVisible($h)
  Write-Output ("handle={0} visibleBefore={1} visibleAfter={2}" -f $h, $before, $after)
}