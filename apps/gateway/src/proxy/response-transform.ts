import { z } from "zod";

const safeFieldName = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/);

export const ResponseTransformSchema = z.object({
  removeHeaders: z.array(z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)).default([]),
  removeFields: z.array(safeFieldName).default([]),
  renameFields: z.record(safeFieldName, safeFieldName).default({})
}).strict();

export type ResponseTransform = z.infer<typeof ResponseTransformSchema>;

function transformObject(
  value: Record<string, unknown>,
  transform: ResponseTransform
): Record<string, unknown> {
  const result = { ...value };
  for (const field of transform.removeFields) {
    delete result[field];
  }
  for (const [source, destination] of Object.entries(transform.renameFields)) {
    if (Object.hasOwn(result, source)) {
      result[destination] = result[source];
      delete result[source];
    }
  }
  return result;
}

export function transformJsonResponse(
  body: string,
  configuration: ResponseTransform
): string {
  const value: unknown = JSON.parse(body);
  if (Array.isArray(value)) {
    return JSON.stringify(value.map((item) =>
      item !== null && typeof item === "object" && !Array.isArray(item)
        ? transformObject(item as Record<string, unknown>, configuration)
        : item
    ));
  }
  if (value !== null && typeof value === "object") {
    return JSON.stringify(transformObject(value as Record<string, unknown>, configuration));
  }
  return JSON.stringify(value);
}
