import { z } from "zod";

export const uuidSchema = z.string().uuid("Must be a valid UUID");

export const positiveIntegerSchema = z.coerce
  .number()
  .int("Must be an integer")
  .positive("Must be greater than zero");

export const paginationSchema = z.object({
  page: positiveIntegerSchema.default(1),
  limit: positiveIntegerSchema.max(100, "Limit must not exceed 100").default(20)
});

export const healthQuerySchema = z.object({
  verbose: z
    .enum(["true", "false"], {
      error: "verbose must be true or false"
    })
    .transform((value) => value === "true")
    .optional()
});

export type Pagination = z.infer<typeof paginationSchema>;
export type HealthQuery = z.infer<typeof healthQuerySchema>;
