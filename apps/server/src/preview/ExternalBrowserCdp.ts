// oxlint-disable effecttsgo/node-builtin-import -- Playwright CDP loading and detached user-visible browser launch require node:module and node:child_process.
import {
  ExternalBrowserConnectionError,
  ExternalBrowserEndpointDeniedError,
  ExternalBrowserLaunchError,
  ExternalBrowserNotFoundError,
  ExternalBrowserOperationError,
  ExternalBrowserTabNotFoundError,
  type ExternalBrowserActInput,
  type ExternalBrowserActResult,
  type ExternalBrowserDiscoverInput,
  type ExternalBrowserDiscoverResult,
  type ExternalBrowserError,
  type ExternalBrowserEvaluateInput,
  type ExternalBrowserEvaluateResult,
  type ExternalBrowserInstalled,
  type ExternalBrowserInstance,
  type ExternalBrowserKind,
  type ExternalBrowserLaunchInput,
  type ExternalBrowserLaunchResult,
  type ExternalBrowserManagedProfile,
  type ExternalBrowserSnapshotInput,
  type ExternalBrowserSnapshotResult,
  type ExternalBrowserTab,
  type ExternalBrowserTabsInput,
  type ExternalBrowserTabsResult,
} from "@t3tools/contracts/externalBrowser";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import type { Browser, Page } from "playwright-core";

import * as ServerConfig from "../config.ts";
import * as ServerBrowserPage from "./ServerBrowserPage.ts";

const requirePlaywright = NodeModule.createRequire(import.meta.url);
const loadPlaywright = () =>
  requirePlaywright("playwright-core") as typeof import("playwright-core");

const isConnectionError = Schema.is(ExternalBrowserConnectionError);

const DEFAULT_CDP_PORTS: ReadonlyArray<number> = [9222, 9223, 9224, 9225, 9229];
const PROBE_TIMEOUT = Duration.millis(500);
const CONNECT_PROBE_TIMEOUT = Duration.millis(2_000);
const CONNECT_TIMEOUT_MS = 10_000;
const LAUNCH_READY_TIMEOUT_MS = 15_000;
const LAUNCH_POLL_INTERVAL = Duration.millis(200);
const DEFAULT_EVALUATE_TIMEOUT_MS = 15_000;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface BrowserSpec {
  readonly kind: ExternalBrowserKind;
  readonly name: string;
  readonly executableCandidates: ReadonlyArray<string>;
  readonly userDataDirs: ReadonlyArray<string>;
}

export interface BrowserSearchEnv {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly localAppData?: string | undefined;
  readonly appData?: string | undefined;
  readonly programFiles?: string | undefined;
  readonly programFilesX86?: string | undefined;
  readonly xdgConfigHome?: string | undefined;
}

export const isLoopbackCdpEndpoint = (raw: string): boolean => {
  try {
    const parsed = new URL(raw);
    if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) return false;
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
};

export const normalizeHttpEndpoint = (raw: string): string | null => {
  if (!isLoopbackCdpEndpoint(raw)) return null;
  const parsed = new URL(raw);
  const protocol = parsed.protocol === "wss:" || parsed.protocol === "https:" ? "https:" : "http:";
  const host = parsed.hostname.toLowerCase() === "localhost" ? "127.0.0.1" : parsed.hostname;
  const port = parsed.port ? `:${parsed.port}` : "";
  return `${protocol}//${host}${port}`;
};

export const parseDevToolsActivePort = (
  content: string,
): { readonly port: number; readonly wsPath: string } | undefined => {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return undefined;
  const port = Number.parseInt(lines[0]!, 10);
  const wsPath = lines[1]!;
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return undefined;
  if (!wsPath.startsWith("/")) return undefined;
  return { port, wsPath };
};

export const inferBrowserKind = (
  browserVersion?: string,
  userAgent?: string,
  hint?: ExternalBrowserKind,
): ExternalBrowserKind => {
  const combined = `${browserVersion ?? ""} ${userAgent ?? ""}`.toLowerCase();
  if (combined.includes("edg/")) return "edge";
  if (combined.includes("brave")) return "brave";
  if (combined.includes("vivaldi")) return "vivaldi";
  if (combined.includes("opr/") || combined.includes("opera")) return "opera";
  if (combined.includes("helium")) return "helium";
  if (combined.includes("chrome/")) return hint ?? "chrome";
  if (combined.includes("chromium")) return hint ?? "chromium";
  return hint ?? "custom";
};

