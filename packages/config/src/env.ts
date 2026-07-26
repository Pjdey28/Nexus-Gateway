import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const EnvironmentSchema = z.object({
  NODE_ENV: z
    .enum([
      "development",
      "test",
      "production"
    ])
    .default("development"),

  PORT: z.coerce
    .number()
    .int()
    .positive()
    .default(3000),

  HOST: z
    .string()
    .default("0.0.0.0"),

  LOG_LEVEL: z
    .enum([
      "fatal",
      "error",
      "warn",
      "info",
      "debug",
      "trace"
    ])
    .default("info")
});

export const env = EnvironmentSchema.parse(process.env);

export type Environment = typeof env;