# External logged-in browsers (CDP), batched actions, and fallback locators

Connect agents directly to Chromium-based browsers where you are already signed in (Chrome, Microsoft Edge, Brave, Vivaldi, Opera, Chromium, Helium), run multi-step browser flows in a single tool call, and recover automatically when dynamic page selectors drift.

## Why use an external browser via CDP

On Windows (Chrome/Edge 127+ with App-Bound Encryption), copying cookies from an external browser into an embedded or headless profile is blocked by the OS, and cookie import cannot run while the browser is open. Connecting over Chrome DevTools Protocol (CDP) works directly with your live authenticated browser tabs, extensions, cookies, and storage.

## Ways to connect

### 1. Managed persistent logged-in profile (recommended)

Call `browser_external_launch` to start a real visible browser window with a dedicated persistent profile stored under `<stateDir>/external-browser-profiles/<profileName>` and an automatic free CDP port (`--remote-debugging-port=0`).

- Sign in once inside that window — cookies, sessions, and local storage persist across restarts.
- Calling `browser_external_launch` again with the same `profileName` reuses the already running window (`alreadyRunning: true`).
- Does not conflict with your primary Chrome/Edge profile lock.

### 2. Attach to an already running browser

Launch Chrome, Edge, or Brave with remote debugging enabled:

```powershell
# Windows (Chrome)
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222

# Windows (Microsoft Edge)
& "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --remote-debugging-port=9222
```

Then call `browser_external_discover` to detect active `DevToolsActivePort` files and local CDP ports (`9222–9225`, `9229`, or custom `ports`).

## MCP tools reference

| Tool                        | Purpose                                                                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser_external_discover` | Lists running CDP browsers, installed Chromium binaries, and managed persistent profiles.                                                               |
| `browser_external_launch`   | Launches (or reuses) a visible browser window with a persistent logged-in profile and CDP enabled.                                                      |
| `browser_external_tabs`     | Lists (`list`), opens (`open`), focuses (`activate`), or closes (`close`) tabs in a connected logged-in browser.                                        |
| `browser_external_snapshot` | Captures `accessibilityTree` (with `aria-ref` locators), `visibleText`, URL, title, and optional PNG screenshot (`includeImage: true` or `save: true`). |
| `browser_external_act`      | Executes 1 to 20 ordered actions in a single round-trip on a logged-in tab.                                                                             |
| `browser_external_evaluate` | Evaluates JavaScript in the selected logged-in tab (capped at 64 KB).                                                                                   |
| `preview_act_batch`         | Executes 1 to 20 ordered actions in a single round-trip on T3 Code's built-in preview tab.                                                              |

## Batched actions and fallback locators

Both `browser_external_act` and `preview_act_batch` accept an ordered `steps` array (`click`, `type`, `hover`, `select`, `drag`, `upload`, `press`, `scroll`, `waitFor`, `navigate`) with a shared `timeoutMs` deadline and `stopOnError` (default `true`).

Each targeting step (and single `preview_act` / `preview_wait_for` calls) also accepts `fallbacks`: an ordered list of backup locators tried automatically if the primary `aria-ref` or selector is stale or matches zero elements, while preserving Playwright's strict single-element matching.

```json
{
  "urlIncludes": "app.example.com",
  "stopOnError": true,
  "timeoutMs": 30000,
  "steps": [
    {
      "action": "type",
      "locator": "aria-ref=e14",
      "fallbacks": ["role=textbox[name='Email']", "input[type='email']"],
      "text": "user@example.com",
      "clear": true
    },
    {
      "action": "click",
      "locator": "aria-ref=e18",
      "fallbacks": ["role=button[name='Continue']", "button[type='submit']"]
    },
    {
      "action": "waitFor",
      "urlIncludes": "/dashboard",
      "text": "Welcome"
    }
  ]
}
```

## Security and lifecycle guarantees

- **Loopback only**: CDP endpoints are strictly restricted to `127.0.0.1`, `localhost`, and `[::1]`. LAN, public, or non-HTTP/WS endpoints are rejected (`ExternalBrowserEndpointDeniedError`).
- **Non-destructive disconnect**: Disconnecting T3 Code or ending a thread only closes the CDP client socket and never closes your browser window.
- **Capability gated**: All `browser_external_*` and `preview_act_batch` tools follow the same **Agent browser access** permission gate as `preview_*`.
