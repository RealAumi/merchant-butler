import { SpanStatusCode, trace } from "@opentelemetry/api";

const tracer = trace.getTracer("merchant-butler", "0.0.0");

/** Spans go out when the process has registered an OpenTelemetry provider. */
export async function traced<T>(
  name: string,
  attributes: Record<string, string>,
  run: () => Promise<T>,
): Promise<T> {
  return await tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const value = await run();
      span.setStatus({ code: SpanStatusCode.OK });
      return value;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      span.recordException(error instanceof Error ? error : new Error(message));
      throw error;
    } finally {
      span.end();
    }
  });
}
