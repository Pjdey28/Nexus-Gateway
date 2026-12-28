import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Context,
  type Span
} from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";

export interface ServerSpan {
  span: Span;
  context: Context;
}

const tracer = trace.getTracer("nexus-gateway");
let sdk: NodeSDK | undefined;

export async function startTracing(endpoint?: string, serviceName = "nexus-gateway"): Promise<void> {
  if (!endpoint || sdk) {
    return;
  }

  const normalizedEndpoint = endpoint.replace(/\/+$/, "");
  const url = normalizedEndpoint.endsWith("/v1/traces")
    ? normalizedEndpoint
    : `${normalizedEndpoint}/v1/traces`;
  sdk = new NodeSDK({
    resource: resourceFromAttributes({ "service.name": serviceName }),
    traceExporter: new OTLPTraceExporter({ url })
  });
  await sdk.start();
}

export async function stopTracing(): Promise<void> {
  if (!sdk) {
    return;
  }
  const currentSdk = sdk;
  sdk = undefined;
  await currentSdk.shutdown();
}

export function startServerSpan(
  method: string,
  route: string,
  headers: Record<string, string | string[] | undefined>
): ServerSpan {
  const parentContext = propagation.extract(context.active(), headers);
  const span = tracer.startSpan(`${method} ${route}`, { kind: SpanKind.SERVER }, parentContext);
  span.setAttribute("http.request.method", method);
  return {
    span,
    context: trace.setSpan(parentContext, span)
  };
}

export function withActiveContext<T>(activeContext: Context, callback: () => T): T {
  return context.with(activeContext, callback);
}

export function setServerSpanStatus(span: Span, statusCode: number): void {
  span.setAttribute("http.response.status_code", statusCode);
  if (statusCode >= 500) {
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
}

export function recordSpanException(span: Span, error: Error): void {
  span.recordException(error);
  span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
}

export function injectTraceHeaders(
  headers: Record<string, string | string[] | undefined>
): Record<string, string | string[] | undefined> {
  const traceHeaders: Record<string, string> = {};
  propagation.inject(context.active(), traceHeaders);
  return { ...headers, ...traceHeaders };
}
