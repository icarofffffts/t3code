import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  PreviewAutomationBatchStep,
  PreviewAutomationBatchStepResult,
  PreviewAutomationSnapshot,
  PreviewAutomationSnapshotMetadata,
} from "./previewAutomation.ts";

export const ExternalBrowserKind = Schema.Literals([
  "chrome",
  "edge",
  "brave",
  "vivaldi",
  "opera",
  "chromium",
  "helium",
  "custom",
]);
export type ExternalBrowserKind = typeof ExternalBrowserKind.Type;

export const ExternalBrowserDiscoverySource = Schema.Literals([
  "devtools-active-port",
  "cdp-port",
  "managed-profile",
]);
export type ExternalBrowserDiscoverySource = typeof ExternalBrowserDiscoverySource.Type;

const LoopbackEndpoint = TrimmedNonEmptyString.check(Schema.isMaxLength(2048)).annotate({
  description:
    "Loopback CDP HTTP or WebSocket URL, such as http://127.0.0.1:9222 or ws://127.0.0.1:9222/devtools/browser/...",
});

const ProfileName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(48),
  Schema.isPattern(/^[a-zA-Z0-9._-]+$/),
).annotate({
  description: "Persistent logged-in profile name (letters, digits, ., _, -). Default: default.",
});

export const ExternalBrowserInstance = Schema.Struct({
  kind: ExternalBrowserKind,
  name: Schema.String,
  endpoint: Schema.String,
  wsEndpoint: Schema.optional(Schema.String),
  browserVersion: Schema.optional(Schema.String),
  userAgent: Schema.optional(Schema.String),
  protocolVersion: Schema.optional(Schema.String),
  source: ExternalBrowserDiscoverySource,
  profileName: Schema.optional(Schema.String),
  tabCount: Schema.optional(Schema.Int),
});
export type ExternalBrowserInstance = typeof ExternalBrowserInstance.Type;

export const ExternalBrowserInstalled = Schema.Struct({
  kind: ExternalBrowserKind,
  name: Schema.String,
  executablePath: Schema.String,
  userDataDir: Schema.optional(Schema.String),
  cdpActive: Schema.Boolean,
});
export type ExternalBrowserInstalled = typeof ExternalBrowserInstalled.Type;

export const ExternalBrowserManagedProfile = Schema.Struct({
  name: Schema.String,
  profileDir: Schema.String,
  running: Schema.Boolean,
  endpoint: Schema.optional(Schema.String),
});
export type ExternalBrowserManagedProfile = typeof ExternalBrowserManagedProfile.Type;

export const ExternalBrowserDiscoverInput = Schema.Struct({
  ports: Schema.optional(
    Schema.Array(Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThan(65_536))).check(
      Schema.isMaxLength(12),
    ),
  ).annotate({
    description: "Optional extra localhost CDP ports to probe beyond defaults (9222-9225, 9229).",
  }),
});
export type ExternalBrowserDiscoverInput = typeof ExternalBrowserDiscoverInput.Type;

export const ExternalBrowserDiscoverResult = Schema.Struct({
  running: Schema.Array(ExternalBrowserInstance),
  installed: Schema.Array(ExternalBrowserInstalled),
  managedProfiles: Schema.Array(ExternalBrowserManagedProfile),
  launchHint: Schema.String,
});
export type ExternalBrowserDiscoverResult = typeof ExternalBrowserDiscoverResult.Type;

export const ExternalBrowserLaunchInput = Schema.Struct({
  browser: Schema.optional(ExternalBrowserKind).annotate({
    description: "Installed Chromium browser to launch. Omit to pick the first installed browser.",
  }),
  profileName: Schema.optional(ProfileName),
  url: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))).annotate({
    description: "Optional initial URL to open in the launched browser window.",
  }),
  executablePath: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))).annotate({
    description: "Optional explicit Chromium browser executable path.",
  }),
});
export type ExternalBrowserLaunchInput = typeof ExternalBrowserLaunchInput.Type;

export const ExternalBrowserLaunchResult = Schema.Struct({
  endpoint: Schema.String,
  wsEndpoint: Schema.String,
  browserKind: ExternalBrowserKind,
  profileName: Schema.String,
  profileDir: Schema.String,
  alreadyRunning: Schema.Boolean,
  pid: Schema.optional(Schema.Int),
});
export type ExternalBrowserLaunchResult = typeof ExternalBrowserLaunchResult.Type;

export const ExternalBrowserTab = Schema.Struct({
  targetId: Schema.String,
  title: Schema.String,
  url: Schema.String,
  endpoint: Schema.String,
  browserKind: Schema.optional(ExternalBrowserKind),
  active: Schema.optional(Schema.Boolean),
});
export type ExternalBrowserTab = typeof ExternalBrowserTab.Type;

export const ExternalBrowserTabsInput = Schema.Struct({
  action: Schema.Literals(["list", "open", "activate", "close"]),
  endpoint: Schema.optional(LoopbackEndpoint),
  targetId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  url: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
});
export type ExternalBrowserTabsInput = typeof ExternalBrowserTabsInput.Type;

export const ExternalBrowserTabsResult = Schema.Struct({
  endpoint: Schema.String,
  tabs: Schema.Array(ExternalBrowserTab),
  tab: Schema.optional(ExternalBrowserTab),
  closedTargetId: Schema.optional(Schema.String),
});
export type ExternalBrowserTabsResult = typeof ExternalBrowserTabsResult.Type;

const ExternalBrowserTabTargetFields = {
  endpoint: Schema.optional(LoopbackEndpoint),
  targetId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))).annotate({
    description: "Tab targetId from browser_external_tabs. Omit to use urlIncludes or active tab.",
  }),
  urlIncludes: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(512))).annotate({
    description: "Pick the first open tab whose URL contains this substring.",
  }),
};

