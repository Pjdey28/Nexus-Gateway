import { describe, expect, it } from "vitest";
import { isValidRoutePath, routePathMatches, selectMatchingRoute } from "./route-match.js";

describe("route matching", () => {
  it("validates exact and trailing wildcard route paths", () => {
    expect(isValidRoutePath("/catalog")).toBe(true);
    expect(isValidRoutePath("/v1/users/*")).toBe(true);
    expect(isValidRoutePath("/*")).toBe(true);
    expect(isValidRoutePath("/v1/**/users")).toBe(false);
    expect(isValidRoutePath("v1/users")).toBe(false);
  });

  it("prefers exact matches over longest wildcard prefixes", () => {
    const routes = [
      { publicPath: "/*" },
      { publicPath: "/v1/*" },
      { publicPath: "/v1/users/*" },
      { publicPath: "/v1/users/me" }
    ];
    expect(selectMatchingRoute(routes, "/v1/users/me")?.publicPath).toBe("/v1/users/me");
    expect(selectMatchingRoute(routes, "/v1/users/42")?.publicPath).toBe("/v1/users/*");
    expect(selectMatchingRoute(routes, "/v1/users")?.publicPath).toBe("/v1/users/*");
    expect(selectMatchingRoute(routes, "/v1/orders")?.publicPath).toBe("/v1/*");
    expect(selectMatchingRoute(routes, "/health")?.publicPath).toBe("/*");
    expect(routePathMatches("/v1/users/*", "/v1/users-extra")).toBe(false);
  });
});
