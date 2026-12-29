import * as Effect from "effect/Effect";

import * as HermesImportService from "../../../hermes/HermesImportService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { HermesImportToolkit } from "./tools.ts";

const handlers = {
  hermes_discover: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* HermesImportService.HermesImportService;
      return yield* service.discover(input);
    }),
  ),
  hermes_import: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { caller, limits } = yield* loadCaller();
      const service = yield* HermesImportService.HermesImportService;
      return yield* service.importFromHermes(input, {
        fallbackProjectId: caller?.projectId,
        modelSelection: caller?.modelSelection,
        runtimeMode: limits.runtimeMode,
        interactionMode: limits.interactionMode,
      });
    }),
  ),
  hermes_agent_get: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* HermesImportService.HermesImportService;
      return yield* service.getAgent(input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HermesImportToolkit.tools>;

export const layer = McpToolAccess.toLayer(HermesImportToolkit, handlers);
