import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const AdminCredentialSchema = z.object({
  id: z.string().trim().min(1).max(100),
  key: z.string().min(16),
  role: z.enum(["admin", "operator", "viewer"])
}).strict();

const EnvironmentSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    SERVICE_ROLE: z.enum(["gateway", "worker"]).default("gateway"),
    PORT: z.coerce.number().int().positive().max(65535).default(3000),
    HOST: z.string().trim().min(1).default("0.0.0.0"),
    TRUST_PROXY: z.string().default("").transform((value) =>
      value.split(",").map((entry) => entry.trim()).filter(Boolean)
    ),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    DATABASE_URL: z.string().trim().optional(),
    REDIS_HOST: z.string().trim().min(1).default("127.0.0.1"),
    REDIS_PORT: z.coerce.number().int().positive().max(65535).default(6379),
    REDIS_PASSWORD: z.string().optional(),
    REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().max(120000).default(5000),
    UPSTREAM_KEEP_ALIVE: z.enum(["true", "false"]).default("true")
      .transform((value) => value === "true"),
    UPSTREAM_MAX_SOCKETS: z.coerce.number().int().positive().max(10000).default(128),
    UPSTREAM_KEEP_ALIVE_MSECS: z.coerce.number().int().positive().max(120000).default(1000),
    UPSTREAM_HEALTH_CHECK_INTERVAL_MS: z.coerce.number().int().positive().max(3600000).default(10000),
    UPSTREAM_HEALTH_CHECK_TIMEOUT_MS: z.coerce.number().int().positive().max(120000).default(2000),
    RABBITMQ_HOST: z.string().trim().min(1).default("127.0.0.1"),
    RABBITMQ_PORT: z.coerce.number().int().positive().max(65535).default(5672),
    RABBITMQ_TLS: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    RABBITMQ_USERNAME: z.string().trim().min(1).default("nexus"),
    RABBITMQ_PASSWORD: z.string().default(""),
    RABBITMQ_VHOST: z.string().trim().min(1).default("/"),
    RABBITMQ_MANAGEMENT_URL: z.string().url().default("http://127.0.0.1:15672"),
    RABBITMQ_HEARTBEAT_SECONDS: z.coerce.number().int().positive().max(120).default(30),
    RABBITMQ_RECONNECT_SECONDS: z.coerce.number().int().positive().max(120).default(5),
    RABBITMQ_RETRY_DELAY_MS: z.coerce.number().int().positive().max(3600000).default(5000),
    RABBITMQ_MAX_ATTEMPTS: z.coerce.number().int().positive().max(20).default(5),
    RABBITMQ_PREFETCH: z.coerce.number().int().positive().max(1000).default(20),
    RABBITMQ_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().max(120000).default(3000),
    WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().max(60000).default(1000),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(emptyToUndefined, z.string().url().optional()),
    OTEL_SERVICE_NAME: z.string().trim().min(1).default("nexus-gateway"),
    ADMIN_API_KEY: z.preprocess(emptyToUndefined, z.string().trim().min(16).optional()),
    ADMIN_CREDENTIALS: z.string().default("[]").transform((raw, context) => {
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        context.addIssue({
          code: "custom",
          message: "ADMIN_CREDENTIALS must be a JSON array"
        });
        return [];
      }
      const parsed = z.array(AdminCredentialSchema).max(100).safeParse(value);
      if (!parsed.success) {
        context.addIssue({
          code: "custom",
          message: "ADMIN_CREDENTIALS must be an array of id/key/role records"
        });
        return [];
      }
      return parsed.data;
    }),
    STICKY_SESSION_SECRET: z.preprocess(emptyToUndefined, z.string().trim().min(32).optional()),
    API_KEY_PEPPER: z.preprocess(emptyToUndefined, z.string().trim().min(32).optional()),
    JWT_JWKS_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
    JWT_ISSUER: z.preprocess(emptyToUndefined, z.string().url().optional()),
    JWT_AUDIENCE: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    JWT_TENANT_CLAIM: z.string().trim().min(1).default("tenant_id"),
    OIDC_DISCOVERY_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
    OIDC_AUDIENCE: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
    CORS_ORIGINS: z.string().default("").transform((value) =>
      value.split(",").map((origin) => origin.trim()).filter(Boolean)
    ),
    REDIS_TLS: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true")
  })
  .superRefine((value, context) => {
    const adminIds = value.ADMIN_CREDENTIALS.map((credential) => credential.id);
    const adminKeys = value.ADMIN_CREDENTIALS.map((credential) => credential.key);
    if (new Set(adminIds).size !== adminIds.length || new Set(adminKeys).size !== adminKeys.length) {
      context.addIssue({
        code: "custom",
        path: ["ADMIN_CREDENTIALS"],
        message: "Administrator credential ids and keys must be unique"
      });
    }
    const jwtSettings = [value.JWT_JWKS_URL, value.JWT_ISSUER, value.JWT_AUDIENCE];
    if (jwtSettings.some(Boolean) && !jwtSettings.every(Boolean)) {
      context.addIssue({
        code: "custom",
        path: ["JWT_JWKS_URL"],
        message: "JWT_JWKS_URL, JWT_ISSUER, and JWT_AUDIENCE must be configured together"
      });
    }
    if (Boolean(value.OIDC_DISCOVERY_URL) !== Boolean(value.OIDC_AUDIENCE)) {
      context.addIssue({
        code: "custom",
        path: ["OIDC_DISCOVERY_URL"],
        message: "OIDC_DISCOVERY_URL and OIDC_AUDIENCE must be configured together"
      });
    }
    if (value.OIDC_DISCOVERY_URL && jwtSettings.some(Boolean)) {
      context.addIssue({
        code: "custom",
        path: ["OIDC_DISCOVERY_URL"],
        message: "Configure either OIDC discovery or explicit JWT JWKS settings, not both"
      });
    }
    for (const origin of value.CORS_ORIGINS) {
      try {
        const parsed = new URL(origin);
        if (
          parsed.origin !== origin ||
          (parsed.protocol !== "http:" && parsed.protocol !== "https:")
        ) {
          throw new Error("invalid origin");
        }
      } catch {
        context.addIssue({
          code: "custom",
          path: ["CORS_ORIGINS"],
          message: "CORS_ORIGINS must contain comma-separated HTTP(S) origins without paths"
        });
        break;
      }
    }

    if (value.NODE_ENV === "production" && (!value.DATABASE_URL || value.DATABASE_URL.length === 0)) {
      context.addIssue({
        code: "custom",
        path: ["DATABASE_URL"],
        message: "DATABASE_URL is required in production"
      });
    }
    if (
      value.NODE_ENV === "production" &&
      value.SERVICE_ROLE === "gateway" &&
      !value.ADMIN_API_KEY &&
      value.ADMIN_CREDENTIALS.length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["ADMIN_CREDENTIALS"],
        message: "Configure ADMIN_API_KEY or at least one ADMIN_CREDENTIALS entry in production"
      });
    }
    if (value.NODE_ENV === "production" && value.SERVICE_ROLE === "gateway" && !value.API_KEY_PEPPER) {
      context.addIssue({
        code: "custom",
        path: ["API_KEY_PEPPER"],
        message: "API_KEY_PEPPER is required in production"
      });
    }
    if (value.NODE_ENV === "production" && !value.RABBITMQ_PASSWORD) {
      context.addIssue({
        code: "custom",
        path: ["RABBITMQ_PASSWORD"],
        message: "RABBITMQ_PASSWORD is required in production"
      });
    }
    if (value.NODE_ENV === "production") {
      for (const [key, configuredUrl] of [
        ["JWT_JWKS_URL", value.JWT_JWKS_URL],
        ["JWT_ISSUER", value.JWT_ISSUER],
        ["OIDC_DISCOVERY_URL", value.OIDC_DISCOVERY_URL]
      ] as const) {
        if (configuredUrl && new URL(configuredUrl).protocol !== "https:") {
          context.addIssue({
            code: "custom",
            path: [key],
            message: `${key} must use HTTPS in production`
          });
        }
      }
    }

    if (value.DATABASE_URL) {
      try {
        const url = new URL(value.DATABASE_URL);
        if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
          throw new Error("unsupported protocol");
        }
      } catch {
        context.addIssue({
          code: "custom",
          path: ["DATABASE_URL"],
          message: "DATABASE_URL must be a valid PostgreSQL URL"
        });
      }
    }
  })
  .transform((value) => ({
    ...value,
    DATABASE_URL:
      value.DATABASE_URL ??
      "postgresql://nexus:nexus@127.0.0.1:5432/nexus_gateway"
  }));

