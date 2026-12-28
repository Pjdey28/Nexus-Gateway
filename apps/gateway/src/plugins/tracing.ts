import type { FastifyInstance } from "fastify";
import {
  recordSpanException,
  setServerSpanStatus,
  startServerSpan,
  withActiveContext,
  type ServerSpan
} from "@nexus/tracing";

export function tracingPlugin(app: FastifyInstance): void {
  const spans = new WeakMap<object, ServerSpan>();

  app.addHook("onRequest", (request, _reply, done) => {
    const span = startServerSpan(
      request.method,
      request.routeOptions.url ?? "/",
      request.headers
    );
    spans.set(request, span);
    withActiveContext(span.context, done);
  });

  app.addHook("onError", (request, _reply, error, done) => {
    const span = spans.get(request);
    if (span) {
      withActiveContext(span.context, () => recordSpanException(span.span, error));
    }
    done();
  });

  app.addHook("onSend", (request, reply, payload, done) => {
    const span = spans.get(request);
    if (span) {
      withActiveContext(span.context, () => {
        setServerSpanStatus(span.span, reply.statusCode);
        span.span.end();
      });
    }
    done(null, payload);
  });
}
