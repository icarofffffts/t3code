import { expect, it } from "@effect/vitest";
import * as Tool from "effect/ai/Tool";

import { ArtifactToolkit } from "./tools.ts";

it("exports provider-compatible object schemas for all artifact tools", () => {
  for (const tool of Object.values(ArtifactToolkit.tools)) {
    const schema = Tool.getJsonSchema(tool) as {
      readonly type?: unknown;
      readonly anyOf?: unknown;
      readonly oneOf?: unknown;
    };
    expect(schema.type, `${tool.name} must export a top-level object schema`).toBe("object");
    expect(schema.anyOf, `${tool.name} must not export a root anyOf`).toBeUndefined();
    expect(schema.oneOf, `${tool.name} must not export a root oneOf`).toBeUndefined();
  }
});
