import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Tool from "effect/ai/Tool";

import { HermesImportToolkit } from "./tools.ts";

describe("HermesImportToolkit", () => {
  it("registers hermes_discover, hermes_import, and hermes_agent_get with provider-compatible object schemas and annotations", () => {
    const names = Object.keys(HermesImportToolkit.tools).sort();
    expect(names).toEqual(["hermes_agent_get", "hermes_discover", "hermes_import"]);

    for (const tool of Object.values(HermesImportToolkit.tools)) {
      const schema = Tool.getJsonSchema(tool) as {
        readonly type?: unknown;
        readonly anyOf?: unknown;
        readonly oneOf?: unknown;
      };
      expect(schema.type, `${tool.name} must export a top-level object schema`).toBe("object");
      expect(schema.anyOf, `${tool.name} must not export a root anyOf`).toBeUndefined();
      expect(schema.oneOf, `${tool.name} must not export a root oneOf`).toBeUndefined();
    }

    expect(Context.get(HermesImportToolkit.tools.hermes_discover.annotations, Tool.Readonly)).toBe(
      true,
    );
    expect(Context.get(HermesImportToolkit.tools.hermes_agent_get.annotations, Tool.Readonly)).toBe(
      true,
    );
    expect(Context.get(HermesImportToolkit.tools.hermes_import.annotations, Tool.Readonly)).toBe(
      false,
    );
    expect(Context.get(HermesImportToolkit.tools.hermes_import.annotations, Tool.Idempotent)).toBe(
      true,
    );
  });
});