const browserDisplayName = (kind: ExternalBrowserKind): string => {
  switch (kind) {
    case "chrome":
      return "Google Chrome";
    case "edge":
      return "Microsoft Edge";
    case "brave":
      return "Brave";
    case "vivaldi":
      return "Vivaldi";
    case "opera":
      return "Opera";
    case "chromium":
      return "Chromium";
    case "helium":
      return "Helium";
    case "custom":
      return "Chromium Browser";
  }
};

export const browserSpecsForPlatform = (
  env: BrowserSearchEnv,
  pathApi: Pick<Path.Path, "join">,
): ReadonlyArray<BrowserSpec> => {
  if (env.platform === "win32") {
    const pf = env.programFiles ?? "C:\\Program Files";
    const pf86 = env.programFilesX86 ?? "C:\\Program Files (x86)";
    const local = env.localAppData ?? pathApi.join(env.home, "AppData", "Local");
    const roaming = env.appData ?? pathApi.join(env.home, "AppData", "Roaming");
    return [
      {
        kind: "chrome",
        name: "Google Chrome",
        executableCandidates: [
          pathApi.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
          pathApi.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
          pathApi.join(local, "Google", "Chrome", "Application", "chrome.exe"),
        ],
        userDataDirs: [pathApi.join(local, "Google", "Chrome", "User Data")],
      },
      {
        kind: "edge",
        name: "Microsoft Edge",
        executableCandidates: [
          pathApi.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
          pathApi.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
          pathApi.join(local, "Microsoft", "Edge", "Application", "msedge.exe"),
        ],
        userDataDirs: [pathApi.join(local, "Microsoft", "Edge", "User Data")],
      },
      {
        kind: "brave",
        name: "Brave",
        executableCandidates: [
          pathApi.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          pathApi.join(pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          pathApi.join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        ],
        userDataDirs: [pathApi.join(local, "BraveSoftware", "Brave-Browser", "User Data")],
      },
      {
        kind: "vivaldi",
        name: "Vivaldi",
        executableCandidates: [
          pathApi.join(local, "Vivaldi", "Application", "vivaldi.exe"),
          pathApi.join(pf, "Vivaldi", "Application", "vivaldi.exe"),
        ],
        userDataDirs: [pathApi.join(local, "Vivaldi", "User Data")],
      },
      {
        kind: "opera",
        name: "Opera",
        executableCandidates: [
          pathApi.join(local, "Programs", "Opera", "opera.exe"),
          pathApi.join(pf, "Opera", "opera.exe"),
        ],
        userDataDirs: [pathApi.join(roaming, "Opera Software", "Opera Stable")],
      },
      {
        kind: "helium",
        name: "Helium",
        executableCandidates: [pathApi.join(local, "imput", "Helium", "Application", "chrome.exe")],
        userDataDirs: [pathApi.join(local, "imput", "Helium", "User Data")],
      },
    ];
  }

  if (env.platform === "darwin") {
    const appSupport = pathApi.join(env.home, "Library", "Application Support");
    return [
      {
        kind: "chrome",
        name: "Google Chrome",
        executableCandidates: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
        userDataDirs: [pathApi.join(appSupport, "Google", "Chrome")],
      },
      {
        kind: "edge",
        name: "Microsoft Edge",
        executableCandidates: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
        userDataDirs: [pathApi.join(appSupport, "Microsoft Edge")],
      },
      {
        kind: "brave",
        name: "Brave",
        executableCandidates: ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
        userDataDirs: [pathApi.join(appSupport, "BraveSoftware", "Brave-Browser")],
      },
      {
        kind: "vivaldi",
        name: "Vivaldi",
        executableCandidates: ["/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"],
        userDataDirs: [pathApi.join(appSupport, "Vivaldi")],
      },
      {
        kind: "chromium",
        name: "Chromium",
        executableCandidates: ["/Applications/Chromium.app/Contents/MacOS/Chromium"],
        userDataDirs: [pathApi.join(appSupport, "Chromium")],
      },
    ];
  }

  const configHome = env.xdgConfigHome ?? pathApi.join(env.home, ".config");
  return [
    {
      kind: "chrome",
      name: "Google Chrome",
      executableCandidates: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"],
      userDataDirs: [pathApi.join(configHome, "google-chrome")],
    },
    {
      kind: "edge",
      name: "Microsoft Edge",
      executableCandidates: ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"],
      userDataDirs: [pathApi.join(configHome, "microsoft-edge")],
    },
    {
      kind: "brave",
      name: "Brave",
      executableCandidates: ["/usr/bin/brave-browser", "/usr/bin/brave"],
      userDataDirs: [pathApi.join(configHome, "BraveSoftware", "Brave-Browser")],
    },
    {
      kind: "chromium",
      name: "Chromium",
      executableCandidates: ["/usr/bin/chromium", "/usr/bin/chromium-browser"],
      userDataDirs: [pathApi.join(configHome, "chromium")],
    },
  ];
};

interface CdpVersionResponse {
  readonly Browser?: string;
  readonly "Protocol-Version"?: string;
  readonly "User-Agent"?: string;
  readonly webSocketDebuggerUrl?: string;
}

interface CdpTargetResponse {
  readonly id?: string;
  readonly type?: string;
  readonly title?: string;
  readonly url?: string;
}

export interface ExternalBrowserCdpService {
  readonly discover: (
    input?: ExternalBrowserDiscoverInput,
  ) => Effect.Effect<ExternalBrowserDiscoverResult, ExternalBrowserError>;
  readonly launchProfile: (
    input: ExternalBrowserLaunchInput,
  ) => Effect.Effect<ExternalBrowserLaunchResult, ExternalBrowserError>;
  readonly tabs: (
    input: ExternalBrowserTabsInput,
  ) => Effect.Effect<ExternalBrowserTabsResult, ExternalBrowserError>;
  readonly snapshot: (
    input: ExternalBrowserSnapshotInput,
  ) => Effect.Effect<ExternalBrowserSnapshotResult, ExternalBrowserError>;
  readonly act: (
    input: ExternalBrowserActInput,
  ) => Effect.Effect<ExternalBrowserActResult, ExternalBrowserError>;
  readonly evaluate: (
    input: ExternalBrowserEvaluateInput,
  ) => Effect.Effect<ExternalBrowserEvaluateResult, ExternalBrowserError>;
}

export class ExternalBrowserCdp extends Context.Service<
  ExternalBrowserCdp,
  ExternalBrowserCdpService
>()("t3/preview/ExternalBrowserCdp") {}

const launchHintForPlatform = (platform: NodeJS.Platform): string => {
  if (platform === "win32") {
    return "Call browser_external_launch to open a persistent logged-in Chrome/Edge profile automatically, or launch your browser with --remote-debugging-port=9222 (e.g. chrome.exe --remote-debugging-port=9222).";
  }
  if (platform === "darwin") {
    return "Call browser_external_launch to open a persistent logged-in Chrome/Edge/Brave profile automatically, or start Chrome with --remote-debugging-port=9222.";
  }
  return "Call browser_external_launch to open a persistent logged-in Chromium profile automatically, or start your browser with --remote-debugging-port=9222.";
};

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;

  const profilesRoot = pathApi.join(config.stateDir, "external-browser-profiles");
  const searchEnv: BrowserSearchEnv = {
    platform,
    home: env.HOME ?? env.USERPROFILE ?? homeDir,
    localAppData: env.LOCALAPPDATA,
    appData: env.APPDATA,
    programFiles: env.ProgramFiles,
    programFilesX86: env["ProgramFiles(x86)"],
    xdgConfigHome: env.XDG_CONFIG_HOME,
  };
  const specs = browserSpecsForPlatform(searchEnv, pathApi);

  // Shares the caller's service span across per-port discovery probes.
  const probeCdpHttp = Effect.fnUntraced(
    function* (httpEndpoint: string, timeout: Duration.Input = PROBE_TIMEOUT) {
      const versionRes = yield* http
        .execute(HttpClientRequest.get(`${httpEndpoint}/json/version`))
        .pipe(Effect.timeout(timeout));
      if (versionRes.status < 200 || versionRes.status >= 300) return null;
      const version = (yield* versionRes.json) as CdpVersionResponse;
      const targets = yield* http.execute(HttpClientRequest.get(`${httpEndpoint}/json/list`)).pipe(
        Effect.timeout(timeout),
        Effect.flatMap((res) =>
          res.status >= 200 && res.status < 300 ? res.json : Effect.succeed([]),
        ),
        Effect.map((raw) => (Array.isArray(raw) ? (raw as ReadonlyArray<CdpTargetResponse>) : [])),
        Effect.orElseSucceed(() => [] as ReadonlyArray<CdpTargetResponse>),
      );
      return { version, targets };
    },
    Effect.orElseSucceed(() => null),
  );

  // Cache CDP browser connections by wsEndpoint so Playwright Page references (and aria-ref maps)
  // survive between browser_external_snapshot and browser_external_act calls.
  const connections = new Map<string, Promise<Browser>>();

  const connectWs = async (wsEndpoint: string, httpEndpoint: string): Promise<Browser> => {
    const existing = connections.get(wsEndpoint);
    if (existing) {
      const resolved = await existing.catch(() => undefined);
      if (resolved && resolved.isConnected()) return resolved;
      connections.delete(wsEndpoint);
    }
    const { chromium } = loadPlaywright();
    const pending = chromium
      .connectOverCDP(wsEndpoint, { isLocal: true, timeout: CONNECT_TIMEOUT_MS })
      .then((browser) => {
        browser.on("disconnected", () => {
          if (connections.get(wsEndpoint) === pending) connections.delete(wsEndpoint);
        });
        return browser;
      });
    connections.set(wsEndpoint, pending);
    try {
      return await pending;
    } catch (cause) {
      if (connections.get(wsEndpoint) === pending) connections.delete(wsEndpoint);
      throw new ExternalBrowserConnectionError({ endpoint: httpEndpoint, cause });
    }
  };

  yield* Effect.addFinalizer(() =>
    Effect.suspend(() => {
      const active = [...connections.values()];
      connections.clear();
      // For connectOverCDP, browser.close() disconnects the CDP client without closing the user's browser.
      return Effect.forEach(
        active,
        (pending) =>
          Effect.promise(async () => {
            const browser = await pending.catch(() => undefined);
            await browser?.close().catch(Function.constVoid);
          }),
        { concurrency: 4, discard: true },
      );
    }),
  );

  const fileExists = (filePath: string) =>
    fs.stat(filePath).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );

  const readActivePort = (dirPath: string) =>
    fs.readFileString(pathApi.join(dirPath, "DevToolsActivePort")).pipe(
      Effect.map(parseDevToolsActivePort),
      Effect.orElseSucceed(() => undefined),
    );

  const listManagedProfiles = Effect.fnUntraced(function* () {
    const entries = yield* fs
      .readDirectory(profilesRoot)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    const profiles: Array<ExternalBrowserManagedProfile> = [];
    for (const name of entries) {
      const profileDir = pathApi.join(profilesRoot, name);
      const isDir = yield* fs.stat(profileDir).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
      if (!isDir) continue;
      const activePort = yield* readActivePort(profileDir);
      let running = false;
      let endpoint: string | undefined;
      if (activePort) {
        const candidate = `http://127.0.0.1:${activePort.port}`;
        const probed = yield* probeCdpHttp(candidate);
        if (probed) {
          running = true;
          endpoint = candidate;
        }
      }
      profiles.push({
        name,
        profileDir,
        running,
        ...(endpoint === undefined ? {} : { endpoint }),
      });
    }
    return profiles;
  });

  const discover: ExternalBrowserCdpService["discover"] = Effect.fn("ExternalBrowserCdp.discover")(
    function* (input) {
      const runningByEndpoint = new Map<string, ExternalBrowserInstance>();
      const installed: Array<ExternalBrowserInstalled> = [];
      const activeUserDataDirs = new Set<string>();

      // Runs inside ExternalBrowserCdp.discover's span for each candidate endpoint.
      const recordEndpoint = Effect.fnUntraced(function* (
        httpEndpoint: string,
        source: ExternalBrowserInstance["source"],
        hintKind?: ExternalBrowserKind,
        profileName?: string,
        fallbackWsPath?: string,
      ) {
        if (runningByEndpoint.has(httpEndpoint)) return true;
        const probed = yield* probeCdpHttp(httpEndpoint);
        if (!probed) return false;
        const kind = inferBrowserKind(
          probed.version.Browser,
          probed.version["User-Agent"],
          hintKind,
        );
        const pageCount = probed.targets.filter((target) => target.type === "page").length;
        const parsedHttp = new URL(httpEndpoint);
        const wsEndpoint =
          probed.version.webSocketDebuggerUrl ??
          (fallbackWsPath ? `ws://${parsedHttp.host}${fallbackWsPath}` : undefined);
        runningByEndpoint.set(httpEndpoint, {
          kind,
          name: browserDisplayName(kind),
          endpoint: httpEndpoint,
          ...(wsEndpoint === undefined ? {} : { wsEndpoint }),
          ...(probed.version.Browser === undefined
            ? {}
            : { browserVersion: probed.version.Browser }),
          ...(probed.version["User-Agent"] === undefined
            ? {}
            : { userAgent: probed.version["User-Agent"] }),
          ...(probed.version["Protocol-Version"] === undefined
            ? {}
            : { protocolVersion: probed.version["Protocol-Version"] }),
          source,
          ...(profileName === undefined ? {} : { profileName }),
          tabCount: pageCount,
        });
        return true;
      });

      const managedProfiles = yield* listManagedProfiles();
      for (const profile of managedProfiles) {
        if (profile.endpoint) {
          yield* recordEndpoint(profile.endpoint, "managed-profile", undefined, profile.name);
        }
      }

      for (const spec of specs) {
        let foundExecutable: string | undefined;
        for (const candidate of spec.executableCandidates) {
          if (yield* fileExists(candidate)) {
            foundExecutable = candidate;
            break;
          }
        }
        let cdpActive = false;
        let foundUserDataDir: string | undefined;
        for (const dir of spec.userDataDirs) {
          const exists = yield* fs.stat(dir).pipe(
            Effect.map((info) => info.type === "Directory"),
            Effect.orElseSucceed(() => false),
          );
          if (!exists) continue;
          foundUserDataDir ??= dir;
          const activePort = yield* readActivePort(dir);
          if (activePort) {
            const ok = yield* recordEndpoint(
              `http://127.0.0.1:${activePort.port}`,
              "devtools-active-port",
              spec.kind,
              undefined,
              activePort.wsPath,
            );
            if (ok) {
              cdpActive = true;
              activeUserDataDirs.add(dir);
            }
          }
        }
        if (foundExecutable) {
          installed.push({
            kind: spec.kind,
            name: spec.name,
            executablePath: foundExecutable,
            ...(foundUserDataDir === undefined ? {} : { userDataDir: foundUserDataDir }),
            cdpActive:
              cdpActive ||
              (foundUserDataDir !== undefined && activeUserDataDirs.has(foundUserDataDir)),
          });
        }
      }

      const portsToProbe = new Set<number>([...DEFAULT_CDP_PORTS, ...(input?.ports ?? [])]);
      yield* Effect.forEach(
        [...portsToProbe],
        (port) => recordEndpoint(`http://127.0.0.1:${port}`, "cdp-port"),
        { concurrency: 6 },
      );

      return {
        running: [...runningByEndpoint.values()],
        installed,
        managedProfiles,
        launchHint: launchHintForPlatform(platform),
      };
    },
  );

  const resolveEndpoint = Effect.fnUntraced(function* (explicit?: string) {
    if (explicit !== undefined) {
      const normalized = normalizeHttpEndpoint(explicit);
      if (normalized === null) {
        return yield* new ExternalBrowserEndpointDeniedError({ endpoint: explicit });
      }
      const probed = yield* probeCdpHttp(normalized, CONNECT_PROBE_TIMEOUT);
      if (!probed || !probed.version.webSocketDebuggerUrl) {
        return yield* new ExternalBrowserConnectionError({ endpoint: normalized });
      }
      const wsEndpoint = probed.version.webSocketDebuggerUrl;
      if (!isLoopbackCdpEndpoint(wsEndpoint)) {
        return yield* new ExternalBrowserEndpointDeniedError({ endpoint: wsEndpoint });
      }
      return {
        httpEndpoint: normalized,
        wsEndpoint,
        kind: inferBrowserKind(probed.version.Browser, probed.version["User-Agent"]),
      };
    }

    const discovered = yield* discover();
    const first = discovered.running[0];
    if (!first) {
      return yield* new ExternalBrowserNotFoundError({
        reason: `No running Chromium browser with CDP remote debugging was detected. ${discovered.launchHint}`,
      });
    }
    const wsEndpoint = first.wsEndpoint;
    if (wsEndpoint && isLoopbackCdpEndpoint(wsEndpoint)) {
      return { httpEndpoint: first.endpoint, wsEndpoint, kind: first.kind };
    }
    const probed = yield* probeCdpHttp(first.endpoint, CONNECT_PROBE_TIMEOUT);
    if (!probed?.version.webSocketDebuggerUrl) {
      return yield* new ExternalBrowserConnectionError({ endpoint: first.endpoint });
    }
    return {
      httpEndpoint: first.endpoint,
      wsEndpoint: probed.version.webSocketDebuggerUrl,
      kind: first.kind,
    };
  });

  const getPageTargetId = async (page: Page): Promise<string | undefined> => {
    const cdp = await page
      .context()
      .newCDPSession(page)
      .catch(() => undefined);
    if (!cdp) return undefined;
    try {
      const info = await cdp.send("Target.getTargetInfo");
      return info.targetInfo.targetId;
    } catch {
      return undefined;
    } finally {
      await cdp.detach().catch(Function.constVoid);
    }
  };

  const listConnectedPages = async (
    browser: Browser,
    endpoint: string,
    browserKind: ExternalBrowserKind,
  ): Promise<ReadonlyArray<{ readonly page: Page; readonly tab: ExternalBrowserTab }>> => {
    const pages = browser.contexts().flatMap((context) => context.pages());
    const resolved = await Promise.all(
      pages.map(async (page, index) => {
        const targetId = (await getPageTargetId(page)) ?? `page-${index}`;
        const title = await page.title().catch(() => "");
        return {
          page,
          tab: {
            targetId,
            title,
            url: page.url(),
            endpoint,
            browserKind,
          } satisfies ExternalBrowserTab,
        };
      }),
    );
    return resolved;
  };

  const resolvePage = Effect.fnUntraced(function* (input: {
    readonly endpoint?: string | undefined;
    readonly targetId?: string | undefined;
    readonly urlIncludes?: string | undefined;
  }) {
    const resolved = yield* resolveEndpoint(input.endpoint);
    const browser = yield* Effect.tryPromise({
      try: () => connectWs(resolved.wsEndpoint, resolved.httpEndpoint),
      catch: (cause) =>
        isConnectionError(cause)
          ? cause
          : new ExternalBrowserConnectionError({ endpoint: resolved.httpEndpoint, cause }),
    });
    const entries = yield* Effect.tryPromise({
      try: () => listConnectedPages(browser, resolved.httpEndpoint, resolved.kind),
      catch: (cause) =>
        new ExternalBrowserConnectionError({ endpoint: resolved.httpEndpoint, cause }),
    });

    const matched = input.targetId
      ? entries.find((entry) => entry.tab.targetId === input.targetId)
      : input.urlIncludes
        ? entries.find((entry) => entry.tab.url.includes(input.urlIncludes!))
        : (entries.find((entry) => /^https?:\/\//i.test(entry.tab.url)) ?? entries[0]);

    if (!matched) {
      return yield* new ExternalBrowserTabNotFoundError({
        endpoint: resolved.httpEndpoint,
        ...(input.targetId === undefined ? {} : { targetId: input.targetId }),
        ...(input.urlIncludes === undefined ? {} : { urlIncludes: input.urlIncludes }),
      });
    }
    return {
      browser,
      endpoint: resolved.httpEndpoint,
      browserKind: resolved.kind,
      page: matched.page,
      tab: matched.tab,
    };
  });

  const launchProfile: ExternalBrowserCdpService["launchProfile"] = Effect.fn(
    "ExternalBrowserCdp.launchProfile",
  )(function* (input) {
    const profileName = input.profileName ?? "default";
    const profileDir = pathApi.join(profilesRoot, profileName);
    yield* fs.makeDirectory(profileDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new ExternalBrowserLaunchError({
            browserKind: input.browser ?? "chrome",
            stage: "spawn",
            cause,
          }),
      ),
    );

    const existingPort = yield* readActivePort(profileDir);
    if (existingPort) {
      const candidateEndpoint = `http://127.0.0.1:${existingPort.port}`;
      const probed = yield* probeCdpHttp(candidateEndpoint, Duration.millis(1_500));
      if (probed?.version.webSocketDebuggerUrl) {
        const kind = inferBrowserKind(
          probed.version.Browser,
          probed.version["User-Agent"],
          input.browser,
        );
        if (input.url) {
          yield* Effect.tryPromise({
            try: async () => {
              const browser = await connectWs(
                probed.version.webSocketDebuggerUrl!,
                candidateEndpoint,
              );
              const context = browser.contexts()[0];
              const page = await context?.newPage();
              if (page) await page.goto(input.url!, { waitUntil: "domcontentloaded" });
            },
            catch: () => undefined,
          }).pipe(Effect.ignore);
        }
        return {
          endpoint: candidateEndpoint,
          wsEndpoint: probed.version.webSocketDebuggerUrl,
          browserKind: kind,
          profileName,
          profileDir,
          alreadyRunning: true,
        };
      }
    }

    let executablePath = input.executablePath;
    let browserKind: ExternalBrowserKind = input.browser ?? "custom";
    if (executablePath) {
      const exists = yield* fileExists(executablePath);
      if (!exists) {
        return yield* new ExternalBrowserLaunchError({
          browserKind,
          stage: "executable",
        });
      }
    } else {
      const discovered = yield* discover();
      const chosen = input.browser
        ? discovered.installed.find((item) => item.kind === input.browser)
        : discovered.installed[0];
      if (!chosen) {
        return yield* new ExternalBrowserLaunchError({
          browserKind: input.browser ?? "chrome",
          stage: "executable",
        });
      }
      executablePath = chosen.executablePath;
      browserKind = chosen.kind;
    }

    // Clear stale DevToolsActivePort before spawn so readiness detects the new process.
    yield* fs.remove(pathApi.join(profileDir, "DevToolsActivePort")).pipe(Effect.ignore);

    const args = [
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      ...(input.url ? [input.url] : []),
    ];

    const pid = yield* Effect.try({
      try: () => {
        const child = NodeChildProcess.spawn(executablePath!, args, {
          detached: true,
          stdio: "ignore",
        });
        child.unref();
        return child.pid;
      },
      catch: (cause) => new ExternalBrowserLaunchError({ browserKind, stage: "spawn", cause }),
    });

    const deadline = (yield* Clock.currentTimeMillis) + LAUNCH_READY_TIMEOUT_MS;
    while ((yield* Clock.currentTimeMillis) < deadline) {
      const activePort = yield* readActivePort(profileDir);
      if (activePort) {
        const endpoint = `http://127.0.0.1:${activePort.port}`;
        const probed = yield* probeCdpHttp(endpoint, Duration.millis(1_000));
        if (probed?.version.webSocketDebuggerUrl) {
          return {
            endpoint,
            wsEndpoint: probed.version.webSocketDebuggerUrl,
            browserKind: inferBrowserKind(
              probed.version.Browser,
              probed.version["User-Agent"],
              browserKind,
            ),
            profileName,
            profileDir,
            alreadyRunning: false,
            ...(pid === undefined ? {} : { pid }),
          };
        }
      }
      yield* Effect.sleep(LAUNCH_POLL_INTERVAL);
    }

    return yield* new ExternalBrowserLaunchError({ browserKind, stage: "ready" });
  });

  const tabs: ExternalBrowserCdpService["tabs"] = Effect.fn("ExternalBrowserCdp.tabs")(
    function* (input) {
      const resolved = yield* resolveEndpoint(input.endpoint);
      const browser = yield* Effect.tryPromise({
        try: () => connectWs(resolved.wsEndpoint, resolved.httpEndpoint),
        catch: (cause) =>
          isConnectionError(cause)
            ? cause
            : new ExternalBrowserConnectionError({ endpoint: resolved.httpEndpoint, cause }),
      });

      if (input.action === "open") {
        const created = yield* Effect.tryPromise({
          try: async () => {
            const context = browser.contexts()[0];
            if (!context) throw new Error("No default browser context is available.");
            const page = await context.newPage();
            if (input.url) {
              await page.goto(input.url, { waitUntil: "domcontentloaded", timeout: 20_000 });
            }
            const targetId = (await getPageTargetId(page)) ?? "page-new";
            const title = await page.title().catch(() => "");
            return {
              targetId,
              title,
              url: page.url(),
              endpoint: resolved.httpEndpoint,
              browserKind: resolved.kind,
              active: true,
            } satisfies ExternalBrowserTab;
          },
          catch: (cause) =>
            new ExternalBrowserOperationError({
              operation: "tabs.open",
              reason: cause instanceof Error ? cause.message : "Failed to open tab.",
              cause,
            }),
        });
        const updated = yield* Effect.tryPromise({
          try: () => listConnectedPages(browser, resolved.httpEndpoint, resolved.kind),
          catch: (cause) =>
            new ExternalBrowserConnectionError({ endpoint: resolved.httpEndpoint, cause }),
        });
        return {
          endpoint: resolved.httpEndpoint,
          tabs: updated.map((entry) => entry.tab),
          tab: created,
        };
      }

      const entries = yield* Effect.tryPromise({
        try: () => listConnectedPages(browser, resolved.httpEndpoint, resolved.kind),
        catch: (cause) =>
          new ExternalBrowserConnectionError({ endpoint: resolved.httpEndpoint, cause }),
      });

      if (input.action === "list") {
        return {
          endpoint: resolved.httpEndpoint,
          tabs: entries.map((entry) => entry.tab),
        };
      }

      const match = input.targetId
        ? entries.find((entry) => entry.tab.targetId === input.targetId)
        : undefined;
      if (!match) {
        return yield* new ExternalBrowserTabNotFoundError({
          endpoint: resolved.httpEndpoint,
          ...(input.targetId === undefined ? {} : { targetId: input.targetId }),
        });
      }

      if (input.action === "activate") {
        yield* Effect.tryPromise({
          try: () => match.page.bringToFront(),
          catch: (cause) =>
            new ExternalBrowserOperationError({
              operation: "tabs.activate",
              reason: cause instanceof Error ? cause.message : "Failed to focus tab.",
              cause,
            }),
        });
        return {
          endpoint: resolved.httpEndpoint,
          tabs: entries.map((entry) => ({
            ...entry.tab,
            active: entry.tab.targetId === match.tab.targetId,
          })),
          tab: { ...match.tab, active: true },
        };
      }

      yield* Effect.tryPromise({
        try: () => match.page.close(),
        catch: (cause) =>
          new ExternalBrowserOperationError({
            operation: "tabs.close",
            reason: cause instanceof Error ? cause.message : "Failed to close tab.",
            cause,
          }),
      });
      const remaining = entries
        .filter((entry) => entry.tab.targetId !== match.tab.targetId)
        .map((entry) => entry.tab);
      return {
        endpoint: resolved.httpEndpoint,
        tabs: remaining,
        closedTargetId: match.tab.targetId,
      };
    },
  );

  const snapshot: ExternalBrowserCdpService["snapshot"] = Effect.fn("ExternalBrowserCdp.snapshot")(
    function* (input) {
      const { page, tab, endpoint } = yield* resolvePage(input);
      const includePixels = input.includeImage === true || input.save === true;
      const capture = yield* Effect.tryPromise({
        try: async () => {
          const cdp = await page.context().newCDPSession(page);
          try {
            const rendering = {
              page,
              cdp,
              consoleEntries: [],
              networkEntries: [],
              actionTimeline: [],
              renderScale: "display" as const,
              fullScreenshot: input.save === true,
            };
            return includePixels
              ? await ServerBrowserPage.snapshot(rendering)
              : await ServerBrowserPage.snapshotMetadata(rendering);
          } finally {
            await cdp.detach().catch(Function.constVoid);
          }
        },
        catch: (cause) => {
          const op = ServerBrowserPage.toOperationError(cause);
          return new ExternalBrowserOperationError({
            operation: "snapshot",
            reason: op.message,
            cause,
          });
        },
      });
      return {
        ...capture,
        endpoint,
        targetId: tab.targetId,
      };
    },
  );

  const act: ExternalBrowserCdpService["act"] = Effect.fn("ExternalBrowserCdp.act")(
    function* (input) {
      const { page, tab, endpoint } = yield* resolvePage(input);
      const result = yield* Effect.tryPromise({
        try: () =>
          ServerBrowserPage.actBatch(page, {
            steps: input.steps,
            ...(input.stopOnError === undefined ? {} : { stopOnError: input.stopOnError }),
            ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
          }),
        catch: (cause) => {
          const op = ServerBrowserPage.toOperationError(cause, input.timeoutMs);
          return new ExternalBrowserOperationError({
            operation: "act",
            reason: op.message,
            cause,
          });
        },
      });
      return {
        endpoint,
        targetId: tab.targetId,
        ...result,
      };
    },
  );

  const evaluate: ExternalBrowserCdpService["evaluate"] = Effect.fn("ExternalBrowserCdp.evaluate")(
    function* (input) {
      const { page, tab, endpoint } = yield* resolvePage(input);
      const timeoutMs = input.timeoutMs ?? DEFAULT_EVALUATE_TIMEOUT_MS;
      const value = yield* Effect.tryPromise({
        try: async () => {
          const cdp = await page.context().newCDPSession(page);
          try {
            return await ServerBrowserPage.evaluate(
              page,
              cdp,
              {
                expression: input.expression,
                ...(input.awaitPromise === undefined ? {} : { awaitPromise: input.awaitPromise }),
              },
              timeoutMs,
            );
          } finally {
            await cdp.detach().catch(Function.constVoid);
          }
        },
        catch: (cause) => {
          const op = ServerBrowserPage.toOperationError(cause, timeoutMs);
          return new ExternalBrowserOperationError({
            operation: "evaluate",
            reason: op.message,
            cause,
          });
        },
      });
      return {
        endpoint,
        targetId: tab.targetId,
        value,
      };
    },
  );

  return ExternalBrowserCdp.of({
    discover,
    launchProfile,
    tabs,
    snapshot,
    act,
    evaluate,
  });
});

export const layer = Layer.effect(ExternalBrowserCdp, make);
