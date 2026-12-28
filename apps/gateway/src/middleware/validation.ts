import type { FastifyRequest } from "fastify";
import type { ZodType } from "zod";

type RequestSource = "query" | "params" | "body";

function validateSource<T>(
  source: RequestSource,
  schema: ZodType<T>
) {
  return async (request: FastifyRequest): Promise<void> => {
    const value = request[source];
    const parsed = schema.parse(value);
    Object.assign(request, { [source]: parsed });
  };
}

export function validateQuery<T>(schema: ZodType<T>) {
  return validateSource("query", schema);
}

export function validateParams<T>(schema: ZodType<T>) {
  return validateSource("params", schema);
}

export function validateBody<T>(schema: ZodType<T>) {
  return validateSource("body", schema);
}
