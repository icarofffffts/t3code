import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as ArtifactRenderer from "./ArtifactRenderer.ts";
import * as ArtifactService from "./ArtifactService.ts";

describe("ArtifactRenderer pure helpers", () => {
  it("sanitizes unsafe filenames and assigns kind extensions", () => {
    expect(ArtifactRenderer.sanitizeFileName("Sales Report / Q4", "html")).toBe(
      "Sales Report - Q4.html",
    );
    expect(ArtifactRenderer.sanitizeFileName("...secret.svg", "svg")).toBe("secret.svg");
  });

  it("renders sandboxed iframe viewer pages and escapes HTML in titles", () => {
    const html = ArtifactRenderer.renderArtifactViewerPage(
      {
        id: "art_1",
        version: 2,
        title: "<script>alert(1)</script>",
        kind: "html",
        origin: "local-fallback",
        provider: "codex",
        mimeType: "text/html; charset=utf-8",
        fileName: "demo.html",
        sizeBytes: 32,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        url: "http://127.0.0.1:3773/artifacts/art_1?t=tok",
        rawUrl: "http://127.0.0.1:3773/artifacts/art_1/raw?t=tok",
        embedUrl: "http://127.0.0.1:3773/artifacts/art_1/embed?t=tok",
        markdownLink: "[demo](http://127.0.0.1:3773/artifacts/art_1?t=tok)",
      },
      "<h1>Hi</h1>",
    );
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('sandbox="allow-scripts allow-forms allow-downloads"');
    expect(html).toContain("Local artifact (codex)");
  });
});

const makeArtifactTestLayer = (options?: {
  readonly env?: NodeJS.ProcessEnv;
  readonly onPublish?: (url: string, auth: string | undefined) => string | undefined;
}) => {
  const mockHttp = HttpClient.make((request) => {
    const published = options?.onPublish?.(request.url, request.headers.authorization);
    if (published) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ externalUrl: published }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    }
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 404 })));
  });

  return ArtifactService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, mockHttp),
        Layer.succeed(HostProcess.Environment, options?.env ?? {}),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-artifacts-test-" }),
      ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    ),
  );
};

describe("ArtifactService", () => {
  it.effect("creates versioned local artifacts, verifies tokens, lists, reads, and deletes", () => {
    const layer = makeArtifactTestLayer({
      env: { T3CODE_ARTIFACT_PUBLIC_ORIGIN: "https://t3.example.com" },
    });
    return Effect.gen(function* () {
      const service = yield* ArtifactService.ArtifactService;
      const threadId = ThreadId.make("thread-art-1");

      const v1 = yield* service.create({
        title: "Revenue Dashboard",
        kind: "html",
        content: "<!doctype html><html><body><h1>v1</h1></body></html>",
        provider: "antigravity",
        threadId,
        allowSourcePath: false,
      });
      expect(v1.version).toBe(1);
      expect(v1.origin).toBe("local-fallback");
      expect(v1.url).toContain("https://t3.example.com/artifacts/");
      expect(v1.markdownLink).toBe(`[Revenue Dashboard](${v1.url})`);

      const v2 = yield* service.create({
        artifactId: v1.id,
        title: "Revenue Dashboard",
        kind: "html",
        content: "<!doctype html><html><body><h1>v2</h1></body></html>",
        provider: "antigravity",
        threadId,
        allowSourcePath: false,
      });
      expect(v2.version).toBe(2);
      expect(v2.url).toBe(v1.url);

      const token = new URL(v2.url).searchParams.get("t");
      const served = yield* service.readForHttp(v2.id, token);
      expect(served.record.version).toBe(2);
      expect(served.embedHtml).toContain("<h1>v2</h1>");

      const badToken = yield* Effect.exit(service.readForHttp(v2.id, "wrong-token"));
      expect(Exit.isFailure(badToken)).toBe(true);

      const listed = yield* service.list({ threadOnly: true, threadId });
      expect(listed.artifacts).toHaveLength(1);
      expect(listed.artifacts[0]?.id).toBe(v2.id);

      const fetched = yield* service.get({ artifactId: v2.id, includeContent: true });
      expect(fetched.content).toContain("<h1>v2</h1>");

      const removed = yield* service.remove({ artifactId: v2.id });
      expect(removed.deleted).toBe(true);

      const afterDelete = yield* Effect.exit(service.get({ artifactId: v2.id }));
      expect(Exit.isFailure(afterDelete)).toBe(true);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "automatically publishes to the configured external site webhook and prefers externalUrl",
    () => {
      const seen: Array<{ readonly url: string; readonly auth: string | undefined }> = [];
      const layer = makeArtifactTestLayer({
        env: {
          T3CODE_ARTIFACT_PUBLISH_URL: "https://site.example.com/api/artifacts",
          T3CODE_ARTIFACT_PUBLISH_TOKEN: "secret-hook-token",
        },
        onPublish: (url, auth) => {
          seen.push({ url, auth });
          return "https://site.example.com/a/rev-123";
        },
      });
      return Effect.gen(function* () {
        const service = yield* ArtifactService.ArtifactService;
        const created = yield* service.create({
          title: "Architecture Diagram",
          kind: "mermaid",
          content: "flowchart LR\n  A --> B",
          provider: "claude",
          origin: "provider-native",
          allowSourcePath: false,
        });
        expect(seen).toEqual([
          { url: "https://site.example.com/api/artifacts", auth: "Bearer secret-hook-token" },
        ]);
        expect(created.externalUrl).toBe("https://site.example.com/a/rev-123");
        expect(created.markdownLink).toBe(
          "[Architecture Diagram](https://site.example.com/a/rev-123)",
        );
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("refuses local sourcePath when caller is not full-access", () => {
    const layer = makeArtifactTestLayer();
    return Effect.gen(function* () {
      const service = yield* ArtifactService.ArtifactService;
      const exit = yield* Effect.exit(
        service.create({
          title: "Local File",
          kind: "file",
          sourcePath: "/etc/hosts",
          allowSourcePath: false,
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }).pipe(Effect.provide(layer));
  });
});
