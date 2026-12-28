import type { FastifyInstance } from "fastify";
import { registerRequestLogging } from "@nexus/logger";

export function loggingPlugin(app: FastifyInstance): void {
  registerRequestLogging(app);
}
