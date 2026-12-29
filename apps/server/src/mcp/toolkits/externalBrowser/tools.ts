import {
  ExternalBrowserActInput,
  ExternalBrowserActResult,
  ExternalBrowserDiscoverInput,
  ExternalBrowserDiscoverResult,
  ExternalBrowserError,
  ExternalBrowserEvaluateInput,
  ExternalBrowserEvaluateResult,
  ExternalBrowserLaunchInput,
  ExternalBrowserLaunchResult,
  ExternalBrowserSnapshotInput,
  ExternalBrowserSnapshotResult,
  ExternalBrowserTabsInput,
  ExternalBrowserTabsResult,
} from "@t3tools/contracts/externalBrowser";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { PreviewAutomationError } from "@t3tools/contracts/previewAutomation";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ExternalBrowserCdp from "../../../preview/ExternalBrowserCdp.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ExternalBrowserCdp.ExternalBrowserCdp,
];

const ExternalBrowserToolFailure = Schema.Union([
  ExternalBrowserError,
  PreviewAutomationError,
  OrchestratorMcpFailure,
]);

const externalBrowserTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Destructive, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const safeExternalBrowserTool = <T extends Tool.Any>(tool: T): T =>
  tool
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const BrowserExternalDiscoverTool = safeExternalBrowserTool(
  Tool.make("browser_external_discover", {
    description:
      "Discover running logged-in Chromium browsers (Chrome, Edge, Brave, Vivaldi, Opera) with CDP remote debugging active, installed browser binaries, and persistent managed login profiles.",
    parameters: ExternalBrowserDiscoverInput,
    success: ExternalBrowserDiscoverResult,
    failure: ExternalBrowserToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Discover logged-in browsers")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Idempotent, true),
);

const BrowserExternalLaunchTool = safeExternalBrowserTool(
  Tool.make("browser_external_launch", {
    description:
      "Launch a real visible Chrome/Edge/Brave window with a persistent logged-in profile and CDP enabled. Logins, cookies, and sessions persist across restarts without cookie-encryption blocks.",
    parameters: ExternalBrowserLaunchInput,
    success: ExternalBrowserLaunchResult,
    failure: ExternalBrowserToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Launch logged-in browser")
    .annotate(Tool.Idempotent, true),
);

const BrowserExternalTabsTool = externalBrowserTool(
  Tool.make("browser_external_tabs", {
    description:
      "Manage tabs in a connected logged-in browser: action='list' shows open tabs, 'open' opens a new authenticated tab, 'activate' focuses a tab, and 'close' closes only that tab.",
    parameters: ExternalBrowserTabsInput,
    success: ExternalBrowserTabsResult,
    failure: ExternalBrowserToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Manage logged-in browser tabs"),
);

export const BrowserExternalSnapshotTool = safeExternalBrowserTool(
  Tool.make("browser_external_snapshot", {
    description:
      "Inspect a tab in a connected logged-in browser. Returns accessibilityTree (with aria-ref locators), visibleText, URL, title, and optional PNG screenshot (`includeImage=true` or `save=true`).",
    parameters: ExternalBrowserSnapshotInput,
    success: ExternalBrowserSnapshotResult,
    failure: ExternalBrowserToolFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Inspect logged-in browser tab")
    .annotate(Tool.Readonly, true),
);

const BrowserExternalActTool = externalBrowserTool(
  Tool.make("browser_external_act", {
    description:
      "Run one or more ordered actions (click, type, hover, select, drag, upload, press, scroll, waitFor, navigate) on a connected logged-in browser tab in a single round-trip. Supports `fallbacks` locators per step.",
    parameters: ExternalBrowserActInput,
    success: ExternalBrowserActResult,
    failure: ExternalBrowserToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Act in logged-in browser tab"),
);

const BrowserExternalEvaluateTool = externalBrowserTool(
  Tool.make("browser_external_evaluate", {
    description:
      "Evaluate JavaScript in a connected logged-in browser tab. Returns `{endpoint, targetId, value}` (up to 64 KB).",
    parameters: ExternalBrowserEvaluateInput,
    success: ExternalBrowserEvaluateResult,
    failure: ExternalBrowserToolFailure,
    dependencies,
  }).annotate(Tool.Title, "Evaluate JS in logged-in browser tab"),
);

export const ExternalBrowserToolkit = Toolkit.make(
  BrowserExternalDiscoverTool,
  BrowserExternalLaunchTool,
  BrowserExternalTabsTool,
  BrowserExternalSnapshotTool,
  BrowserExternalActTool,
  BrowserExternalEvaluateTool,
);

export const ExternalBrowserStandardToolkit = Toolkit.make(
  BrowserExternalDiscoverTool,
  BrowserExternalLaunchTool,
  BrowserExternalTabsTool,
  BrowserExternalActTool,
  BrowserExternalEvaluateTool,
);

export const ExternalBrowserSnapshotToolkit = Toolkit.make(BrowserExternalSnapshotTool);
