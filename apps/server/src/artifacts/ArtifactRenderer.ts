import type { ArtifactKind, ArtifactRecord } from "@t3tools/contracts/artifacts";

export const ARTIFACT_MAX_BYTES = 10 * 1024 * 1024;

export const artifactDefaultsForKind = (
  kind: ArtifactKind,
  language?: string,
): { readonly mimeType: string; readonly extension: string } => {
  switch (kind) {
    case "html":
      return { mimeType: "text/html; charset=utf-8", extension: "html" };
    case "react":
      return { mimeType: "text/tsx; charset=utf-8", extension: "tsx" };
    case "svg":
      return { mimeType: "image/svg+xml; charset=utf-8", extension: "svg" };
    case "mermaid":
      return { mimeType: "text/vnd.mermaid; charset=utf-8", extension: "mmd" };
    case "markdown":
      return { mimeType: "text/markdown; charset=utf-8", extension: "md" };
    case "json":
      return { mimeType: "application/json; charset=utf-8", extension: "json" };
    case "code": {
      const ext = language?.toLowerCase().replace(/[^a-z0-9]/g, "") || "txt";
      return { mimeType: "text/plain; charset=utf-8", extension: ext };
    }
    case "file":
      return { mimeType: "application/octet-stream", extension: "bin" };
  }
};

export const sanitizeFileName = (raw: string, fallbackExtension: string): string => {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-")
    .replace(/^\.+/, "")
    .replace(/-+/g, "-")
    .slice(0, 96);
  if (!cleaned) return `artifact.${fallbackExtension}`;
  return cleaned.includes(".") ? cleaned : `${cleaned}.${fallbackExtension}`;
};

export const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const renderEmbedDocument = (kind: ArtifactKind, content: string, title: string): string => {
  if (kind === "html") return content;
  if (kind === "svg") {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  html, body { margin: 0; padding: 24px; background: #0b0d12; color: #e5e7eb; min-height: 100vh; box-sizing: border-box; display: grid; place-items: center; }
  svg { max-width: 100%; height: auto; }
</style>
</head>
<body>${content}</body>
</html>`;
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  body { margin: 0; padding: 24px; background: #0b0d12; color: #e5e7eb; font: 14px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  pre { margin: 0; white-space: pre-wrap; word-break: break-word; }
</style>
</head>
<body><pre>${escapeHtml(content)}</pre></body>
</html>`;
};

export const renderArtifactViewerPage = (
  record: ArtifactRecord,
  textPreview: string | undefined,
): string => {
  const safeTitle = escapeHtml(record.title);
  const safeUrl = escapeHtml(record.externalUrl ?? record.url);
  const safeRawUrl = escapeHtml(record.rawUrl);
  const safeEmbedUrl = escapeHtml(record.embedUrl);
  const originLabel =
    record.origin === "provider-native"
      ? `${record.provider ?? "AI"} native`
      : `Local artifact${record.provider ? ` (${record.provider})` : ""}`;
  const isFrameKind = record.kind === "html" || record.kind === "svg";
  const bodyHtml = isFrameKind
    ? `<iframe class="frame" src="${safeEmbedUrl}" sandbox="allow-scripts allow-forms allow-downloads" referrerpolicy="no-referrer" title="${safeTitle}"></iframe>`
    : `<div class="code-shell"><pre class="code">${escapeHtml(textPreview ?? "Binary artifact. Use Download / Raw to open.")}</pre></div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${safeTitle} · Artifact v${record.version}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #090b10; color: #eef2f6; font: 14px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; display: flex; flex-direction: column; min-height: 100vh; }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 18px; border-bottom: 1px solid #1e2430; background: #10141d; }
  .meta { display: flex; align-items: center; gap: 10px; min-width: 0; }
  h1 { margin: 0; font-size: 15px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 48vw; }
  .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #1b2232; color: #9fb3c8; border: 1px solid #2b3448; text-transform: uppercase; letter-spacing: 0.04em; }
  .actions { display: flex; gap: 8px; }
  a.btn, button.btn { appearance: none; border: 1px solid #2b3448; background: #161c29; color: #eef2f6; border-radius: 8px; padding: 6px 12px; font-size: 12px; font-weight: 500; text-decoration: none; cursor: pointer; }
  a.btn:hover, button.btn:hover { background: #1f283b; }
  main { flex: 1; display: flex; flex-direction: column; }
  .frame { flex: 1; width: 100%; min-height: calc(100vh - 58px); border: 0; background: #0b0d12; }
  .code-shell { padding: 20px; max-width: 1100px; width: 100%; margin: 0 auto; }
  .code { margin: 0; padding: 18px; border-radius: 12px; background: #10141d; border: 1px solid #1e2430; font: 13px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; word-break: break-word; overflow-x: auto; }
</style>
</head>
<body>
  <header>
    <div class="meta">
      <h1>${safeTitle}</h1>
      <span class="badge">${escapeHtml(record.kind)}</span>
      <span class="badge">v${record.version}</span>
      <span class="badge">${escapeHtml(originLabel)}</span>
    </div>
    <div class="actions">
      <button class="btn" id="copy-link" type="button" data-url="${safeUrl}">Copy link</button>
      <a class="btn" href="${safeRawUrl}" target="_blank" rel="noopener noreferrer">Raw</a>
      <a class="btn" href="${safeRawUrl}&download=1" download="${escapeHtml(record.fileName)}">Download</a>
    </div>
  </header>
  <main>${bodyHtml}</main>
  <script>
    document.getElementById("copy-link")?.addEventListener("click", async (event) => {
      const btn = event.currentTarget;
      const url = btn.getAttribute("data-url") || location.href;
      try {
        await navigator.clipboard.writeText(url);
        btn.textContent = "Copied!";
        setTimeout(() => { btn.textContent = "Copy link"; }, 1500);
      } catch {}
    });
  </script>
</body>
</html>`;
};
