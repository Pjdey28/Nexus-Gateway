import { gzipSync, createGzip } from "node:zlib";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";

function acceptsGzip(header: string | string[] | undefined): boolean {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) {
    return false;
  }
  const encodings = new Map<string, number>();
  for (const token of value.split(",")) {
    const [encoding, ...parameters] = token.trim().toLowerCase().split(";");
    const quality = parameters.find((parameter) => parameter.trim().startsWith("q="));
    const parsedQuality = quality ? Number(quality.trim().slice(2)) : 1;
    encodings.set(encoding, Number.isFinite(parsedQuality) ? parsedQuality : 0);
  }
  return (encodings.get("gzip") ?? encodings.get("*") ?? 0) > 0;
}

export function compressionPlugin(app: FastifyInstance, threshold = 1024): void {
  app.addHook("onSend", async (request, reply, payload) => {
    if (
      !acceptsGzip(request.headers["accept-encoding"]) ||
      reply.statusCode === 204 ||
      reply.statusCode === 304 ||
      request.method === "HEAD" ||
      reply.getHeader("content-encoding") ||
      String(reply.getHeader("cache-control") ?? "").includes("no-transform")
    ) {
      return payload;
    }

    const contentType = String(reply.getHeader("content-type") ?? "");
    if (
      !/^(text\/(?!event-stream)|application\/(json|[^;]+\+json|xml)|[^;]+\+xml)/i.test(contentType)
    ) {
      return payload;
    }

    if (typeof payload === "string" || Buffer.isBuffer(payload)) {
      const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
      if (body.byteLength < threshold) {
        return payload;
      }
      reply.header("content-encoding", "gzip");
      reply.header("vary", "Accept-Encoding");
      reply.removeHeader("content-length");
      return gzipSync(body);
    }

    if (payload instanceof Readable) {
      const contentLength = Number(reply.getHeader("content-length"));
      if (Number.isFinite(contentLength) && contentLength > 0 && contentLength < threshold) {
        return payload;
      }
      const gzip = createGzip();
      payload.once("error", (error) => gzip.destroy(error));
      payload.pipe(gzip);
      reply.header("content-encoding", "gzip");
      reply.header("vary", "Accept-Encoding");
      reply.removeHeader("content-length");
      return gzip;
    }

    return payload;
  });
}
