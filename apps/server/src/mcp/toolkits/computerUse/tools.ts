import {
  ComputerActInput,
  ComputerActResult,
  ComputerSafetyInput,
  ComputerSafetyStatus,
  ComputerScreenshotInput,
  ComputerScreenshotResult,
  ComputerTreeInput,
  ComputerTreeResult,
  ComputerUseError,
  ComputerWindowsInput,
  ComputerWindowsResult,
} from "@t3tools/contracts/computerUse";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ComputerUseService from "../../../computer/ComputerUseService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ComputerUseService.ComputerUseService,
];

const ComputerToolFailure = Schema.Union([ComputerUseError, OrchestratorMcpFailure]);

const ComputerWindowsTool = Tool.make("computer_windows", {
  description:
    "List visible desktop windows or focus/minimize/maximize/restore a target window by hwnd, titleIncludes, or processName. Blocks sensitive windows (password managers, UAC).",
  parameters: ComputerWindowsInput,
  success: ComputerWindowsResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Manage desktop windows")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerTreeTool = Tool.make("computer_tree", {
  description:
    "Inspect the Windows UI Automation accessibility tree of the foreground or target window. Returns clickable semantic refs (uia-1, uia-2, ...), automationIds, bounds, and centers, with password values redacted.",
  parameters: ComputerTreeInput,
  success: ComputerTreeResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Inspect desktop UI tree")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ComputerScreenshotTool = Tool.make("computer_screenshot", {
  description:
    "Capture a DPI-aware PNG screenshot of a Windows monitor, window (hwnd), or region, with exact coordinate transform metadata and optional built-in WinRT OCR lines (`includeOcr=true`).",
  parameters: ComputerScreenshotInput,
  success: ComputerScreenshotResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Capture desktop screenshot")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerActTool = Tool.make("computer_act", {
  description:
    "Execute 1 to 25 ordered Windows desktop actions (click, move, drag, scroll, type, press, wait, focusWindow, clickElement, typeElement) in a single low-latency batch via native Win32 SendInput. Requires full-access mode and respects the sensitive-window safety guard.",
  parameters: ComputerActInput,
  success: ComputerActResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Act on Windows desktop")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerSafetyTool = Tool.make("computer_safety", {
  description:
    "Inspect or control the Computer Use safety policy and kill-switch: action='status', 'pause', 'resume', or 'updatePolicy' (add extra blocked processes/titles or toggle password-field protection).",
  parameters: ComputerSafetyInput,
  success: ComputerSafetyStatus,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Manage Computer Use safety")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ComputerUseToolkit = Toolkit.make(
  ComputerWindowsTool,
  ComputerTreeTool,
  ComputerScreenshotTool,
  ComputerActTool,
  ComputerSafetyTool,
);

export const ComputerUseStandardToolkit = Toolkit.make(
  ComputerWindowsTool,
  ComputerTreeTool,
  ComputerActTool,
  ComputerSafetyTool,
);

export const ComputerUseScreenshotToolkit = Toolkit.make(ComputerScreenshotTool);
