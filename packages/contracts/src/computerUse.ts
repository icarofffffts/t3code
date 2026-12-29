import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ComputerBounds = Schema.Struct({
  x: Schema.Int,
  y: Schema.Int,
  width: Schema.Int,
  height: Schema.Int,
});
export type ComputerBounds = typeof ComputerBounds.Type;

export const ComputerPoint = Schema.Struct({
  x: Schema.Int,
  y: Schema.Int,
});
export type ComputerPoint = typeof ComputerPoint.Type;

export const ComputerWindowInfo = Schema.Struct({
  hwnd: Schema.String,
  title: Schema.String,
  processName: Schema.String,
  processId: Schema.Int,
  bounds: ComputerBounds,
  isForeground: Schema.Boolean,
  isMinimized: Schema.Boolean,
  blocked: Schema.Boolean,
});
export type ComputerWindowInfo = typeof ComputerWindowInfo.Type;

export const ComputerUiElement = Schema.Struct({
  ref: Schema.String,
  name: Schema.String,
  controlType: Schema.String,
  automationId: Schema.optional(Schema.String),
  className: Schema.optional(Schema.String),
  bounds: ComputerBounds,
  center: ComputerPoint,
  enabled: Schema.Boolean,
  focusable: Schema.Boolean,
  isPassword: Schema.Boolean,
  value: Schema.optional(Schema.String),
});
export type ComputerUiElement = typeof ComputerUiElement.Type;

export const ComputerOcrLine = Schema.Struct({
  text: Schema.String,
  bounds: ComputerBounds,
});
export type ComputerOcrLine = typeof ComputerOcrLine.Type;

export const ComputerCoordinateTransform = Schema.Struct({
  originX: Schema.Int,
  originY: Schema.Int,
  scaleX: Schema.Number,
  scaleY: Schema.Number,
  captureWidth: Schema.Int,
  captureHeight: Schema.Int,
  imageWidth: Schema.Int,
  imageHeight: Schema.Int,
});
export type ComputerCoordinateTransform = typeof ComputerCoordinateTransform.Type;

export const ComputerWindowsInput = Schema.Struct({
  action: Schema.Literals(["list", "focus", "minimize", "maximize", "restore"]),
  hwnd: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  titleIncludes: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  processName: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type ComputerWindowsInput = typeof ComputerWindowsInput.Type;

export const ComputerWindowsResult = Schema.Struct({
  windows: Schema.Array(ComputerWindowInfo),
  activeWindow: Schema.optional(ComputerWindowInfo),
});
export type ComputerWindowsResult = typeof ComputerWindowsResult.Type;

export const ComputerTreeInput = Schema.Struct({
  hwnd: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))).annotate({
    description:
      "Window handle from computer_windows. Omit to inspect the active foreground window.",
  }),
  titleIncludes: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  maxDepth: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(12)),
  ).annotate({
    description: "Maximum UI Automation traversal depth (1-12). Default 6.",
  }),
  maxElements: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(250)),
  ).annotate({
    description: "Maximum interactive elements returned (1-250). Default 120.",
  }),
  interactiveOnly: Schema.optional(Schema.Boolean).annotate({
    description: "Keep only interactive or labeled controls. Default true.",
  }),
});
export type ComputerTreeInput = typeof ComputerTreeInput.Type;

export const ComputerTreeResult = Schema.Struct({
  window: ComputerWindowInfo,
  elements: Schema.Array(ComputerUiElement),
  truncated: Schema.Boolean,
});
export type ComputerTreeResult = typeof ComputerTreeResult.Type;

export const ComputerScreenshotInput = Schema.Struct({
  hwnd: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))).annotate({
    description: "Capture a specific window by hwnd instead of the full monitor.",
  }),
  region: Schema.optional(ComputerBounds).annotate({
    description: "Capture a specific virtual-screen rectangle {x, y, width, height}.",
  }),
  monitorIndex: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(16)),
  ).annotate({
    description: "0-based display monitor index. Default 0 (primary).",
  }),
  maxWidth: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 320, maximum: 3840 })),
  ).annotate({
    description: "Max PNG width in pixels for low-latency transfer. Default 1280.",
  }),
  includeOcr: Schema.optional(Schema.Boolean).annotate({
    description:
      "Run built-in Windows WinRT OCR and return text lines with bounding boxes. Default false.",
  }),
  includeImage: Schema.optional(Schema.Boolean).annotate({
    description: "Return PNG image content to the model. Default true.",
  }),
  save: Schema.optional(Schema.Boolean).annotate({
    description: "Write the captured PNG to disk and return screenshotPath.",
  }),
});
export type ComputerScreenshotInput = typeof ComputerScreenshotInput.Type;

export const ComputerScreenshotResult = Schema.Struct({
  activeWindow: Schema.optional(ComputerWindowInfo),
  transform: ComputerCoordinateTransform,
  ocrLines: Schema.optional(Schema.Array(ComputerOcrLine)),
  screenshot: Schema.Struct({
    mimeType: Schema.Literal("image/png"),
    data: Schema.optional(Schema.String),
    width: Schema.Int,
    height: Schema.Int,
  }),
});
export type ComputerScreenshotResult = typeof ComputerScreenshotResult.Type;

