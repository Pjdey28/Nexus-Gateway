import { describe, expect, it } from "vitest";
import { parseEnvironment } from "./env.js";

describe("parseEnvironment", () => {
  it("uses safe development defaults", () => {
    const env = parseEnvironment({});
    expect(env.NODE_ENV).toBe("development");
    expect(env.HOST).toBe("0.0.0.0");
    expect(env.PORT).toBe(3000);
    expect(env.REDIS_HOST).toBe("127.0.0.1");
  });

  it("rejects invalid ports and log levels", () => {
    expect(() => parseEnvironment({ PORT: "70000" })).toThrow(
      "Invalid environment configuration"
    );
    expect(() => parseEnvironment({ LOG_LEVEL: "verbose" })).toThrow(
      "Invalid environment configuration"
    );
  });

  it("requires DATABASE_URL in production", () => {
    expect(() =>
      parseEnvironment({ NODE_ENV: "production", DATABASE_URL: undefined })
    ).toThrow("DATABASE_URL is required in production");
  });

  it("allows the production worker to run without gateway-only secrets", () => {
    const config = parseEnvironment({
      NODE_ENV: "production",
      SERVICE_ROLE: "worker",
      DATABASE_URL: "postgresql://user:test-only@db.example.com/nexus",
      RABBITMQ_PASSWORD: "test-only"
    });

    expect(config.SERVICE_ROLE).toBe("worker");
  });

  it("parses Redis TLS as a boolean", () => {
    expect(parseEnvironment({ REDIS_TLS: "true" }).REDIS_TLS).toBe(true);
  });

  it("accepts an OTLP endpoint and service name", () => {
    const config = parseEnvironment({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
      OTEL_SERVICE_NAME: "nexus-gateway-test"
    });
    expect(config.OTEL_EXPORTER_OTLP_ENDPOINT).toBe("http://localhost:4318");
    expect(config.OTEL_SERVICE_NAME).toBe("nexus-gateway-test");
  });

  it("only accepts explicit HTTP(S) CORS origins", () => {
    expect(parseEnvironment({
      CORS_ORIGINS: "https://console.example.com,http://localhost:5173"
    }).CORS_ORIGINS).toEqual([
      "https://console.example.com",
      "http://localhost:5173"
    ]);
    expect(() => parseEnvironment({
      CORS_ORIGINS: "https://console.example.com/admin"
    })).toThrow("CORS_ORIGINS must contain comma-separated HTTP(S) origins without paths");
  });

  it("requires complete JWT verification settings", () => {
    expect(() => parseEnvironment({
      JWT_JWKS_URL: "https://issuer.example/.well-known/jwks.json"
    })).toThrow("must be configured together");
    const config = parseEnvironment({
      JWT_JWKS_URL: "https://issuer.example/.well-known/jwks.json",
      JWT_ISSUER: "https://issuer.example",
      JWT_AUDIENCE: "nexus-gateway"
    });
    expect(config.JWT_TENANT_CLAIM).toBe("tenant_id");
  });

  it("accepts OIDC discovery settings and rejects conflicting JWT configuration", () => {
    const config = parseEnvironment({
      OIDC_DISCOVERY_URL: "https://issuer.example/.well-known/openid-configuration",
      OIDC_AUDIENCE: "nexus-gateway"
    });
    expect(config.OIDC_AUDIENCE).toBe("nexus-gateway");
    expect(() => parseEnvironment({
      OIDC_DISCOVERY_URL: "https://issuer.example/.well-known/openid-configuration"
    })).toThrow("must be configured together");
    expect(() => parseEnvironment({
      OIDC_DISCOVERY_URL: "https://issuer.example/.well-known/openid-configuration",
      OIDC_AUDIENCE: "nexus-gateway",
      JWT_JWKS_URL: "https://issuer.example/keys",
      JWT_ISSUER: "https://issuer.example",
      JWT_AUDIENCE: "nexus-gateway"
    })).toThrow("Configure either OIDC discovery or explicit JWT JWKS settings");
    expect(() => parseEnvironment({
      NODE_ENV: "production",
      SERVICE_ROLE: "worker",
      DATABASE_URL: "postgresql://user:test-only@db.example.com/nexus",
      RABBITMQ_PASSWORD: "test-only",
      OIDC_DISCOVERY_URL: "http://issuer.example/.well-known/openid-configuration",
      OIDC_AUDIENCE: "nexus-gateway"
    })).toThrow("OIDC_DISCOVERY_URL must use HTTPS in production");
  });

  it("parses uniquely identified administrator credentials and roles", () => {
    const config = parseEnvironment({
      ADMIN_CREDENTIALS: JSON.stringify([
        { id: "readonly", key: "viewer-test-key-long-enough", role: "viewer" },
        { id: "operator", key: "operator-test-key-long-enough", role: "operator" }
      ])
    });
    expect(config.ADMIN_CREDENTIALS.map(({ id, role }) => [id, role])).toEqual([
      ["readonly", "viewer"],
      ["operator", "operator"]
    ]);
    expect(() => parseEnvironment({
      ADMIN_CREDENTIALS: JSON.stringify([
        { id: "same", key: "viewer-test-key-long-enough", role: "viewer" },
        { id: "same", key: "other-test-key-long-enough", role: "admin" }
      ])
    })).toThrow("ids and keys must be unique");
  });

  it("parses an explicit trusted proxy list", () => {
    expect(parseEnvironment({
      TRUST_PROXY: "10.0.0.10, 10.0.0.11"
    }).TRUST_PROXY).toEqual(["10.0.0.10", "10.0.0.11"]);
  });

  it("treats empty string optional env vars from Docker Compose as unset", () => {
    const config = parseEnvironment({
      JWT_JWKS_URL: "",
      JWT_ISSUER: "",
      JWT_AUDIENCE: "",
      OIDC_DISCOVERY_URL: "",
      OIDC_AUDIENCE: "",
      STICKY_SESSION_SECRET: "",
      OTEL_EXPORTER_OTLP_ENDPOINT: ""
    });
    expect(config.JWT_JWKS_URL).toBeUndefined();
    expect(config.OIDC_DISCOVERY_URL).toBeUndefined();
    expect(config.STICKY_SESSION_SECRET).toBeUndefined();
    expect(config.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
  });
});
