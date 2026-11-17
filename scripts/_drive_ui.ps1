# Close the Helix chat menu, then click the avatar so the options menu opens.
# This drives the real UI with real mouse input for visual verification.
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class U {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(250);
    mouse_event(0x0002, 0, 0, 0, IntPtr.Zero);
    System.Threading.Thread.Sleep(70);
    mouse_event(0x0004, 0, 0, 0, IntPtr.Zero);
  }
}
'@

$sb = New-Object System.Text.StringBuilder 256
$menu = [IntPtr]::Zero
$cb = [U+EnumProc] {
  param($h, $l)
  $null = [U]::GetWindowText($h, $sb, 256)
  if ($sb.ToString() -eq 'Helix') { $script:menu = $h }
  return $true
}
$null = [U]::EnumWindows($cb, [IntPtr]::Zero)

if ($menu -eq [IntPtr]::Zero) { Write-Output 'Helix window not found'; exit 1 }

$r = New-Object U+RECT
$null = [U]::GetWindowRect($menu, [ref]$r)
Write-Output ("menu window rect: {0},{1} -> {2},{3}" -f $r.Left, $r.Top, $r.Right, $r.Bottom)

# The close (X) button sits at the top-right of the menu window.
$x = $r.Right - 14
$y = $r.Top + 14
Write-Output "clicking menu close at $x,$y"
[U]::Click($x, $y)
Start-Sleep -Milliseconds 1500

# The pet then docks bottom-right in a 340x300 box; the avatar is its
# bottom-right 130x130 corner.
$w = 1920; $h = 1032
$avatarX = ($w - 340 - 40) + 340 - 71
$avatarY = ($h - 300 - 40) + 300 - 71
Write-Output "hovering avatar at $avatarX,$avatarY"
[U]::SetCursorPos($avatarX, $avatarY)
Start-Sleep -Milliseconds 800
Write-Output "clicking avatar to open the options menu"
[U]::Click($avatarX, $avatarY)
Start-Sleep -Milliseconds 900
Write-Output "done"