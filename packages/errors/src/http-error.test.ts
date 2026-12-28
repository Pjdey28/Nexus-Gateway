import { describe, expect, it } from "vitest";
import { HttpError } from "./http-error.js";
import { ValidationError } from "./validation-error.js";

describe("HttpError", () => {
  it("preserves status, code, message, and details", () => {
    const error = new HttpError(409, "CONFLICT", "Conflict", { field: "name" });
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("CONFLICT");
    expect(error.message).toBe("Conflict");
    expect(error.toJSON()).toEqual({
      statusCode: 409,
      code: "CONFLICT",
      message: "Conflict",
      details: { field: "name" }
    });
  });
});

describe("ValidationError", () => {
  it("uses HTTP 400 and the validation error code", () => {
    const error = new ValidationError("Invalid request", { id: "Must be a UUID" });
    expect(error).toBeInstanceOf(HttpError);
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe("VALIDATION_ERROR");
  });
});
