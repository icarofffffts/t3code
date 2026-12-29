# Universal artifacts & automatic site links (`artifact_*`)

Publish versioned artifacts from **any AI provider** (Claude, Codex, Antigravity, OpenCode, Pi, etc.) with an automatic live link on your T3 Code server — and optional automatic publishing to an external site/webhook.

When a provider supports native artifacts, mirror or link them with `origin: "provider-native"`. When a provider has no native artifact system, T3 Code automatically creates a local versioned artifact (`origin: "local-fallback"`) and returns a ready-to-share `markdownLink` (`[Title](url)`).

## Supported artifact types

`html`, `react`, `svg`, `mermaid`, `markdown`, `code`, `json`, `file`

Artifacts are persisted under `<stateDir>/artifacts/<artifactId>/v<N>/` with an immutable cryptographic share token (`?t=...`) that stays stable across version updates.

## MCP tools reference

| Tool              | Purpose                                                                                                                                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artifact_create` | Creates or publishes a new version (`artifactId`) of a local artifact from inline `content` or `sourcePath` (full-access only), returns live `url`, `rawUrl`, `embedUrl`, optional `externalUrl`, and `markdownLink`. |
| `artifact_list`   | Lists stored artifacts (filtered by thread or `kind`) and whether external site publishing is configured.                                                                                                             |
| `artifact_get`    | Reads artifact metadata, links, and optionally inline text content (`includeContent: true`).                                                                                                                          |
| `artifact_delete` | Deletes a stored artifact and all its versions.                                                                                                                                                                       |

## HTTP routes

All routes validate the per-artifact `?t=<shareToken>` in constant time and serve strict security headers (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`):

- `GET /artifacts/:id?t=<token>` — Viewer page with title, kind/version/origin badges, **Copy link**, **Raw**, and **Download** actions (renders `html`/`svg` inside a sandboxed `<iframe>`).
- `GET /artifacts/:id/embed?t=<token>` — Sandboxed preview (`Content-Security-Policy: sandbox allow-scripts allow-forms allow-downloads`).
- `GET /artifacts/:id/raw?t=<token>` — Raw bytes (`Content-Security-Policy: default-src 'none'; sandbox`; add `&download=1` for attachment download).
- `GET /artifacts/:id/meta?t=<token>` — Artifact metadata JSON.

## Automatic publishing to your site

Configure these optional environment variables on the T3 Code server:

- `T3CODE_ARTIFACT_PUBLIC_ORIGIN` — Public base origin used to build direct links (e.g. `https://code.mysite.com`). Defaults to the server's local `http://<host>:<port>`.
- `T3CODE_ARTIFACT_PUBLISH_URL` — Webhook/API endpoint that automatically receives a JSON `POST` (`{ id, version, title, kind, origin, provider, mimeType, fileName, localUrl, rawUrl, embedUrl, encoding, content }`) whenever `artifact_create` runs. If the endpoint returns `{ "url": "..." }` or `{ "externalUrl": "..." }`, T3 Code attaches it as `externalUrl` and uses it automatically in `markdownLink`.
- `T3CODE_ARTIFACT_PUBLISH_TOKEN` — Optional Bearer token sent in `Authorization: Bearer <token>`.
