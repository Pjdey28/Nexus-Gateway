import { describe, expect, it } from "vitest";
import { logger } from "./logger.js";

describe("logger", () => {
  it("is configured with a valid Pino level", () => {
    expect(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).toContain(
      logger.level
    );
  });
});