export const ExternalBrowserSnapshotInput = Schema.Struct({
  ...ExternalBrowserTabTargetFields,
  includeImage: Schema.optional(Schema.Boolean).annotate({
    description: "Default false. Set true to include a PNG screenshot in the response.",
  }),
  save: Schema.optional(Schema.Boolean).annotate({
    description: "Write the full-resolution PNG to disk and return screenshotPath.",
  }),
});
export type ExternalBrowserSnapshotInput = typeof ExternalBrowserSnapshotInput.Type;

export const ExternalBrowserSnapshotResult = Schema.Union([
  Schema.Struct({
    ...PreviewAutomationSnapshot.fields,
    endpoint: Schema.String,
    targetId: Schema.String,
  }),
  Schema.Struct({
    ...PreviewAutomationSnapshotMetadata.fields,
    endpoint: Schema.String,
    targetId: Schema.String,
  }),
]);
export type ExternalBrowserSnapshotResult = typeof ExternalBrowserSnapshotResult.Type;

export const ExternalBrowserActInput = Schema.Struct({
  ...ExternalBrowserTabTargetFields,
  steps: Schema.Array(PreviewAutomationBatchStep)
    .check(Schema.isMinLength(1), Schema.isMaxLength(20))
    .annotate({
      description:
        "Ordered browser actions to execute in a single round-trip on the logged-in tab.",
    }),
  stopOnError: Schema.optional(Schema.Boolean).annotate({
    description: "Stop executing remaining steps after the first error. Default true.",
  }),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(120_000)),
  ).annotate({
    description: "Total deadline in milliseconds for the whole batch. Default 30000.",
  }),
});
export type ExternalBrowserActInput = typeof ExternalBrowserActInput.Type;

export const ExternalBrowserActResult = Schema.Struct({
  endpoint: Schema.String,
  targetId: Schema.String,
  url: Schema.String,
  title: Schema.String,
  completedSteps: Schema.Int,
  totalSteps: Schema.Int,
  results: Schema.Array(PreviewAutomationBatchStepResult),
});
export type ExternalBrowserActResult = typeof ExternalBrowserActResult.Type;

export const ExternalBrowserEvaluateInput = Schema.Struct({
  ...ExternalBrowserTabTargetFields,
  expression: TrimmedNonEmptyString.check(Schema.isMaxLength(64_000)),
  awaitPromise: Schema.optional(Schema.Boolean).annotate({ description: "Default true." }),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(60_000)),
  ),
});
export type ExternalBrowserEvaluateInput = typeof ExternalBrowserEvaluateInput.Type;

export const ExternalBrowserEvaluateResult = Schema.Struct({
  endpoint: Schema.String,
  targetId: Schema.String,
  value: Schema.Unknown,
});
export type ExternalBrowserEvaluateResult = typeof ExternalBrowserEvaluateResult.Type;

export class ExternalBrowserEndpointDeniedError extends Schema.TaggedError<ExternalBrowserEndpointDeniedError>()(
  "ExternalBrowserEndpointDeniedError",
  {
    endpoint: Schema.String,
  },
) {
  override get message(): string {
    return `External CDP endpoints must target localhost/loopback only; rejected "${this.endpoint}".`;
  }
}

export class ExternalBrowserNotFoundError extends Schema.TaggedError<ExternalBrowserNotFoundError>()(
  "ExternalBrowserNotFoundError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export class ExternalBrowserTabNotFoundError extends Schema.TaggedError<ExternalBrowserTabNotFoundError>()(
  "ExternalBrowserTabNotFoundError",
  {
    endpoint: Schema.String,
    targetId: Schema.optional(Schema.String),
    urlIncludes: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    if (this.targetId) {
      return `No open tab with targetId "${this.targetId}" was found at ${this.endpoint}. Call browser_external_tabs to list live tabs.`;
    }
    if (this.urlIncludes) {
      return `No open tab matching URL "${this.urlIncludes}" was found at ${this.endpoint}.`;
    }
    return `No open page tabs were found at ${this.endpoint}.`;
  }
}

export class ExternalBrowserConnectionError extends Schema.TaggedError<ExternalBrowserConnectionError>()(
  "ExternalBrowserConnectionError",
  {
    endpoint: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not connect to external browser CDP endpoint ${this.endpoint}. Ensure the browser is running with remote debugging enabled or call browser_external_launch.`;
  }
}

export class ExternalBrowserLaunchError extends Schema.TaggedError<ExternalBrowserLaunchError>()(
  "ExternalBrowserLaunchError",
  {
    browserKind: ExternalBrowserKind,
    stage: Schema.Literals(["executable", "spawn", "ready"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.stage) {
      case "executable":
        return `No installed ${this.browserKind} executable was found on this machine.`;
      case "spawn":
        return `Failed to launch ${this.browserKind} with remote debugging enabled.`;
      case "ready":
        return `Launched ${this.browserKind}, but its CDP debugging endpoint did not become ready in time.`;
    }
  }
}

export class ExternalBrowserOperationError extends Schema.TaggedError<ExternalBrowserOperationError>()(
  "ExternalBrowserOperationError",
  {
    operation: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `External browser ${this.operation} failed: ${this.reason}`;
  }
}

export const ExternalBrowserError = Schema.Union([
  ExternalBrowserEndpointDeniedError,
  ExternalBrowserNotFoundError,
  ExternalBrowserTabNotFoundError,
  ExternalBrowserConnectionError,
  ExternalBrowserLaunchError,
  ExternalBrowserOperationError,
]);
export type ExternalBrowserError = typeof ExternalBrowserError.Type;
