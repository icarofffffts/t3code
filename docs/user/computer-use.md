# Windows Desktop Computer Use (`computer_*`)

Control native Windows desktop applications directly from your agents using DPI-aware Win32 `SendInput`, Windows UI Automation (UIA), screen capture with optional built-in WinRT OCR, batched compound actions, and a sensitive-window safety guard.

## How it works

The server lazily spawns a single persistent warm Windows PowerShell/.NET worker over stdio JSON-lines (`apps/server/src/computer/ComputerUseService.ts`). Win32 P/Invoke and UI Automation assemblies compile once per session so subsequent clicks, tree inspections, and captures complete in ~15–40 ms without cold-start overhead.

- **Per-Monitor V2 DPI awareness**: Window rectangles, screenshots, UIA centers, and `SendInput` virtual-desktop coordinates match physical screen pixels 1:1 across single and multi-monitor displays.
- **Unicode input**: Text typing uses `KEYEVENTF_UNICODE`, working reliably with accented characters (`ç`, `ã`, `é`) and symbols regardless of keyboard layout.
- **Semantic targeting first**: Prefer `computer_tree` + `clickElement` / `typeElement` (`ref`, `name`, or `automationId`) over raw coordinates whenever the app exposes UI Automation controls.

## MCP tools reference

| Tool                  | Purpose                                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `computer_windows`    | Lists visible desktop windows (`action: "list"`) or focuses/minimizes/maximizes/restores a target window by `hwnd`, `titleIncludes`, or `processName`.                                  |
| `computer_tree`       | Walks the Windows UI Automation tree of the active or target window and returns clickable `uia-*` refs, control types, `automationId`, bounds, and centers.                             |
| `computer_screenshot` | Captures a monitor, window (`hwnd`), or rectangle as PNG with exact `transform` metadata (`originX/Y`, `scaleX/Y`), optional `save: true`, and optional WinRT OCR (`includeOcr: true`). |
| `computer_act`        | Runs 1 to 25 ordered actions (`click`, `move`, `drag`, `scroll`, `type`, `press`, `wait`, `focusWindow`, `clickElement`, `typeElement`) in a single low-latency batch.                  |
| `computer_safety`     | Inspects or controls the safety policy and kill-switch (`status`, `pause`, `resume`, `updatePolicy`).                                                                                   |

## Example batched workflow

```json
{
  "stopOnError": true,
  "steps": [
    { "action": "focusWindow", "titleIncludes": "Notepad" },
    { "action": "clickElement", "name": "Text Editor" },
    { "action": "type", "text": "Olá do T3 Code!", "clear": true },
    { "action": "press", "modifiers": ["Ctrl"], "key": "s" }
  ]
}
```

When clicking coordinates read visually from a downscaled `computer_screenshot`, pass `"coordinateSpace": "lastCapture"` so the service maps image pixels back to exact physical screen coordinates using the latest capture's `transform`.

## Permissions and safety guard

- **Full-access required**: Mutating desktop actions (`computer_act` and non-list `computer_windows`) require `full-access` runtime mode (`ComputerUsePermissionError` otherwise).
- **Sensitive window denylist**: Password managers (`1Password`, `Bitwarden`, `KeePass`, `LastPass`, `Dashlane`, `Enpass`) and Windows security/UAC/lock prompts (`ConsentUI`, `CredentialUIBroker`, `LockApp`, `Windows Security`, `Controle de Conta de Usuário`) are automatically blocked.
- **Password field protection**: UIA controls with `IsPassword = true` have their values redacted (`••••••••`) and reject automated clicks/typing by default.
- **Dangerous hotkeys blocked**: `Ctrl+Alt+Delete` and `Win+L` are refused.
- **Kill-switch**: Call `computer_safety` with `action: "pause"` to halt all desktop actions immediately until resumed.
