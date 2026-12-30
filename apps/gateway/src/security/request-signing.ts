import { createHash, createHmac, timingSafeEqual } from "node:crypto";

function requestBodyBytes(body: unknown): Buffer {
  if (body === undefined) {
    return Buffer.alloc(0);
  }
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (typeof body === "string") {
    return Buffer.from(body, "utf8");
  }
  return Buffer.from(JSON.stringify(body) ?? "", "utf8");
}

export function createRequestSignature(
  apiKey: string,
  timestamp: string,
  method: string,
  requestTarget: string,
  body: unknown
): string {
  const bodyHash = createHash("sha256").update(requestBodyBytes(body)).digest("hex");
  const canonical = `${timestamp}\n${method.toUpperCase()}\n${requestTarget}\n${bodyHash}`;
  return createHmac("sha256", apiKey).update(canonical).digest("base64url");
}

export function verifyRequestSignature(
  apiKey: string,
  timestamp: string | undefined,
  signature: string | undefined,
  method: string,
  requestTarget: string,
  body: unknown,
  nowSeconds = Math.floor(Date.now() / 1000),
  maxSkewSeconds = 300
): boolean {
  if (
    !timestamp ||
    !/^\d{10}$/.test(timestamp) ||
    !signature ||
    Math.abs(nowSeconds - Number(timestamp)) > maxSkewSeconds
  ) {
    return false;
  }
  const expected = Buffer.from(
    createRequestSignature(apiKey, timestamp, method, requestTarget, body),
    "base64url"
  );
  const supplied = Buffer.from(signature, "base64url");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
