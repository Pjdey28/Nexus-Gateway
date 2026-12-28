import { describe, expect, it } from "vitest";
import { gatewayApiUrl } from "./dashboard.js";

describe("dashboard API URL", () => {
  it("joins the gateway base URL and API path", () => {
    expect(gatewayApiUrl("http://localhost:3000/", "/metrics")).toBe(
      "http://localhost:3000/metrics"
    );
  });
});
