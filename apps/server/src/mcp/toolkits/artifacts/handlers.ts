import * as Effect from "effect/Effect";

import * as ArtifactService from "../../../artifacts/ArtifactService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { ArtifactToolkit } from "./tools.ts";

const handlers = {
  artifact_create: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { limits } = yield* loadCaller();
      const service = yield* ArtifactService.ArtifactService;
      return yield* service.create({
        ...input,
        threadId: scope.thread?.threadId,
        allowSourcePath: limits.runtimeMode === "full-access",
      });
    }),
  ),
  artifact_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* ArtifactService.ArtifactService;
      return yield* service.list({
        ...input,
        threadId: scope.thread?.threadId,
      });
    }),
  ),
  artifact_get: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* ArtifactService.ArtifactService;
      return yield* service.get(input);
    }),
  ),
  artifact_delete: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* ArtifactService.ArtifactService;
      return yield* service.remove(input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ArtifactToolkit.tools>;

export const layer = McpToolAccess.toLayer(ArtifactToolkit, handlers);
