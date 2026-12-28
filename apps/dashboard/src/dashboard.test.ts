import { afterEach, describe, expect, it, vi } from "vitest";
import { gatewayApiUrl } from "./dashboard.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("dashboard API URL", () => {
  it("joins the gateway base URL and API path", () => {
    expect(gatewayApiUrl("http://localhost:3000/", "/metrics")).toBe(
      "http://localhost:3000/metrics",
    );
  });

  it("uses the configured API origin when provided", () => {
    vi.stubEnv("VITE_API_URL", "https://gateway.example.com/");
    expect(gatewayApiUrl("/api", "/admin/status")).toBe("https://gateway.example.com/admin/status");
  });
});