export function parseEnvironment(input: NodeJS.ProcessEnv = process.env): Environment {
  const result = EnvironmentSchema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return result.data;
}

export interface Environment {
  NODE_ENV: "development" | "test" | "production";
  SERVICE_ROLE: "gateway" | "worker";
  PORT: number;
  HOST: string;
  TRUST_PROXY: string[];
  LOG_LEVEL: "fatal" | "error" | "warn" | "info" | "debug" | "trace";
  DATABASE_URL: string;
  REDIS_HOST: string;
  REDIS_PORT: number;
  REDIS_PASSWORD?: string;
  REDIS_CONNECT_TIMEOUT_MS: number;
  UPSTREAM_KEEP_ALIVE: boolean;
  UPSTREAM_MAX_SOCKETS: number;
  UPSTREAM_KEEP_ALIVE_MSECS: number;
  UPSTREAM_HEALTH_CHECK_INTERVAL_MS: number;
  UPSTREAM_HEALTH_CHECK_TIMEOUT_MS: number;
  RABBITMQ_HOST: string;
  RABBITMQ_PORT: number;
  RABBITMQ_TLS: boolean;
  RABBITMQ_USERNAME: string;
  RABBITMQ_PASSWORD: string;
  RABBITMQ_VHOST: string;
  RABBITMQ_MANAGEMENT_URL: string;
  RABBITMQ_HEARTBEAT_SECONDS: number;
  RABBITMQ_RECONNECT_SECONDS: number;
  RABBITMQ_RETRY_DELAY_MS: number;
  RABBITMQ_MAX_ATTEMPTS: number;
  RABBITMQ_PREFETCH: number;
  RABBITMQ_CONNECT_TIMEOUT_MS: number;
  WORKER_POLL_INTERVAL_MS: number;
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  OTEL_SERVICE_NAME: string;
  ADMIN_API_KEY?: string;
  ADMIN_CREDENTIALS: Array<{
    id: string;
    key: string;
    role: "admin" | "operator" | "viewer";
  }>;
  STICKY_SESSION_SECRET?: string;
  API_KEY_PEPPER?: string;
  JWT_JWKS_URL?: string;
  JWT_ISSUER?: string;
  JWT_AUDIENCE?: string;
  JWT_TENANT_CLAIM: string;
  OIDC_DISCOVERY_URL?: string;
  OIDC_AUDIENCE?: string;
  CORS_ORIGINS: string[];
  REDIS_TLS: boolean;
}

export const env: Environment = parseEnvironment();