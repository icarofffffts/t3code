import {
  ArtifactCreateInput,
  ArtifactDeleteInput,
  ArtifactDeleteResult,
  ArtifactError,
  ArtifactGetInput,
  ArtifactGetResult,
  ArtifactListInput,
  ArtifactListResult,
  ArtifactRecord,
} from "@t3tools/contracts/artifacts";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ArtifactService from "../../../artifacts/ArtifactService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ArtifactService.ArtifactService,
];

const ArtifactToolFailure = Schema.Union([ArtifactError, OrchestratorMcpFailure]);

const ArtifactCreateTool = Tool.make("artifact_create", {
  description:
    "Create or update a versioned local artifact (html, react, svg, mermaid, markdown, code, json, file) for any AI provider, generate a direct live viewer/raw/embed URL, optionally publish to the configured site webhook, and return a ready-to-share markdownLink.",
  parameters: ArtifactCreateInput,
  success: ArtifactRecord,
  failure: ArtifactToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Create or publish artifact")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ArtifactListTool = Tool.make("artifact_list", {
  description:
    "List local artifacts (optionally filtered by current thread or kind) along with their latest version numbers and live viewer/site links.",
  parameters: ArtifactListInput,
  success: ArtifactListResult,
  failure: ArtifactToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "List artifacts")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ArtifactGetTool = Tool.make("artifact_get", {
  description:
    "Get an artifact's metadata, direct viewer/raw/embed/external links, and optionally its text content (`includeContent=true`).",
  parameters: ArtifactGetInput,
  success: ArtifactGetResult,
  failure: ArtifactToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Read artifact")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ArtifactDeleteTool = Tool.make("artifact_delete", {
  description: "Delete a local artifact and all of its stored versions by artifactId.",
  parameters: ArtifactDeleteInput,
  success: ArtifactDeleteResult,
  failure: ArtifactToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Delete artifact")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ArtifactToolkit = Toolkit.make(
  ArtifactCreateTool,
  ArtifactListTool,
  ArtifactGetTool,
  ArtifactDeleteTool,
);
