import type { FastifyInstance } from "fastify";

export function middlewarePlugin(app: FastifyInstance): void {
  app.decorate("nexusValidationEnabled", true);
}
