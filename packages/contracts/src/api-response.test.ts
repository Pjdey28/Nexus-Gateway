import { describe, expect, it } from "vitest";
import type { ApiSuccess, HealthResponse } from "./api-response.js";

describe("API contracts", () => {
  it("defines a typed success response", () => {
    const response: ApiSuccess<{ id: string }> = {
      success: true,
      data: { id: "123" }
    };
    expect(response.data.id).toBe("123");
  });

  it("defines the health response shape", () => {
    const response: HealthResponse = {
      success: true,
      data: {
        status: "healthy",
        service: "nexus-gateway",
        uptime: 1,
        timestamp: new Date().toISOString()
      }
    };
    expect(response.success).toBe(true);
  });
});
