import { describe, expect, it } from "vitest";
import {
  ResponseTransformSchema,
  transformJsonResponse
} from "./response-transform.js";

describe("JSON response transformations", () => {
  it("removes and renames selected top-level fields", () => {
    const config = ResponseTransformSchema.parse({
      removeFields: ["internal"],
      renameFields: { display_name: "name" }
    });
    expect(transformJsonResponse(
      JSON.stringify({ display_name: "Nexus", internal: true, id: "1" }),
      config
    )).toBe(JSON.stringify({ id: "1", name: "Nexus" }));
  });

  it("applies field rules to objects in arrays and rejects unsafe keys", () => {
    const config = ResponseTransformSchema.parse({
      removeFields: ["internal"],
      renameFields: {}
    });
    expect(transformJsonResponse(
      JSON.stringify([{ id: "1", internal: true }, null]),
      config
    )).toBe(JSON.stringify([{ id: "1" }, null]));
    expect(() => ResponseTransformSchema.parse({
      renameFields: { source: "__proto__" }
    })).toThrow();
  });
});