export const ComputerActionStep = Schema.Struct({
  action: Schema.Literals([
    "click",
    "move",
    "drag",
    "scroll",
    "type",
    "press",
    "wait",
    "focusWindow",
    "clickElement",
    "typeElement",
  ]),
  x: Schema.optional(Schema.Int),
  y: Schema.optional(Schema.Int),
  toX: Schema.optional(Schema.Int),
  toY: Schema.optional(Schema.Int),
  button: Schema.optional(Schema.Literals(["left", "right", "middle"])),
  clickCount: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))),
  deltaX: Schema.optional(Schema.Int),
  deltaY: Schema.optional(Schema.Int),
  text: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  clear: Schema.optional(Schema.Boolean),
  key: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  modifiers: Schema.optional(
    Schema.Array(Schema.Literals(["Ctrl", "Alt", "Shift", "Win"])).check(Schema.isMaxLength(4)),
  ),
  waitMs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 30_000 }))),
  hwnd: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  titleIncludes: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  ref: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))).annotate({
    description: "UIA element ref from computer_tree (e.g. uia-12).",
  }),
  name: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))).annotate({
    description: "Semantic UIA element name match when ref is not supplied.",
  }),
  automationId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  controlType: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  coordinateSpace: Schema.optional(Schema.Literals(["screen", "lastCapture"])).annotate({
    description:
      "Interpret x/y as physical screen pixels ('screen', default) or scaled image coordinates from the latest computer_screenshot ('lastCapture').",
  }),
});
export type ComputerActionStep = typeof ComputerActionStep.Type;

export const ComputerActInput = Schema.Struct({
  steps: Schema.Array(ComputerActionStep)
    .check(Schema.isMinLength(1), Schema.isMaxLength(25))
    .annotate({
      description: "Ordered desktop actions to execute in a single low-latency batch (max 25).",
    }),
  stopOnError: Schema.optional(Schema.Boolean).annotate({
    description: "Stop executing remaining steps after the first error. Default true.",
  }),
});
export type ComputerActInput = typeof ComputerActInput.Type;

export const ComputerActStepResult = Schema.Struct({
  index: Schema.Int,
  action: ComputerActionStep.fields.action,
  ok: Schema.Boolean,
  resolvedPoint: Schema.optional(ComputerPoint),
  matchedRef: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
export type ComputerActStepResult = typeof ComputerActStepResult.Type;

export const ComputerActResult = Schema.Struct({
  completedSteps: Schema.Int,
  totalSteps: Schema.Int,
  activeWindow: Schema.optional(ComputerWindowInfo),
  results: Schema.Array(ComputerActStepResult),
});
export type ComputerActResult = typeof ComputerActResult.Type;

export const ComputerSafetyInput = Schema.Struct({
  action: Schema.Literals(["status", "pause", "resume", "updatePolicy"]),
  extraBlockedProcesses: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(64))).check(Schema.isMaxLength(32)),
  ),
  extraBlockedTitlePatterns: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).check(
      Schema.isMaxLength(32),
    ),
  ),
  blockPasswordFields: Schema.optional(Schema.Boolean),
});
export type ComputerSafetyInput = typeof ComputerSafetyInput.Type;

export const ComputerSafetyStatus = Schema.Struct({
  platform: Schema.String,
  supported: Schema.Boolean,
  paused: Schema.Boolean,
  blockPasswordFields: Schema.Boolean,
  blockedProcesses: Schema.Array(Schema.String),
  blockedTitlePatterns: Schema.Array(Schema.String),
});
export type ComputerSafetyStatus = typeof ComputerSafetyStatus.Type;

export class ComputerUseUnsupportedPlatformError extends Schema.TaggedError<ComputerUseUnsupportedPlatformError>()(
  "ComputerUseUnsupportedPlatformError",
  { platform: Schema.String },
) {
  override get message(): string {
    return `Desktop Computer Use currently requires Windows; host platform is "${this.platform}".`;
  }
}

export class ComputerUsePausedError extends Schema.TaggedError<ComputerUsePausedError>()(
  "ComputerUsePausedError",
  {},
) {
  override get message(): string {
    return "Desktop Computer Use is paused by the safety kill-switch. Call computer_safety with action='resume' after confirming with the user.";
  }
}

export class ComputerUseBlockedError extends Schema.TaggedError<ComputerUseBlockedError>()(
  "ComputerUseBlockedError",
  {
    target: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Computer Use action blocked on "${this.target}": ${this.reason}`;
  }
}

export class ComputerUsePermissionError extends Schema.TaggedError<ComputerUsePermissionError>()(
  "ComputerUsePermissionError",
  { runtimeMode: Schema.String },
) {
  override get message(): string {
    return `Desktop Computer Use actions require full-access permission mode (current mode: ${this.runtimeMode}).`;
  }
}

export class ComputerUseWindowNotFoundError extends Schema.TaggedError<ComputerUseWindowNotFoundError>()(
  "ComputerUseWindowNotFoundError",
  {
    query: Schema.String,
  },
) {
  override get message(): string {
    return `No matching desktop window was found for "${this.query}". Call computer_windows with action='list' first.`;
  }
}

export class ComputerUseElementNotFoundError extends Schema.TaggedError<ComputerUseElementNotFoundError>()(
  "ComputerUseElementNotFoundError",
  {
    query: Schema.String,
  },
) {
  override get message(): string {
    return `No matching UI Automation element was found for "${this.query}". Call computer_tree to inspect live controls.`;
  }
}

export class ComputerUseDriverError extends Schema.TaggedError<ComputerUseDriverError>()(
  "ComputerUseDriverError",
  {
    operation: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Windows Computer Use ${this.operation} failed: ${this.reason}`;
  }
}

export const ComputerUseError = Schema.Union([
  ComputerUseUnsupportedPlatformError,
  ComputerUsePausedError,
  ComputerUseBlockedError,
  ComputerUsePermissionError,
  ComputerUseWindowNotFoundError,
  ComputerUseElementNotFoundError,
  ComputerUseDriverError,
]);
export type ComputerUseError = typeof ComputerUseError.Type;
