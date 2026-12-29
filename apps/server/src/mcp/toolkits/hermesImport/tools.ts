import {
  HermesAgentGetInput,
  HermesAgentGetResult,
  HermesDiscoverInput,
  HermesDiscoverResult,
  HermesImportError,
  HermesImportInput,
  HermesImportResult,
} from "@t3tools/contracts/hermesImport";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as HermesImportService from "../../../hermes/HermesImportService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  HermesImportService.HermesImportService,
];

const HermesToolFailure = Schema.Union([HermesImportError, OrchestratorMcpFailure]);

const HermesDiscoverTool = Tool.make("hermes_discover", {
  description:
    "Discover local Nous Hermes Desktop/CLI installations (%LOCALAPPDATA%\\hermes, ~/.hermes), projects from projects.db, agent profiles (SOUL.md, memories, skills), and importable conversations with parent->child subagent trees.",
  parameters: HermesDiscoverInput,
  success: HermesDiscoverResult,
  failure: HermesToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Discover Nous Hermes agents and conversations")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const HermesImportTool = Tool.make("hermes_import", {
  description:
    "Idempotently import Nous Hermes projects (projects.db), agent chains (profiles, SOUL.md, memories, skills -> .agents/skills/ & HERMES_AGENTS.md), and conversations with parent->child subagent chains into native T3 Code threads. Supports dryRun=true.",
  parameters: HermesImportInput,
  success: HermesImportResult,
  failure: HermesToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Import Nous Hermes projects, agents, and conversations")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const HermesAgentGetTool = Tool.make("hermes_agent_get", {
  description:
    "Load a specific Nous Hermes agent profile (SOUL.md, MEMORY.md, USER.md, skills, assigned projects) and return a ready-to-use delegationBrief for spawning that agent via delegate_task or invoke_subagent.",
  parameters: HermesAgentGetInput,
  success: HermesAgentGetResult,
  failure: HermesToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Read Nous Hermes agent profile")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const HermesImportToolkit = Toolkit.make(
  HermesDiscoverTool,
  HermesImportTool,
  HermesAgentGetTool,
);
