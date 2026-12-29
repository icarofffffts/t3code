import * as Effect from "effect/Effect";

import * as ExternalBrowserCdp from "../../../preview/ExternalBrowserCdp.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  ExternalBrowserSnapshotToolkit,
  ExternalBrowserStandardToolkit,
  type ExternalBrowserToolkit,
} from "./tools.ts";

const requirePreviewCapability = McpInvocationContext.requireThreadMcpCapability("preview");

const handlers = {
  browser_external_discover: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      yield* requirePreviewCapability;
      const service = yield* ExternalBrowserCdp.ExternalBrowserCdp;
      return yield* service.discover(input ?? {});
    }),
  ),
  browser_external_launch: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      yield* requirePreviewCapability;
      const service = yield* ExternalBrowserCdp.ExternalBrowserCdp;
      return yield* service.launchProfile(input ?? {});
    }),
  ),
  browser_external_tabs: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      yield* requirePreviewCapability;
      const service = yield* ExternalBrowserCdp.ExternalBrowserCdp;
      return yield* service.tabs(input);
    }),
  ),
  browser_external_snapshot: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      yield* requirePreviewCapability;
      const service = yield* ExternalBrowserCdp.ExternalBrowserCdp;
      return yield* service.snapshot(input ?? {});
    }),
  ),
  browser_external_act: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      yield* requirePreviewCapability;
      const service = yield* ExternalBrowserCdp.ExternalBrowserCdp;
      return yield* service.act(input);
    }),
  ),
  browser_external_evaluate: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      yield* requirePreviewCapability;
      const service = yield* ExternalBrowserCdp.ExternalBrowserCdp;
      return yield* service.evaluate(input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ExternalBrowserToolkit.tools>;

const { browser_external_snapshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(
  ExternalBrowserStandardToolkit,
  standardHandlers,
);

export const layerSnapshot = McpToolAccess.toLayer(ExternalBrowserSnapshotToolkit, {
  browser_external_snapshot,
});
