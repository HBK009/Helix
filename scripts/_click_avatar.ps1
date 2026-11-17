# Drive the Helix avatar like a user would: close the chat menu, then click the
# avatar so the options menu opens. Used to capture visual proof of the new
# click behaviour.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class Mouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  public const uint LEFTDOWN = 0x0002;
  public const uint LEFTUP   = 0x0004;
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(220);
    mouse_event(LEFTDOWN, 0, 0, 0, IntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    mouse_event(LEFTUP, 0, 0, 0, IntPtr.Zero);
  }
}
'@

# The pet window docks at (width-340-40, height-300-40). The avatar sits in its
# bottom-right corner, so the avatar centre is window + (340-71, 300-71).
$w = 1920; $h = 1032
$winX = $w - 340 - 40
$winY = $h - 300 - 40
$avatarX = $winX + 340 - 71
$avatarY = $winY + 300 - 71

Write-Output "pet window at $winX,$winY ; avatar click target $avatarX,$avatarY"

# Hover first so the avatar reacts, then click to open the options menu.
[Mouse]::SetCursorPos($avatarX, $avatarY)
Start-Sleep -Milliseconds 700
[Mouse]::Click($avatarX, $avatarY)
Write-Output "clicked avatar"
Start-Sleep -Milliseconds 900
Write-Output "done"