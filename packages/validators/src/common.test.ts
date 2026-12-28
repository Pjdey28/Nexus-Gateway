import { describe, expect, it } from "vitest";
import {
  healthQuerySchema,
  paginationSchema,
  positiveIntegerSchema,
  uuidSchema
} from "./common.js";

describe("common validators", () => {
  it("validates UUIDs", () => {
    expect(uuidSchema.safeParse("550e8400-e29b-41d4-a716-446655440000").success).toBe(true);
    expect(uuidSchema.safeParse("not-a-uuid").success).toBe(false);
  });

  it("enforces positive integers", () => {
    expect(positiveIntegerSchema.parse("5")).toBe(5);
    expect(positiveIntegerSchema.safeParse(0).success).toBe(false);
  });

  it("applies pagination boundaries and defaults", () => {
    expect(paginationSchema.parse({})).toEqual({ page: 1, limit: 20 });
    expect(paginationSchema.safeParse({ limit: 101 }).success).toBe(false);
  });

  it("validates health query values", () => {
    expect(healthQuerySchema.parse({ verbose: "true" }).verbose).toBe(true);
    expect(healthQuerySchema.safeParse({ verbose: "abc" }).success).toBe(false);
  });
});
