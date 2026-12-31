import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers[\"x-api-key\"]",
      "req.headers[\"x-admin-key\"]",
      "req.headers[\"x-nexus-signature\"]",
      "req.body.password",
      "req.body.token",
      "req.body.accessToken",
      "req.body.refreshToken",
      "req.body.secret",
      "req.body.apiKey",
      "password",
      "authorization",
      "apiKey",
      "secret",
      "ADMIN_API_KEY",
      "API_KEY_PEPPER",
      "DATABASE_URL",
      "REDIS_PASSWORD",
      "RABBITMQ_PASSWORD",
      "STICKY_SESSION_SECRET",
      "metricsBearerToken"
    ],
    censor: "[REDACTED]"
  },

  transport:
    process.env.NODE_ENV !== "production"
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "SYS:standard",
            ignore: "pid,hostname"
          }
        }
      : undefined,

  timestamp: pino.stdTimeFunctions.isoTime,

  base: {
    service: "nexus-gateway"
  }
});