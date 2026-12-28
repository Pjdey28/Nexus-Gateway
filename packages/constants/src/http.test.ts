import { describe, expect, it } from "vitest";
import { CONTENT_TYPES, ERROR_CODES, HTTP_STATUS } from "./http.js";

describe("HTTP constants", () => {
  it("provides standard status codes and error codes", () => {
    expect(HTTP_STATUS.OK).toBe(200);
    expect(HTTP_STATUS.BAD_REQUEST).toBe(400);
    expect(ERROR_CODES.NOT_FOUND).toBe("NOT_FOUND");
  });

  it("provides JSON content type", () => {
    expect(CONTENT_TYPES.JSON).toBe("application/json");
  });
});
