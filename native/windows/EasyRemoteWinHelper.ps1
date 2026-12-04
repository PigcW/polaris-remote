param(
  [switch]$Serve
)

# EasyRemote Windows Native Input, DPI, Multi-Display & DPAPI Helper
# Stdin/stdout line-delimited JSON protocol matching EasyRemote platformProvider.mjs
$ErrorActionPreference = 'SilentlyContinue'

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class EasyRemoteWin32 {
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion u;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  public delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern bool LockWorkStation();
  [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);

  public static void InitDpi() {
    try { SetProcessDPIAware(); } catch {}
  }

  public static List<RECT> GetMonitorRects() {
    var rects = new List<RECT>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMon, IntPtr hdc, ref RECT r, IntPtr data) => {
      rects.Add(r);
      return true;
    }, IntPtr.Zero);
    return rects;
  }

  public static void MouseEvent(uint flags, int dx, int dy, uint data) {
    var inp = new INPUT[1];
    inp[0].type = 0;
    inp[0].u.mi.dx = dx;
    inp[0].u.mi.dy = dy;
    inp[0].u.mi.mouseData = data;
    inp[0].u.mi.dwFlags = flags;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void SendVk(ushort vk, bool keyUp) {
    if (vk == 0) return;
    var inp = new INPUT[1];
    inp[0].type = 1;
    inp[0].u.ki.wVk = vk;
    inp[0].u.ki.dwFlags = keyUp ? (uint)0x0002 : (uint)0x0000;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void SendUnicode(string text) {
    foreach (char ch in text) {
      var inp = new INPUT[2];
      inp[0].type = 1;
      inp[0].u.ki.wScan = (ushort)ch;
      inp[0].u.ki.dwFlags = 0x0004;
      inp[1].type = 1;
      inp[1].u.ki.wScan = (ushort)ch;
      inp[1].u.ki.dwFlags = 0x0004 | 0x0002;
      SendInput(2, inp, Marshal.SizeOf(typeof(INPUT)));
    }
  }
}
"@

Add-Type -AssemblyName System.Security -ErrorAction SilentlyContinue
[EasyRemoteWin32]::InitDpi()

$script:AudioMuted = $false

function Get-Displays {
  $rects = [EasyRemoteWin32]::GetMonitorRects()
  $out = @()
  $idx = 0
  foreach ($r in $rects) {
    $w = [Math]::Max(1, $r.Right - $r.Left)
    $h = [Math]::Max(1, $r.Bottom - $r.Top)
    $out += @{
      id = $idx
      x = $r.Left
      y = $r.Top
      width = $w
      height = $h
      primary = ($r.Left -eq 0 -and $r.Top -eq 0)
    }
    $idx++
  }
  if ($out.Count -eq 0) {
    $sw = [Math]::Max(1, [EasyRemoteWin32]::GetSystemMetrics(0))
    $sh = [Math]::Max(1, [EasyRemoteWin32]::GetSystemMetrics(1))
    $out += @{ id = 0; x = 0; y = 0; width = $sw; height = $sh; primary = $true }
  }
  return $out
}

function Get-TargetDisplayBounds {
  param([int]$DisplayIndex = 0)
  $displays = Get-Displays
  if ($DisplayIndex -ge 0 -and $DisplayIndex -lt $displays.Count) {
    return $displays[$DisplayIndex]
  }
  return $displays[0]
}

function Resolve-VkCode {
  param([string]$Code, [string]$Key)
  if ($Code -match '^Key([A-Z])$') { return [ushort][char]$Matches[1] }
  if ($Code -match '^Digit([0-9])$') { return [ushort][char]$Matches[1] }
  if ($Code -match '^Numpad([0-9])$') { return [ushort](0x60 + [int]$Matches[1]) }
  if ($Code -match '^F([1-9]|1[0-2])$') { return [ushort](0x70 + [int]$Matches[1] - 1) }
  $map = @{
    'Enter' = 0x0D; 'NumpadEnter' = 0x0D; 'Backspace' = 0x08; 'Tab' = 0x09; 'Escape' = 0x1B
    'Space' = 0x20; 'Delete' = 0x2E; 'Insert' = 0x2D; 'Home' = 0x24; 'End' = 0x23
    'PageUp' = 0x21; 'PageDown' = 0x22; 'ArrowLeft' = 0x25; 'ArrowUp' = 0x26; 'ArrowRight' = 0x27; 'ArrowDown' = 0x28
    'ShiftLeft' = 0xA0; 'ShiftRight' = 0xA1; 'ControlLeft' = 0xA2; 'ControlRight' = 0xA3
    'AltLeft' = 0xA4; 'AltRight' = 0xA5; 'MetaLeft' = 0x5B; 'MetaRight' = 0x5C
    'Minus' = 0xBD; 'Equal' = 0xBB; 'BracketLeft' = 0xDB; 'BracketRight' = 0xDD; 'Backslash' = 0xDC
    'Semicolon' = 0xBA; 'Quote' = 0xDE; 'Comma' = 0xBC; 'Period' = 0xBE; 'Slash' = 0xBF; 'Backquote' = 0xC0
    'NumpadAdd' = 0x6B; 'NumpadSubtract' = 0x6D; 'NumpadMultiply' = 0x6A; 'NumpadDivide' = 0x6F; 'NumpadDecimal' = 0x6E
  }
  if ($Code -and $map.ContainsKey($Code)) { return [ushort]$map[$Code] }
  if ($Key -and $Key.Length -eq 1) {
    $c = [char]$Key.ToUpper()
    if (($c -ge 'A' -and $c -le 'Z') -or ($c -ge '0' -and $c -le '9')) { return [ushort]$c }
  }
  return [ushort]0
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $cmd = $line | ConvertFrom-Json
    $type = $cmd.type
    $dIdx = if ($null -ne $cmd.displayIndex) { [int]$cmd.displayIndex } else { 0 }
    $bounds = Get-TargetDisplayBounds -DisplayIndex $dIdx
    $sw = $bounds.width
    $sh = $bounds.height

    switch ($type) {
      'ping' {
        $allDisplays = Get-Displays
        @{
          ok = $true
          trusted = $true
          platform = 'win32'
          serveMode = [bool]$Serve
          screen = @{ width = $sw; height = $sh }
          displays = $allDisplays
        } | ConvertTo-Json -Compress -Depth 4
      }
      'mouse_move' {
        $px = [int][Math]::Round($bounds.x + [double]$cmd.nx * $sw)
        $py = [int][Math]::Round($bounds.y + [double]$cmd.ny * $sh)
        [EasyRemoteWin32]::SetCursorPos($px, $py) | Out-Null
        @{ ok = $true; trusted = $true } | ConvertTo-Json -Compress
      }
      'mouse_move_relative' {
        [EasyRemoteWin32]::MouseEvent(0x0001, [int]$cmd.dx, [int]$cmd.dy, 0)
        @{ ok = $true; trusted = $true } | ConvertTo-Json -Compress
      }
      'mouse_down' {
        $px = [int][Math]::Round($bounds.x + [double]$cmd.nx * $sw)
        $py = [int][Math]::Round($bounds.y + [double]$cmd.ny * $sh)
        [EasyRemoteWin32]::SetCursorPos($px, $py) | Out-Null
        if ($cmd.button -eq 'back') {
          [EasyRemoteWin32]::MouseEvent(0x0080, 0, 0, 0x0001)
        } elseif ($cmd.button -eq 'forward') {
          [EasyRemoteWin32]::MouseEvent(0x0080, 0, 0, 0x0002)
        } else {
          $flag = if ($cmd.button -eq 'right') { 0x0008 } elseif ($cmd.button -eq 'middle') { 0x0020 } else { 0x0002 }
          [EasyRemoteWin32]::MouseEvent($flag, 0, 0, 0)
        }
        @{ ok = $true; trusted = $true } | ConvertTo-Json -Compress
      }
      'mouse_up' {
        if ($cmd.button -eq 'back') {
          [EasyRemoteWin32]::MouseEvent(0x0100, 0, 0, 0x0001)
        } elseif ($cmd.button -eq 'forward') {
          [EasyRemoteWin32]::MouseEvent(0x0100, 0, 0, 0x0002)
        } else {
          $flag = if ($cmd.button -eq 'right') { 0x0010 } elseif ($cmd.button -eq 'middle') { 0x0040 } else { 0x0004 }
          [EasyRemoteWin32]::MouseEvent($flag, 0, 0, 0)
        }
        @{ ok = $true; trusted = $true } | ConvertTo-Json -Compress
      }
      'mouse_wheel' {
        $dy = if ($null -ne $cmd.dy) { [int]$cmd.dy } else { 0 }
        $dx = if ($null -ne $cmd.dx) { [int]$cmd.dx } else { 0 }
        if ($dy -ne 0) {
          [EasyRemoteWin32]::MouseEvent(0x0800, 0, 0, [uint32]($dy * 120))
        }
        if ($dx -ne 0) {
          [EasyRemoteWin32]::MouseEvent(0x01000, 0, 0, [uint32]($dx * 120))
        }
        @{ ok = $true; trusted = $true } | ConvertTo-Json -Compress
      }
      'text_input' {
        [EasyRemoteWin32]::SendUnicode([string]$cmd.text)
        @{ ok = $true; trusted = $true } | ConvertTo-Json -Compress
      }
      'key_event' {
        $vk = Resolve-VkCode -Code ([string]$cmd.code) -Key ([string]$cmd.key)
        $isUp = ($cmd.action -eq 'up')
        if ($vk -ne 0) { [EasyRemoteWin32]::SendVk($vk, $isUp) }
        @{ ok = ($vk -ne 0); trusted = $true; vk = $vk } | ConvertTo-Json -Compress
      }
      'shortcut' {
        $combo = [string]$cmd.combo
        if ($combo -eq 'LockScreen') {
          [EasyRemoteWin32]::LockWorkStation() | Out-Null
        } elseif ($combo -eq 'Win+D') {
          [EasyRemoteWin32]::SendVk(0x5B, $false); [EasyRemoteWin32]::SendVk(0x44, $false)
          [EasyRemoteWin32]::SendVk(0x44, $true); [EasyRemoteWin32]::SendVk(0x5B, $true)
        } elseif ($combo -eq 'Alt+Tab') {
          [EasyRemoteWin32]::SendVk(0x12, $false); [EasyRemoteWin32]::SendVk(0x09, $false)
          [EasyRemoteWin32]::SendVk(0x09, $true); [EasyRemoteWin32]::SendVk(0x12, $true)
        }
        @{ ok = $true; trusted = $true; combo = $combo } | ConvertTo-Json -Compress
      }
      'set_audio_mute' {
        $targetMute = [bool]$cmd.muted
        if ($targetMute -ne $script:AudioMuted) {
          [EasyRemoteWin32]::SendVk(0xAD, $false)
          [EasyRemoteWin32]::SendVk(0xAD, $true)
          $script:AudioMuted = $targetMute
        }
        @{ ok = $true; muted = $script:AudioMuted } | ConvertTo-Json -Compress
      }
      'get_audio_state' {
        @{ ok = $true; muted = $script:AudioMuted } | ConvertTo-Json -Compress
      }
      'dpapi_protect' {
        $rawBytes = [System.Text.Encoding]::UTF8.GetBytes([string]$cmd.text)
        $enc = [System.Security.Cryptography.ProtectedData]::Protect(
          $rawBytes,
          $null,
          [System.Security.Cryptography.DataProtectionScope]::CurrentUser
        )
        @{ ok = $true; cipherBase64 = [Convert]::ToBase64String($enc) } | ConvertTo-Json -Compress
      }
      'dpapi_unprotect' {
        $encBytes = [Convert]::FromBase64String([string]$cmd.cipherBase64)
        $plain = [System.Security.Cryptography.ProtectedData]::Unprotect(
          $encBytes,
          $null,
          [System.Security.Cryptography.DataProtectionScope]::CurrentUser
        )
        @{ ok = $true; text = [System.Text.Encoding]::UTF8.GetString($plain) } | ConvertTo-Json -Compress
      }
      'lock_screen' {
        [EasyRemoteWin32]::LockWorkStation() | Out-Null
        @{ ok = $true } | ConvertTo-Json -Compress
      }
      default {
        @{ ok = $true; handled = $false; type = $type } | ConvertTo-Json -Compress
      }
    }
  } catch {
    @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
  }
}
