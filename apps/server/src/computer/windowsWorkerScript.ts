/**
 * Persistent warm Windows PowerShell 5.1/.NET worker script for Desktop Computer Use.
 * Compiles Win32 SendInput + Window APIs once at startup and serves JSON-line commands
 * over stdin/stdout so subsequent clicks, UIA tree reads, and screenshots run in ~15-40ms.
 */
export const WINDOWS_COMPUTER_WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$win32Code = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class T3Win32Computer {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion U;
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

  public const uint INPUT_MOUSE = 0;
  public const uint INPUT_KEYBOARD = 1;
  public const uint MOUSEEVENTF_MOVE = 0x0001;
  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
  public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
  public const uint MOUSEEVENTF_WHEEL = 0x0800;
  public const uint MOUSEEVENTF_HWHEEL = 0x01000;
  public const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
  public const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
  public const uint KEYEVENTF_KEYUP = 0x0002;
  public const uint KEYEVENTF_UNICODE = 0x0004;

  [DllImport("user32.dll")]
  public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

  [DllImport("user32.dll")]
  public static extern int GetSystemMetrics(int nIndex);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll")]
  public static extern int GetWindowTextLength(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("kernel32.dll")]
  public static extern uint GetCurrentThreadId();

  [DllImport("user32.dll")]
  public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  public static void InitDpi() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
  }

  private static void ToAbsolute(int x, int y, out int absX, out int absY) {
    int vx = GetSystemMetrics(76); // SM_XVIRTUALSCREEN
    int vy = GetSystemMetrics(77); // SM_YVIRTUALSCREEN
    int vw = Math.Max(1, GetSystemMetrics(78)); // SM_CXVIRTUALSCREEN
    int vh = Math.Max(1, GetSystemMetrics(79)); // SM_CYVIRTUALSCREEN
    absX = (int)Math.Round((x - vx) * 65535.0 / Math.Max(1, vw - 1));
    absY = (int)Math.Round((y - vy) * 65535.0 / Math.Max(1, vh - 1));
  }

  public static void MoveMouse(int x, int y) {
    int ax, ay;
    ToAbsolute(x, y, out ax, out ay);
    var inputs = new INPUT[1];
    inputs[0].type = INPUT_MOUSE;
    inputs[0].U.mi.dx = ax;
    inputs[0].U.mi.dy = ay;
    inputs[0].U.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void ClickMouse(int x, int y, string button, int clickCount) {
    MoveMouse(x, y);
    uint down = MOUSEEVENTF_LEFTDOWN;
    uint up = MOUSEEVENTF_LEFTUP;
    if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
    else if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
    int count = Math.Max(1, Math.Min(3, clickCount));
    for (int i = 0; i < count; i++) {
      var inputs = new INPUT[2];
      inputs[0].type = INPUT_MOUSE; inputs[0].U.mi.dwFlags = down;
      inputs[1].type = INPUT_MOUSE; inputs[1].U.mi.dwFlags = up;
      SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
      if (i + 1 < count) Thread.Sleep(40);
    }
  }

  public static void DragMouse(int x1, int y1, int x2, int y2, string button) {
    MoveMouse(x1, y1);
    uint down = button == "right" ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
    uint up = button == "right" ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;
    var downIn = new INPUT[1];
    downIn[0].type = INPUT_MOUSE; downIn[0].U.mi.dwFlags = down;
    SendInput(1, downIn, Marshal.SizeOf(typeof(INPUT)));
    int steps = 8;
    for (int i = 1; i <= steps; i++) {
      int cx = x1 + (int)Math.Round((x2 - x1) * (i / (double)steps));
      int cy = y1 + (int)Math.Round((y2 - y1) * (i / (double)steps));
      MoveMouse(cx, cy);
      Thread.Sleep(15);
    }
    var upIn = new INPUT[1];
    upIn[0].type = INPUT_MOUSE; upIn[0].U.mi.dwFlags = up;
    SendInput(1, upIn, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void ScrollMouse(int deltaX, int deltaY) {
    if (deltaY != 0) {
      var inputs = new INPUT[1];
      inputs[0].type = INPUT_MOUSE;
      inputs[0].U.mi.dwFlags = MOUSEEVENTF_WHEEL;
      inputs[0].U.mi.mouseData = unchecked((uint)(-deltaY));
      SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
    if (deltaX != 0) {
      var inputs = new INPUT[1];
      inputs[0].type = INPUT_MOUSE;
      inputs[0].U.mi.dwFlags = MOUSEEVENTF_HWHEEL;
      inputs[0].U.mi.mouseData = unchecked((uint)(deltaX));
      SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
  }

  public static void TypeUnicode(string text) {
    if (string.IsNullOrEmpty(text)) return;
    var list = new List<INPUT>(text.Length * 2);
    foreach (char c in text) {
      if (c == '\r') continue;
      if (c == '\n') {
        var enterDown = new INPUT { type = INPUT_KEYBOARD };
        enterDown.U.ki.wVk = 0x0D;
        var enterUp = new INPUT { type = INPUT_KEYBOARD };
        enterUp.U.ki.wVk = 0x0D;
        enterUp.U.ki.dwFlags = KEYEVENTF_KEYUP;
        list.Add(enterDown);
        list.Add(enterUp);
        continue;
      }
      var down = new INPUT { type = INPUT_KEYBOARD };
      down.U.ki.wScan = (ushort)c;
      down.U.ki.dwFlags = KEYEVENTF_UNICODE;
      var up = new INPUT { type = INPUT_KEYBOARD };
      up.U.ki.wScan = (ushort)c;
      up.U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
      list.Add(down);
      list.Add(up);
    }
    if (list.Count > 0) {
      SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
    }
  }

  public static void PressChord(ushort[] modifierVks, ushort keyVk) {
    var list = new List<INPUT>();
    foreach (var mod in modifierVks) {
      var d = new INPUT { type = INPUT_KEYBOARD }; d.U.ki.wVk = mod;
      list.Add(d);
    }
    var kd = new INPUT { type = INPUT_KEYBOARD }; kd.U.ki.wVk = keyVk; list.Add(kd);
    var ku = new INPUT { type = INPUT_KEYBOARD }; ku.U.ki.wVk = keyVk; ku.U.ki.dwFlags = KEYEVENTF_KEYUP; list.Add(ku);
    for (int i = modifierVks.Length - 1; i >= 0; i--) {
      var u = new INPUT { type = INPUT_KEYBOARD }; u.U.ki.wVk = modifierVks[i]; u.U.ki.dwFlags = KEYEVENTF_KEYUP;
      list.Add(u);
    }
    SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
  }

  public static bool FocusWindow(IntPtr target) {
    if (target == IntPtr.Zero) return false;
    if (IsIconic(target)) ShowWindow(target, 9); // SW_RESTORE
    IntPtr fg = GetForegroundWindow();
    if (fg == target) return true;
    uint curTid = GetCurrentThreadId();
    uint fgPid;
    uint fgTid = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out fgPid);
    bool attached = fgTid != 0 && curTid != fgTid && AttachThreadInput(curTid, fgTid, true);
    try {
      return SetForegroundWindow(target);
    } finally {
      if (attached) AttachThreadInput(curTid, fgTid, false);
    }
  }

  public class WinRow {
    public string hwnd;
    public string title;
    public string processName;
    public int processId;
    public int x;
    public int y;
    public int width;
    public int height;
    public bool isForeground;
    public bool isMinimized;
  }

  public static List<WinRow> ListWindows() {
    var rows = new List<WinRow>();
    IntPtr fg = GetForegroundWindow();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (title.Length == 0) return true;
      RECT rect;
      if (!GetWindowRect(hWnd, out rect)) return true;
      int w = rect.Right - rect.Left;
      int h = rect.Bottom - rect.Top;
      if (w <= 0 || h <= 0) return true;
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      string procName = "";
      try { procName = Process.GetProcessById((int)pid).ProcessName; } catch { }
      rows.Add(new WinRow {
        hwnd = hWnd.ToInt64().ToString(),
        title = title,
        processName = procName,
        processId = (int)pid,
        x = rect.Left,
        y = rect.Top,
        width = w,
        height = h,
        isForeground = hWnd == fg,
        isMinimized = IsIconic(hWnd),
      });
      return true;
    }, IntPtr.Zero);
    return rows;
  }
}
"@

Add-Type -TypeDefinition $win32Code -Language CSharp
[T3Win32Computer]::InitDpi()

function Resolve-VirtualKey([string]$name) {
  $k = $name.Trim().ToLowerInvariant()
  switch ($k) {
    'enter' { return [uint16]0x0D }
    'return' { return [uint16]0x0D }
    'tab' { return [uint16]0x09 }
    'escape' { return [uint16]0x1B }
    'esc' { return [uint16]0x1B }
    'space' { return [uint16]0x20 }
    ' ' { return [uint16]0x20 }
    'backspace' { return [uint16]0x08 }
    'delete' { return [uint16]0x2E }
    'del' { return [uint16]0x2E }
    'insert' { return [uint16]0x2D }
    'home' { return [uint16]0x24 }
    'end' { return [uint16]0x23 }
    'pageup' { return [uint16]0x21 }
    'pagedown' { return [uint16]0x22 }
    'up' { return [uint16]0x26 }
    'arrowup' { return [uint16]0x26 }
    'down' { return [uint16]0x28 }
    'arrowdown' { return [uint16]0x28 }
    'left' { return [uint16]0x25 }
    'arrowleft' { return [uint16]0x25 }
    'right' { return [uint16]0x27 }
    'arrowright' { return [uint16]0x27 }
    'ctrl' { return [uint16]0x11 }
    'control' { return [uint16]0x11 }
    'alt' { return [uint16]0x12 }
    'shift' { return [uint16]0x10 }
    'win' { return [uint16]0x5B }
    'meta' { return [uint16]0x5B }
  }
  if ($k -match '^f(\d{1,2})$') {
    $n = [int]$Matches[1]
    if ($n -ge 1 -and $n -le 24) { return [uint16](0x6F + $n) }
  }
  if ($k.Length -eq 1) {
    $ch = [char]$k.ToUpperInvariant()
    if ($ch -ge 'A' -and $ch -le 'Z') { return [uint16][int]$ch }
    if ($ch -ge '0' -and $ch -le '9') { return [uint16][int]$ch }
  }
  throw "Unsupported key name: $name"
}

function Convert-WinRow($r) {
  return @{
    hwnd = $r.hwnd
    title = $r.title
    processName = $r.processName
    processId = $r.processId
    bounds = @{ x = $r.x; y = $r.y; width = $r.width; height = $r.height }
    isForeground = $r.isForeground
    isMinimized = $r.isMinimized
  }
}

function Run-WinRtOcr([System.Drawing.Bitmap]$bmp, [int]$originX, [int]$originY, [double]$scaleX, [double]$scaleY) {
  try {
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType=WindowsRuntime]
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) { return @() }
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bytes = $ms.ToArray()
    $ms.Dispose()
    $ras = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    $writer = New-Object Windows.Storage.Streams.DataWriter($ras.GetOutputStreamAt(0))
    $writer.WriteBytes($bytes)
    $null = $writer.StoreAsync().GetResults()
    $null = $writer.FlushAsync().GetResults()
    $ras.Seek(0)
    $decoder = [Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras).GetResults()
    $softBmp = $decoder.GetSoftwareBitmapAsync().GetResults()
    $ocrRes = $engine.RecognizeAsync($softBmp).GetResults()
    $lines = New-Object System.Collections.ArrayList
    foreach ($line in $ocrRes.Lines) {
      $minX = [double]::PositiveInfinity
      $minY = [double]::PositiveInfinity
      $maxX = 0.0
      $maxY = 0.0
      foreach ($word in $line.Words) {
        $br = $word.BoundingRect
        if ($br.X -lt $minX) { $minX = $br.X }
        if ($br.Y -lt $minY) { $minY = $br.Y }
        if (($br.X + $br.Width) -gt $maxX) { $maxX = $br.X + $br.Width }
        if (($br.Y + $br.Height) -gt $maxY) { $maxY = $br.Y + $br.Height }
      }
      if ([double]::IsInfinity($minX)) { continue }
      $null = $lines.Add(@{
        text = $line.Text
        bounds = @{
          x = [int][Math]::Round($originX + $minX * $scaleX)
          y = [int][Math]::Round($originY + $minY * $scaleY)
          width = [int][Math]::Round(($maxX - $minX) * $scaleX)
          height = [int][Math]::Round(($maxY - $minY) * $scaleY)
        }
      })
    }
    $ras.Dispose()
    return ,$lines.ToArray()
  } catch {
    return @()
  }
}

