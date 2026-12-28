import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import {
  injectTraceHeaders,
  setServerSpanStatus,
  startServerSpan,
  startTracing,
  stopTracing,
  withActiveContext
} from "./tracing.js";

describe("request tracing helpers", () => {
  it("extracts and propagates W3C context and exports spans over OTLP/HTTP", async () => {
    let exported = "";
    const collector = createServer((request, response) => {
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => {
        exported += chunk;
      });
      request.on("end", () => {
        response.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
    const address = collector.address();
    if (!address || typeof address === "string") {
      throw new Error("OTLP test collector did not bind");
    }

    try {
      await startTracing(`http://127.0.0.1:${address.port}`);
      const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
      const span = startServerSpan("GET", "/health", {
        traceparent: `00-${traceId}-00f067aa0ba902b7-01`
      });
      expect(span.span.spanContext().traceId).toBe(traceId);
      const outgoing = withActiveContext(span.context, () =>
        injectTraceHeaders({ "x-api-key": "private" })
      );
      expect(outgoing.traceparent).toContain(traceId);
      expect(outgoing["x-api-key"]).toBe("private");

      setServerSpanStatus(span.span, 503);
      withActiveContext(span.context, () => span.span.end());
      await stopTracing();

      expect(exported).toContain(traceId);
      expect(exported).toContain("http.response.status_code");
    } finally {
      await stopTracing();
      await new Promise<void>((resolve, reject) => {
        collector.close((error) => error ? reject(error) : resolve());
      });
    }
  });
});
