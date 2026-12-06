import { chatError } from './errors';

/** SSE comment: ignored by every event-stream parser, but it is traffic. */
const HEARTBEAT = new TextEncoder().encode(': keep-alive\n\n');
const NEWLINE = 0x0a;

export type KeepAliveOptions = {
  /** Silence after which a heartbeat comment is sent. */
  heartbeatMs?: number;
  /**
   * End the stream after this long with a typed `time-limit` error event
   * instead of letting the platform cut the connection mid-answer.
   */
  deadlineMs?: number;
  /** Called once at the deadline, e.g. to abort the provider request. */
  onDeadline?: () => void;
};

/**
 * Wraps a UI message stream (SSE) response for long answers:
 * - while the model is silent (queueing, long reasoning without visible
 *   output), a comment line is sent every `heartbeatMs`, so the client's idle
 *   timer only detects a dead connection, never a slow model, and proxies do
 *   not close the idle connection;
 * - an optional deadline ends the stream cleanly before a hosting limit.
 * Heartbeats are only written between complete events, never inside one.
 */
export function withKeepAlive(response: Response, { heartbeatMs = 15_000, deadlineMs, onDeadline }: KeepAliveOptions = {}): Response {
  const source = response.body;
  if (!source) return response;
  const reader = source.getReader();
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  // The AI SDK writes one complete `data: …\n\n` event per chunk; track it anyway.
  let atBoundary = true;
  const stop = () => { closed = true; clearTimeout(heartbeat); clearTimeout(deadline); };
  let rearm = () => {};

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const arm = () => {
        clearTimeout(heartbeat);
        heartbeat = setTimeout(() => {
          if (closed) return;
          if (atBoundary) controller.enqueue(HEARTBEAT);
          arm();
        }, heartbeatMs);
      };
      rearm = arm;
      arm();
      if (deadlineMs !== undefined) {
        deadline = setTimeout(() => {
          if (closed) return;
          stop();
          if (atBoundary) {
            const event = { type: 'error', errorText: JSON.stringify(chatError('time-limit')) };
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          }
          controller.close();
          void reader.cancel().catch(() => {});
          onDeadline?.();
        }, Math.max(0, deadlineMs));
      }
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (closed) return;
        if (done) { stop(); controller.close(); return; }
        if (!value?.byteLength) return;
        controller.enqueue(value);
        atBoundary = value.byteLength >= 2 && value[value.byteLength - 1] === NEWLINE && value[value.byteLength - 2] === NEWLINE;
        rearm();
      } catch (error) {
        if (closed) return;
        stop();
        controller.error(error);
      }
    },
    cancel(reason) {
      stop();
      return reader.cancel(reason);
    },
  });

  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