function Read-UiaTree($hwndLong, [int]$maxDepth, [int]$maxElements, [bool]$interactiveOnly) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwndLong)
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $results = New-Object System.Collections.ArrayList
  $truncated = $false
  $counter = 0

  $interactiveTypes = @(
    'ControlType.Button','ControlType.Edit','ControlType.CheckBox','ControlType.RadioButton',
    'ControlType.ComboBox','ControlType.Hyperlink','ControlType.MenuItem','ControlType.TabItem',
    'ControlType.ListItem','ControlType.TreeItem','ControlType.Slider','ControlType.Spinner',
    'ControlType.SplitButton','ControlType.Document','ControlType.DataItem'
  )

  $queue = New-Object System.Collections.Generic.Queue[object]
  $queue.Enqueue(@($root, 0))
  while ($queue.Count -gt 0) {
    $pair = $queue.Dequeue()
    $node = $pair[0]
    $depth = [int]$pair[1]
    if ($depth -gt $maxDepth) { continue }
    try {
      $cur = $node.Current
      $rect = $cur.BoundingRectangle
      $hasBounds = (-not $rect.IsEmpty) -and ($rect.Width -gt 0) -and ($rect.Height -gt 0) -and (-not [double]::IsInfinity($rect.X))
      $ct = $cur.ControlType.ProgrammaticName
      $isInter = $interactiveTypes -contains $ct -or $cur.IsKeyboardFocusable
      $name = if ($null -ne $cur.Name) { $cur.Name.Trim() } else { '' }
      $aid = if ($null -ne $cur.AutomationId) { $cur.AutomationId.Trim() } else { '' }
      if ($depth -gt 0 -and $hasBounds -and (-not $interactiveOnly -or $isInter -or $name.Length -gt 0)) {
        if ($results.Count -ge $maxElements) {
          $truncated = $true
          break
        }
        $counter++
        $val = $null
        if (-not $cur.IsPassword) {
          try {
            $vp = $null
            if ($node.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
              $rawVal = $vp.Current.Value
              if ($null -ne $rawVal -and $rawVal.Length -gt 0) {
                $val = if ($rawVal.Length -gt 200) { $rawVal.Substring(0, 200) } else { $rawVal }
              }
            }
          } catch { }
        }
        $bx = [int][Math]::Round($rect.X)
        $by = [int][Math]::Round($rect.Y)
        $bw = [int][Math]::Round($rect.Width)
        $bh = [int][Math]::Round($rect.Height)
        $item = @{
          ref = "uia-$counter"
          name = $name
          controlType = ($ct -replace '^ControlType\.', '')
          bounds = @{ x = $bx; y = $by; width = $bw; height = $bh }
          center = @{ x = [int]($bx + [Math]::Floor($bw / 2)); y = [int]($by + [Math]::Floor($bh / 2)) }
          enabled = [bool]$cur.IsEnabled
          focusable = [bool]$cur.IsKeyboardFocusable
          isPassword = [bool]$cur.IsPassword
        }
        if ($aid.Length -gt 0) { $item.automationId = $aid }
        if ($cur.ClassName) { $item.className = $cur.ClassName }
        if ($null -ne $val) { $item.value = $val }
        $null = $results.Add($item)
      }
      if ($depth -lt $maxDepth) {
        $child = $walker.GetFirstChild($node)
        $childCount = 0
        while ($null -ne $child -and $childCount -lt 80) {
          $queue.Enqueue(@($child, ($depth + 1)))
          $child = $walker.GetNextSibling($child)
          $childCount++
        }
      }
    } catch { }
  }
  return @{ elements = ,$results.ToArray(); truncated = $truncated }
}

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $reqId = ''
  try {
    $req = $line | ConvertFrom-Json
    $reqId = [string]$req.id
    $op = [string]$req.op
    $p = $req.params
    $res = $null

    switch ($op) {
      'listWindows' {
        $rows = [T3Win32Computer]::ListWindows()
        $out = @()
        foreach ($r in $rows) { $out += (Convert-WinRow $r) }
        $res = @{ windows = $out }
      }
      'windowState' {
        $target = [IntPtr]([int64]$p.hwnd)
        $mode = [string]$p.mode
        if ($mode -eq 'focus') { $null = [T3Win32Computer]::FocusWindow($target) }
        elseif ($mode -eq 'minimize') { $null = [T3Win32Computer]::ShowWindow($target, 6) }
        elseif ($mode -eq 'maximize') { $null = [T3Win32Computer]::ShowWindow($target, 3) }
        elseif ($mode -eq 'restore') { $null = [T3Win32Computer]::ShowWindow($target, 9) }
        $rows = [T3Win32Computer]::ListWindows()
        $out = @()
        foreach ($r in $rows) { $out += (Convert-WinRow $r) }
        $res = @{ windows = $out }
      }
      'tree' {
        $hwndLong = [int64]$p.hwnd
        $md = if ($p.maxDepth) { [int]$p.maxDepth } else { 6 }
        $me = if ($p.maxElements) { [int]$p.maxElements } else { 120 }
        $io = if ($null -ne $p.interactiveOnly) { [bool]$p.interactiveOnly } else { $true }
        $res = Read-UiaTree $hwndLong $md $me $io
      }
      'screenshot' {
        $ox = 0; $oy = 0; $cw = 0; $ch = 0
        if ($null -ne $p.region) {
          $ox = [int]$p.region.x; $oy = [int]$p.region.y
          $cw = [int]$p.region.width; $ch = [int]$p.region.height
        } else {
          $screens = [System.Windows.Forms.Screen]::AllScreens
          $idx = if ($null -ne $p.monitorIndex) { [int]$p.monitorIndex } else { 0 }
          $scr = if ($idx -ge 0 -and $idx -lt $screens.Length) { $screens[$idx] } else { [System.Windows.Forms.Screen]::PrimaryScreen }
          $b = $scr.Bounds
          $ox = $b.X; $oy = $b.Y; $cw = $b.Width; $ch = $b.Height
        }
        $cw = [Math]::Max(1, $cw); $ch = [Math]::Max(1, $ch)
        $bmp = New-Object System.Drawing.Bitmap($cw, $ch)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.CopyFromScreen($ox, $oy, 0, 0, (New-Object System.Drawing.Size($cw, $ch)))
        $g.Dispose()

        $maxW = if ($p.maxWidth) { [int]$p.maxWidth } else { 1280 }
        $outBmp = $bmp
        if ($cw -gt $maxW) {
          $scale = $maxW / [double]$cw
          $nw = $maxW
          $nh = [Math]::Max(1, [int][Math]::Round($ch * $scale))
          $scaled = New-Object System.Drawing.Bitmap($nw, $nh)
          $sg = [System.Drawing.Graphics]::FromImage($scaled)
          $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $sg.DrawImage($bmp, 0, 0, $nw, $nh)
          $sg.Dispose()
          $bmp.Dispose()
          $outBmp = $scaled
        }
        $iw = $outBmp.Width; $ih = $outBmp.Height
        $sx = $cw / [double]$iw; $sy = $ch / [double]$ih
        $ocrLines = $null
        if ($p.includeOcr -eq $true) {
          $ocrLines = Run-WinRtOcr $outBmp $ox $oy $sx $sy
        }
        $ms = New-Object System.IO.MemoryStream
        $outBmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $b64 = [Convert]::ToBase64String($ms.ToArray())
        $ms.Dispose()
        $outBmp.Dispose()
        $res = @{
          transform = @{
            originX = $ox; originY = $oy
            scaleX = $sx; scaleY = $sy
            captureWidth = $cw; captureHeight = $ch
            imageWidth = $iw; imageHeight = $ih
          }
          data = $b64
          width = $iw
          height = $ih
        }
        if ($null -ne $ocrLines) { $res.ocrLines = $ocrLines }
      }
      'click' {
        [T3Win32Computer]::ClickMouse([int]$p.x, [int]$p.y, [string]$p.button, [int]$p.clickCount)
        $res = @{ ok = $true }
      }
      'move' {
        [T3Win32Computer]::MoveMouse([int]$p.x, [int]$p.y)
        $res = @{ ok = $true }
      }
      'drag' {
        [T3Win32Computer]::DragMouse([int]$p.x, [int]$p.y, [int]$p.toX, [int]$p.toY, [string]$p.button)
        $res = @{ ok = $true }
      }
      'scroll' {
        if ($null -ne $p.x -and $null -ne $p.y) {
          [T3Win32Computer]::MoveMouse([int]$p.x, [int]$p.y)
        }
        [T3Win32Computer]::ScrollMouse([int]$p.deltaX, [int]$p.deltaY)
        $res = @{ ok = $true }
      }
      'type' {
        if ($p.clear -eq $true) {
          [T3Win32Computer]::PressChord(@([uint16]0x11), [uint16]0x41)
          Start-Sleep -Milliseconds 25
          [T3Win32Computer]::PressChord(@(), [uint16]0x2E)
          Start-Sleep -Milliseconds 25
        }
        [T3Win32Computer]::TypeUnicode([string]$p.text)
        $res = @{ ok = $true }
      }
      'press' {
        $mods = @()
        if ($p.modifiers) {
          foreach ($m in $p.modifiers) { $mods += (Resolve-VirtualKey ([string]$m)) }
        }
        $vk = Resolve-VirtualKey ([string]$p.key)
        [T3Win32Computer]::PressChord([uint16[]]$mods, $vk)
        $res = @{ ok = $true }
      }
      default {
        throw "Unknown worker op: $op"
      }
    }

    $reply = @{ id = $reqId; ok = $true; result = $res } | ConvertTo-Json -Depth 12 -Compress
    [Console]::Out.WriteLine($reply)
    [Console]::Out.Flush()
  } catch {
    $msg = $_.Exception.Message
    $reply = @{ id = $reqId; ok = $false; error = $msg } | ConvertTo-Json -Depth 4 -Compress
    [Console]::Out.WriteLine($reply)
    [Console]::Out.Flush()
  }
}
`;
