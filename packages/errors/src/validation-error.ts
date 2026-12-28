import { HttpError, type ErrorDetails } from "./http-error.js";

export class ValidationError extends HttpError {
  constructor(message = "Validation failed", details?: ErrorDetails) {
    super(400, "VALIDATION_ERROR", message, details);
    this.name = "ValidationError";
  }
}
