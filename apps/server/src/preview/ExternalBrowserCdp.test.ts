import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as ExternalBrowserCdp from "./ExternalBrowserCdp.ts";

const win32Join = (...parts: ReadonlyArray<string>) => parts.join("\\");

describe("ExternalBrowserCdp pure helpers", () => {
  it("accepts only loopback CDP endpoints and rejects LAN/public/invalid URLs", () => {
    expect(ExternalBrowserCdp.isLoopbackCdpEndpoint("http://127.0.0.1:9222")).toBe(true);
    expect(ExternalBrowserCdp.isLoopbackCdpEndpoint("ws://localhost:9222/devtools/browser/1")).toBe(
      true,
    );
    expect(ExternalBrowserCdp.isLoopbackCdpEndpoint("http://[::1]:9222")).toBe(true);

    expect(ExternalBrowserCdp.isLoopbackCdpEndpoint("http://192.168.1.10:9222")).toBe(false);
    expect(ExternalBrowserCdp.isLoopbackCdpEndpoint("http://example.com:9222")).toBe(false);
    expect(ExternalBrowserCdp.isLoopbackCdpEndpoint("file:///C:/Windows/win.ini")).toBe(false);
    expect(ExternalBrowserCdp.isLoopbackCdpEndpoint("not a url")).toBe(false);
  });

  it("normalizes ws/localhost endpoints into canonical loopback HTTP origin", () => {
    expect(
      ExternalBrowserCdp.normalizeHttpEndpoint("ws://localhost:9222/devtools/browser/abc"),
    ).toBe("http://127.0.0.1:9222");
    expect(ExternalBrowserCdp.normalizeHttpEndpoint("https://127.0.0.1:9443/json/version")).toBe(
      "https://127.0.0.1:9443",
    );
    expect(ExternalBrowserCdp.normalizeHttpEndpoint("http://10.0.0.5:9222")).toBeNull();
  });

  it("parses DevToolsActivePort files across LF and CRLF line endings", () => {
    expect(
      ExternalBrowserCdp.parseDevToolsActivePort("9222\r\n/devtools/browser/1234-5678\r\n"),
    ).toEqual({
      port: 9222,
      wsPath: "/devtools/browser/1234-5678",
    });
    expect(ExternalBrowserCdp.parseDevToolsActivePort("0\n/devtools/browser/x")).toBeUndefined();
    expect(ExternalBrowserCdp.parseDevToolsActivePort("9222\nno-leading-slash")).toBeUndefined();
    expect(ExternalBrowserCdp.parseDevToolsActivePort("only-one-line")).toBeUndefined();
  });

  it("infers Chromium browser kinds from CDP version and user agent", () => {
    expect(ExternalBrowserCdp.inferBrowserKind("Edg/136.0.0.0", "Mozilla/5.0 Edg/136.0.0.0")).toBe(
      "edge",
    );
    expect(ExternalBrowserCdp.inferBrowserKind("Chrome/136.0.0.0", "Brave/136")).toBe("brave");
    expect(ExternalBrowserCdp.inferBrowserKind("Chrome/136.0.0.0", "OPR/118.0")).toBe("opera");
    expect(ExternalBrowserCdp.inferBrowserKind("Chrome/136.0.0.0", "Vivaldi/7.0")).toBe("vivaldi");
    expect(ExternalBrowserCdp.inferBrowserKind("Chrome/136.0.0.0")).toBe("chrome");
    expect(ExternalBrowserCdp.inferBrowserKind(undefined, undefined, "helium")).toBe("helium");
  });

  it("builds Windows browser search specifications with Chrome, Edge, and Brave", () => {
    const specs = ExternalBrowserCdp.browserSpecsForPlatform(
      {
        platform: "win32",
        home: "C:\\Users\\alice",
        localAppData: "C:\\Users\\alice\\AppData\\Local",
        appData: "C:\\Users\\alice\\AppData\\Roaming",
        programFiles: "C:\\Program Files",
        programFilesX86: "C:\\Program Files (x86)",
      },
      { join: win32Join },
    );
    const kinds = specs.map((spec) => spec.kind);
    expect(kinds).toContain("chrome");
    expect(kinds).toContain("edge");
    expect(kinds).toContain("brave");
  });
});

const stubCdpPort = 19_222;

const mockHttpClient = HttpClient.make((request) => {
  if (request.url === `http://127.0.0.1:${stubCdpPort}/json/version`) {
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          JSON.stringify({
            Browser: "Edg/136.0.7103.49",
            "Protocol-Version": "1.3",
            "User-Agent": "Mozilla/5.0 Edg/136.0.7103.49",
            webSocketDebuggerUrl: `ws://127.0.0.1:${stubCdpPort}/devtools/browser/test-id`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
  }
  if (request.url === `http://127.0.0.1:${stubCdpPort}/json/list`) {
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          JSON.stringify([
            {
              id: "target-1",
              type: "page",
              title: "Inbox",
              url: "https://mail.example.com",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
  }
  return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 404 })));
});

const testLayer = ExternalBrowserCdp.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(HttpClient.HttpClient, mockHttpClient),
      Layer.succeed(HostProcess.Platform, "linux"),
      Layer.succeed(HostProcess.HomeDirectory, "/nonexistent-test-home"),
      Layer.succeed(HostProcess.Environment, {
        HOME: "/nonexistent-test-home",
        XDG_CONFIG_HOME: "/nonexistent-test-home/.config",
      }),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-ext-browser-test-" }),
    ).pipe(Layer.provideMerge(NodeServices.layer)),
  ),
);

it.layer(testLayer)("ExternalBrowserCdp service", (it) => {
  it.effect("discovers running CDP endpoints on probed loopback ports", () =>
    Effect.gen(function* () {
      const service = yield* ExternalBrowserCdp.ExternalBrowserCdp;
      const result = yield* service.discover({ ports: [stubCdpPort] });
      const matched = result.running.find(
        (entry) => entry.endpoint === `http://127.0.0.1:${stubCdpPort}`,
      );
      expect(matched).toMatchObject({
        kind: "edge",
        name: "Microsoft Edge",
        endpoint: `http://127.0.0.1:${stubCdpPort}`,
        wsEndpoint: `ws://127.0.0.1:${stubCdpPort}/devtools/browser/test-id`,
        source: "cdp-port",
        tabCount: 1,
      });
    }),
  );

  it.effect("rejects non-loopback CDP endpoints on tabs/evaluate/act calls", () =>
    Effect.gen(function* () {
      const service = yield* ExternalBrowserCdp.ExternalBrowserCdp;
      const exit = yield* Effect.exit(
        service.tabs({
          action: "list",
          endpoint: "http://192.168.0.50:9222",
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});
