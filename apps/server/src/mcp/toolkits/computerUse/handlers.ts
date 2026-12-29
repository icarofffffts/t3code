import { ComputerUsePermissionError } from "@t3tools/contracts/computerUse";
import * as Effect from "effect/Effect";

import * as ComputerUseService from "../../../computer/ComputerUseService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import {
  ComputerUseScreenshotToolkit,
  ComputerUseStandardToolkit,
  type ComputerUseToolkit,
} from "./tools.ts";

const requireFullAccessDesktopControl = Effect.gen(function* () {
  const { limits } = yield* loadCaller();
  if (limits.runtimeMode !== "full-access") {
    return yield* new ComputerUsePermissionError({ runtimeMode: limits.runtimeMode });
  }
});

const handlers = {
  computer_windows: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      if (input.action !== "list") {
        yield* requireFullAccessDesktopControl;
      }
      const service = yield* ComputerUseService.ComputerUseService;
      return yield* service.windows(input);
    }),
  ),
  computer_tree: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* ComputerUseService.ComputerUseService;
      return yield* service.tree(input ?? {});
    }),
  ),
  computer_screenshot: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* ComputerUseService.ComputerUseService;
      return yield* service.screenshot(input ?? {});
    }),
  ),
  computer_act: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      yield* requireFullAccessDesktopControl;
      const service = yield* ComputerUseService.ComputerUseService;
      return yield* service.act(input);
    }),
  ),
  computer_safety: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const service = yield* ComputerUseService.ComputerUseService;
      return yield* service.safety(input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ComputerUseToolkit.tools>;

const { computer_screenshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(ComputerUseStandardToolkit, standardHandlers);

export const layerScreenshot = McpToolAccess.toLayer(ComputerUseScreenshotToolkit, {
  computer_screenshot,
});
